/**
 * 未完了の問い合わせを Slack のボタンから「解決済み」にする（2026年11月27日 神原さん指示）。
 *
 * 毎朝の未完了通知（inquiry-backlog.ts）の後に、1件ごとに「解決済みにする」ボタンを付けた
 * メッセージを出す。解決済みにするまで毎朝通知が続く（自動で閉じることはしない＝神原さん決定）。
 *
 * 🔴 押した人の確認（だれでも閉じられないように）:
 *   Slack の署名（/api/slack/interactions で検証）で「CareLink の Slack アプリ経由の操作」であることを確かめたうえで、
 *   押した Slack ユーザーのメールアドレスを users.info で引き、CareLink の profiles（email_canonical）で
 *   1人に決まり、かつ is_platform_admin のときだけ処理する。管理者判定は管理画面と同じ RPC
 *   manage_platform_control_atomic（DB 側で is_platform_admin を確かめる）に任せる。
 *   メールが取れない（users:read.email の権限が無い等）・一致しない・複数一致は、何も変えずに理由だけ返す。
 */
import type { createServiceRoleClient } from './supabase-server';
import { actionsBlock, buttonElement, contextBlock, getSlackUserEmail, headerBlock, isSlackResponseUrl, linkButtonElement, plainTextBlock, postToSlack, replyInThreadViaResponseUrl, respondToSlackAction } from './slack';
import { writeAuditLog } from './audit-logger';
import { alertCaughtError } from './alert';
import { safeCaptureException } from './safe';
import { canonicalizeEmail } from './email-canonical';
import { resolvedInquiryLabel } from './inquiry-label';

type DB = ReturnType<typeof createServiceRoleClient>;

export const INQUIRY_RESOLVE_ACTION_ID = 'inquiry_resolve';
/**
 * テスト通知のボタンに入れる値（実在しない問い合わせ ID）。押されたら、押した人の確認までを行い、
 * 問い合わせは一切変えずに結果だけ返す（2026年11月27日 神原さん指示「テスト送信機能」）。
 */
export const TEST_INQUIRY_ID = '00000000-0000-4000-8000-000000000000';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 1通に載せる件数（Slack は 1 メッセージ 50 ブロックまで。1件 2 ブロック＋見出し・リンク）。超えた分は次の1通に続ける。 */
export const MAX_BUTTON_ITEMS = 20;
/** 1回の通知でボタンを付ける件数の上限（3通分。締め切り内に送り切れる量に抑える・Codex 指摘 PR996-06）。 */
export const MAX_TOTAL_BUTTON_ITEMS = 60;
/** 送り直すまでの待ち時間（Slack の chat.postMessage はチャンネルあたり毎秒1通程度まで）。 */
export const RETRY_WAIT_MS = 1500;
/**
 * ボタン通知に使ってよい時間の合計（送信・待ちの両方を含む）。死活監視の cron（実行上限 60 秒）に相乗りしているため、
 * 送信の通信時間まで含めた締め切りで抑える（待ちだけを数えると通信の遅さで超える・Codex 指摘 PR996-05）。
 * 締め切りまでに送れない通は送らずに終え、残りは解決済みになるまで翌朝の通知に回す。
 */
export const BUTTON_POST_BUDGET_MS = 30_000;
/** 1通の送信にかかり得る最長時間（postToSlack の通信タイムアウト）。 */
const SEND_TIMEOUT_MS = 10_000;

export interface ResolvableLine { id: string; label: string }

/** ボタン付きメッセージ1通分の blocks を作る（純粋関数）。label は送る前の伏せ字処理を通したもの。 */
export function buildInquiryResolveBlocks(lines: ResolvableLine[], adminUrl: string, page = { index: 1, total: 1 }): Record<string, unknown>[] {
  // 見出しは Slack の見出し部品で出す（「*太字*」は日本語と隣り合うと記号のまま出る・2026年11月27日 神原さん指示）
  const heading = page.total > 1 ? `未完了のお問い合わせ（${page.index}/${page.total}）` : '未完了のお問い合わせ';
  const blocks: Record<string, unknown>[] = [
    headerBlock(heading),
    plainTextBlock('対応が済んだものは「解決済みにする」を押してください。解決済みにするまで毎朝お知らせします。'),
  ];

  for (const line of lines.slice(0, MAX_BUTTON_ITEMS)) {
    // 名前は利用者の入力なので、Slack の書式・リンク・メンションとして解釈させない plain_text で出す（Codex 指摘 PR996-07）
    blocks.push(plainTextBlock(line.label));
    blocks.push(actionsBlock([buttonElement('解決済みにする', INQUIRY_RESOLVE_ACTION_ID, line.id, 'primary')]));
  }
  blocks.push(actionsBlock([linkButtonElement('問い合わせ管理を開く', adminUrl)]));
  return blocks;
}

/**
 * ボタン付きメッセージを送る。全件にボタンが付くよう、MAX_BUTTON_ITEMS 件ごとに分けて送る
 * （上限で切ると、古い件が残り続ける間は新しい件に毎日ボタンが付かない・Codex 指摘 PR996-03）。
 * 失敗しても throw しない（文章の通知は別に出ている）。全通送れたら true。
 */
export async function postInquiryResolveButtons(lines: ResolvableLine[], adminUrl: string): Promise<boolean> {
  if (lines.length === 0) return false;
  const total = Math.ceil(lines.length / MAX_BUTTON_ITEMS);
  let allOk = true;
  const deadline = Date.now() + BUTTON_POST_BUDGET_MS;
  const fits = (extraMs: number) => Date.now() + extraMs + SEND_TIMEOUT_MS <= deadline;
  for (let index = 0; index < total; index += 1) {
    const chunk = lines.slice(index * MAX_BUTTON_ITEMS, (index + 1) * MAX_BUTTON_ITEMS);
    const send = () => postToSlack({ text: `未完了のお問い合わせ ${lines.length}件（ボタンで解決済みにできます）`, blocks: buildInquiryResolveBlocks(chunk, adminUrl, { index: index + 1, total }), unfurl_links: false });
    if (!fits(0)) {
      allOk = false;
      console.error('[inquiry-slack] button post failed:', 'time_budget_exhausted');
      break;
    }
    try {
      let result = await send();
      // 一時的な失敗（Slack のレート制限 http_429 等）で一部の通だけ欠けないよう、少し待って 1 回だけ送り直す（Codex 指摘 PR996-04）。
      // 送り直しても欠けた件は、解決済みになるまで翌朝も通知に出る。
      if (!result.ok && result.error !== 'preview_read_only' && result.error !== 'not_configured' && result.error !== 'no_channel') {
        // Slack が待ち秒数（Retry-After）を示したらそれに従う（締め切り BUTTON_POST_BUDGET_MS の内側だけ・Codex 指摘 PR996-04/05）
        const waitMs = Math.max(RETRY_WAIT_MS, (result.retryAfterSec ?? 0) * 1000);
        if (!fits(waitMs)) {
          allOk = false;
          console.error('[inquiry-slack] button post failed:', result.error);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        // タイマーの起床が遅れることがあるので、送り直す直前にも締め切りを確かめる（Codex 指摘 PR996-05 7回目）
        if (!fits(0)) {
          allOk = false;
          console.error('[inquiry-slack] button post failed:', 'time_budget_exhausted');
          break;
        }
        result = await send();
      }
      if (!result.ok) {
        allOk = false;
        console.error('[inquiry-slack] button post failed:', result.error);
        // 送り直しても 429 なら、Slack の待ち指定は後続の投稿にも効くので残りの通は送らない（Codex 指摘 PR996-04 4回目）。
        // 送らなかった件も解決済みになるまで翌朝の通知に出る。
        if (result.error === 'http_429') break;
      }
    } catch {
      allOk = false;
      console.error('[inquiry-slack] button post failed:', 'notification_failure');
    }
  }
  return allOk;
}

/** テスト用のボタンを 1 つだけ付けたメッセージを送る（運営管理者が管理画面から送る）。送れたら true。throw しない。 */
export async function postInquiryResolveTestButton(adminUrl: string): Promise<boolean> {
  try {
    const result = await postToSlack({
      text: '【テスト】問い合わせの「解決済みにする」ボタンの動作確認',
      blocks: buildInquiryResolveBlocks([{ id: TEST_INQUIRY_ID, label: '【テスト】ボタンの動作確認用です。押しても問い合わせは変わりません。' }], adminUrl),
      unfurl_links: false,
    });
    if (!result.ok) console.error('[inquiry-slack] test post failed:', result.error);
    return result.ok;
  } catch {
    console.error('[inquiry-slack] test post failed:', 'notification_failure');
    return false;
  }
}

export interface ResolvePayload {
  user?: { id?: string };
  response_url?: string;
  /** ボタンが付いていたメッセージの場所（解決の結果をこのメッセージのスレッドに返す） */
  channel?: { id?: string };
  message?: { ts?: string; thread_ts?: string; blocks?: unknown[] };
  /** Slack が必ず付ける操作の場所（channel・message が省かれたときに使う・Codex 指摘 SLACK-03） */
  container?: { channel_id?: string; message_ts?: string; thread_ts?: string };
}

const SLACK_CHANNEL_ID_RE = /^[CDG][A-Z0-9]+$/;
const SLACK_TS_RE = /^\d{1,12}\.\d{1,8}$/;

function pick(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}
function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Slack から届いた操作の内容を、形を確かめた値だけに作り直す（入口で一度だけ）。
 * 受信した JSON の値は文字列とは限らず、型の合わない値が先に使われて正しい返信先を試さない・例外で止まる
 * 不具合が繰り返し出た（Codex 指摘 SLACK-10・SLACK-15）。以後の処理はこの戻り値だけを使う。
 */
export function normalizeResolvePayload(raw: unknown): ResolvePayload {
  const p = obj(raw);
  const user = obj(p.user), channel = obj(p.channel), message = obj(p.message), container = obj(p.container);
  return {
    user: { id: pick(user.id, SLACK_USER_ID_RE) },
    response_url: isSlackResponseUrl(p.response_url) ? p.response_url : undefined,
    channel: { id: pick(channel.id, SLACK_CHANNEL_ID_RE) },
    message: { ts: pick(message.ts, SLACK_TS_RE), thread_ts: pick(message.thread_ts, SLACK_TS_RE), blocks: Array.isArray(message.blocks) ? message.blocks : undefined },
    container: { channel_id: pick(container.channel_id, SLACK_CHANNEL_ID_RE), message_ts: pick(container.message_ts, SLACK_TS_RE), thread_ts: pick(container.thread_ts, SLACK_TS_RE) },
  };
}

/** ボタンが付いていた元のメッセージの場所（スレッドの親）。分からなければ null。 */
function messageLocation(payload: ResolvePayload): { channel: string; ts: string } | null {
  const channel = payload.channel?.id || payload.container?.channel_id;
  const ts = payload.message?.thread_ts || payload.container?.thread_ts || payload.message?.ts || payload.container?.message_ts;
  return channel && ts ? { channel, ts } : null;
}

const SLACK_USER_ID_RE = /^[UW][A-Z0-9]+$/;

/**
 * 押されたボタンの直前に並んでいる本文（「池田 拓郎様・9/22受付・…」）を、元のメッセージから取り出す。
 * 送るときに伏せ字処理を通した文なので、そのままスレッドに出してよい。見つからなければ null。
 */
export function findResolvedLabel(blocks: unknown[] | undefined, contactId: string): string | null {
  if (!Array.isArray(blocks)) return null;
  for (let i = 1; i < blocks.length; i += 1) {
    const block = blocks[i] as { type?: string; elements?: { action_id?: string; value?: string }[] } | null;
    if (block?.type !== 'actions' || !Array.isArray(block.elements)) continue;
    if (!block.elements.some((e) => e?.action_id === INQUIRY_RESOLVE_ACTION_ID && e?.value === contactId)) continue;
    const text = (blocks[i - 1] as { text?: { text?: unknown } } | null)?.text?.text;
    return typeof text === 'string' && text.trim() ? text : null;
  }
  return null;
}

/**
 * 解決の結果を、ボタンが付いていた元のメッセージのスレッドに返信する（2026年12月11日 神原さん指示：
 * 「あなただけに表示されています」の返事は不要で、誰を解決済みにしたかが分かるように）。
 * 送れなかったときは false（呼び出し側が押した人にだけ返事する）。
 */
async function replyInThread(payload: ResolvePayload, text: string, blocks: Record<string, unknown>[]): Promise<boolean> {
  const location = messageLocation(payload);
  if (!location) return false;
  try {
    const result = await postToSlack({ channel: location.channel, thread_ts: location.ts, text, blocks, unfurl_links: false });
    if (result.ok) return true;
    console.error('[inquiry-slack] thread reply failed:', result.error);
  } catch {
    console.error('[inquiry-slack] thread reply failed:', 'notification_failure');
  }
  // bot が投稿できなくても、response_url ならスレッドに返信できる（Codex 指摘 SLACK-08）
  return replyInThreadViaResponseUrl(payload.response_url, location.ts, text, blocks);
}

export type ResolveOutcome = 'resolved' | 'test_ok' | 'invalid' | 'no_email' | 'not_admin' | 'not_found' | 'failed';

const OUTCOME_TEXT: Record<Exclude<ResolveOutcome, 'resolved'>, string> = {
  test_ok: '✅ テスト成功：運営管理者として確認できました。本番の通知でも「解決済みにする」が使えます（問い合わせは変更していません）。',
  invalid: '操作の内容を読み取れませんでした。問い合わせ管理の画面から処理してください。',
  no_email: 'Slack のメールアドレスを確認できませんでした。問い合わせ管理の画面から処理してください。',
  not_admin: 'この操作は CareLink の運営管理者だけができます（Slack のメールアドレスが運営管理者のアカウントと一致しません）。',
  not_found: 'その問い合わせが見つかりませんでした。',
  failed: '解決済みにできなかったか、結果を確認できませんでした。問い合わせ管理の画面で状態を確かめてください。',
};

/** 「解決済みにする」ボタンの処理本体。 */
export async function resolveInquiryFromSlack(db: DB, rawPayload: unknown, contactId: unknown): Promise<ResolveOutcome> {
  const payload = normalizeResolvePayload(rawPayload);
  return resolveNormalized(db, payload, typeof contactId === 'string' ? contactId : undefined);
}

/**
 * 処理を始める前に失敗したとき（DB に繋げない等）、押した本人にだけ失敗を知らせる（Codex 指摘 SLACK-14）。throw しない。
 */
export async function notifyResolveFailure(rawPayload: unknown): Promise<void> {
  const payload = normalizeResolvePayload(rawPayload);
  await respondToSlackAction(payload.response_url, OUTCOME_TEXT.failed, { channel: payload.channel?.id || payload.container?.channel_id, user: payload.user?.id }).catch(() => false);
}

async function resolveNormalized(db: DB, payload: ResolvePayload, contactId: string | undefined): Promise<ResolveOutcome> {
  // 確認や更新の途中で例外になっても、押した本人には失敗を返す（Codex 指摘 SLACK-11）
  const outcome = await decide(db, payload, contactId).catch((e: unknown): ResolveOutcome => {
    // ここで受けると入口（interactions/route.ts）の catch に届かないので、記録と運営への警報をここで出す（PR1047-01）
    safeCaptureException(e, `slack-action:${INQUIRY_RESOLVE_ACTION_ID}`);
    alertCaughtError(`slack-action:${INQUIRY_RESOLVE_ACTION_ID}`, e, '/api/slack/interactions');
    return 'failed';
  });
  const slackUserId = payload.user?.id;
  if (outcome === 'resolved' || outcome === 'test_ok') {
    // 通知の要約（text）は Slack の書式として解釈されるので名前を入れず、名前は plain_text のブロックにだけ入れる（Codex 指摘 SLACK-01）
    const summary = outcome === 'resolved' ? '✅ お問い合わせを解決済みにしました。明日から通知に出ません。' : OUTCOME_TEXT.test_ok;
    const label = (contactId && findResolvedLabel(payload.message?.blocks, contactId)) || await lookupLabel(db, contactId, outcome);
    const blocks: Record<string, unknown>[] = [plainTextBlock(outcome === 'resolved' ? `✅ ${label} を解決済みにしました。明日から通知に出ません。` : OUTCOME_TEXT.test_ok)];
    // 押した人の ID は入口（normalizeResolvePayload）で Slack の形だけに絞ってあるので、そのままメンションで添える
    // 名前が伏せ字・同名でも1件に決まるよう、受付番号（ID 全文）で開く管理画面のリンクを必ず添える（Codex 指摘 SLACK-07）。
    // contactId は UUID の形を確かめた値なので、Slack の書式に入れても利用者の入力は混ざらない
    const idLine = outcome === 'resolved' && contactId ? inquiryAdminLink(contactId) : null;
    if (idLine) blocks.push(contextBlock([idLine]));
    // resolved・test_ok は押した人の ID が揃ったときだけ返る（decide が先に invalid を返す）
    blocks.push(contextBlock([`対応：<@${slackUserId as string}>`]));
    // スレッドに返せたら、押した人だけに見える返事は送らない。返せなかったときだけ押した人に知らせる。
    if (await replyInThread(payload, summary, blocks)) return outcome;
    // ここでも届かなければ respondToSlackAction が記録する（解決自体は監査ログに残っている）
    // 時刻が欠けてスレッドに送れなくても、チャンネルが分かれば本人には届ける（Codex 指摘 SLACK-02）
    await respondToSlackAction(payload.response_url, summary, { blocks: idLine ? [blocks[0], contextBlock([idLine])] : blocks.slice(0, 1), channel: payload.channel?.id || payload.container?.channel_id, user: slackUserId });
    return outcome;
  }
  // 失敗の理由（権限が無い等）は押した人にだけ返す（チャンネルの全員に出す内容ではないため）
  await respondToSlackAction(payload.response_url, OUTCOME_TEXT[outcome], { channel: payload.channel?.id || payload.container?.channel_id, user: slackUserId });
  return outcome;
}

/** 受付番号（ID 全文）で1件だけ開く問い合わせ管理画面へのリンク。UUID の形でなければ null。 */
export function inquiryAdminLink(contactId: string): string | null {
  if (!UUID_RE.test(contactId)) return null;
  const base = (process.env.NEXT_PUBLIC_BASE_URL || 'https://carelink-jp.com').replace(/\/+$/, '');
  return `受付番号 ${contactId}・<${base}/admin/inquiries?id=${contactId}|管理画面で開く>`;
}

/**
 * 元のメッセージから名前を取れなかったとき、問い合わせの名前と受付日を DB から引いて表示を作る（Codex 指摘 SLACK-04）。
 * 引けなければ ID の先頭8文字で示す。throw しない。
 */
async function lookupLabel(db: DB, contactId: string | undefined, outcome: ResolveOutcome): Promise<string> {
  if (outcome !== 'resolved' || !contactId) return 'このお問い合わせ';
  // 名前を引けなくても、どの問い合わせか管理画面で特定できるよう ID の先頭を出す（Codex 指摘 SLACK-07）
  const byId = `問い合わせ（ID ${contactId.slice(0, 8)}）`;
  try {
    const { data } = await db.from('contacts').select('name,created_at').eq('id', contactId).maybeSingle();
    const row = data as { name?: string | null; created_at?: string | null } | null;
    return row ? resolvedInquiryLabel(row.name, row.created_at) : byId;
  } catch {
    return byId;
  }
}

async function decide(db: DB, payload: ResolvePayload, contactId: string | undefined): Promise<ResolveOutcome> {
  const slackUserId = payload.user?.id;
  if (!contactId || !UUID_RE.test(contactId) || !slackUserId) return 'invalid';
  const email = await getSlackUserEmail(slackUserId);
  if (!email) return 'no_email';
  const { data: admins, error: lookupError } = await db.from('profiles').select('id').eq('email_canonical', canonicalizeEmail(email)).eq('is_platform_admin', true).limit(2);
  if (lookupError) return 'failed';
  if (!admins || admins.length !== 1) return 'not_admin';
  const actorId = (admins[0] as { id: string }).id;
  if (contactId === TEST_INQUIRY_ID) return 'test_ok';
  const { data, error } = await db.rpc('manage_platform_control_atomic', { p_actor_id: actorId, p_record_id: contactId, p_kind: 'ticket:update', p_values: { ticket_status: 'resolved' } });
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === 'P0002') return 'not_found';
    if (code === '42501') return 'not_admin';
    return 'failed';
  }
  void writeAuditLog({
    userId: actorId,
    action: 'update',
    tableName: 'contacts',
    recordId: contactId,
    newValues: { ticket_status: 'resolved', resolved_at: (data as { resolved_at?: string | null } | null)?.resolved_at ?? null, via: 'slack', slack_user_id: slackUserId },
  });
  return 'resolved';
}
