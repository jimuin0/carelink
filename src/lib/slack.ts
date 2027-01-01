/**
 * Slack 投稿ヘルパー（Phase 7a: Bot Token 経由）
 *
 * 旧来は SLACK_WEBHOOK_URL に直接 fetch していたが、Phase 7 で Bot Token
 * (xoxb-...) + chat.postMessage 経由に切替。
 *
 * 利点:
 *  - 単一トークンで複数チャンネルに投稿可能（チャンネル分けが env だけで完結）
 *  - Block Kit（ボタン・section）対応（Phase 7b で活用）
 *  - thread_ts による会話まとめ対応（Phase 7c で活用）
 *  - 漏洩時のローテが Bot Token 1 つだけで済む
 *
 * env:
 *  - SLACK_BOT_TOKEN: xoxb- で始まる Bot User OAuth Token（必須）
 *  - SLACK_DEFAULT_CHANNEL: 既定の投稿先 channel ID（C01XXXXXXX 形式）または `#name`
 *  - 任意で種別ごとに SLACK_CHANNEL_* 環境変数を追加して channel パラメータで切替可能
 */

import { createServiceRoleClient } from './supabase-server';
import { isTransientSupabaseError } from './err';
import { isPublicReadOnlyPreview } from './preview-capabilities';

const SLACK_API_BASE = 'https://slack.com/api';
// Provider bodies and transport exceptions may contain private data. Only fixed
// operational codes may leave this boundary and reach callers' logs/alerts.
const SAFE_SLACK_ERROR_CODES = new Set([
  'not_authed', 'invalid_auth', 'token_revoked', 'account_inactive',
  'missing_scope', 'channel_not_found', 'not_in_channel', 'is_archived',
  'restricted_action', 'ratelimited', 'internal_error', 'fatal_error',
  'thread_not_found', 'invalid_thread_ts',
]);

// 通知専用チャンネル（C0A8QP9QA9F）では、このプロジェクトの親投稿「【carelink】」のスレッドへ入れる
// （2026-12-13 本人決定。親投稿は業務Botで作成済み、ts は notify-hub/docs/parents.tsv）。
// SLACK_THREAD_TS を設定するとその値を使い、空文字にすると直下へ投稿する。別チャンネルでは明示設定時だけ使う。
export const SLACK_PROJECT_CHANNEL = 'C0A8QP9QA9F';
export const SLACK_PROJECT_THREAD_TS_DEFAULT = '1797150589.437229';

/** 宛先チャンネルに付ける親投稿の ts。付けないときは undefined。 */
export function projectThreadTs(channel: string): string | undefined {
  const configured = process.env.SLACK_THREAD_TS;
  const value = (configured ?? (channel === SLACK_PROJECT_CHANNEL ? SLACK_PROJECT_THREAD_TS_DEFAULT : '')).trim();
  return /^\d{1,16}\.\d{6}$/.test(value) ? value : undefined;
}
const TRANSIENT_GROUPING_SUPPRESSION_MS = 60 * 60 * 1000;
const transientGroupingSuppressions = new Map<string, number>();

function isGroupingSuppressed(threadKey: string): boolean {
  const now = Date.now();
  for (const [key, expiresAt] of transientGroupingSuppressions) {
    if (expiresAt <= now) transientGroupingSuppressions.delete(key);
  }
  return (transientGroupingSuppressions.get(threadKey) ?? 0) > now;
}

export interface SlackPostOptions {
  /** チャンネル ID（C01XXXXXXX）または `#name`。未指定時は SLACK_DEFAULT_CHANNEL */
  channel?: string;
  /** プレーンテキスト（blocks 未指定時の表示 / 通知バッジ） */
  text?: string;
  /** Block Kit（ボタン・section 等のリッチ表示）。指定時は text を補助テキストとして渡すこと */
  blocks?: unknown[];
  /** 親メッセージの ts（指定するとそのスレッドに返信） */
  thread_ts?: string;
  /** 親メッセージへの返信時、チャンネル本体にも broadcast するか */
  reply_broadcast?: boolean;
  /** Bot の表示名カスタム（chat:write.customize scope 要） */
  username?: string;
  /** Bot のアイコン絵文字カスタム（chat:write.customize scope 要） */
  icon_emoji?: string;
  unfurl_links?: boolean;
  unfurl_media?: boolean;
  /**
   * true のとき、プロジェクトの親投稿のスレッドへ入れる（projectThreadTs）。thread_ts を指定したときは無視。
   * 本人の対応が要る通知・ボタン付き・自前でスレッドを使う通知には付けない（チャンネル直下のまま）。
   * 親投稿が見つからない（thread_not_found 等）ときは 1 回だけ直下へ送り直す（通知を失わない）。
   */
  projectThread?: boolean;
}

export interface SlackPostResult {
  ok: boolean;
  /** 投稿に成功した場合の message ts（thread_ts として後続呼び出しに使える） */
  ts?: string;
  channel?: string;
  /** Slack 側のエラーコード（ok=false 時のみ） */
  error?: string;
  /** HTTP 429 のとき Slack が指定した待ち秒数（Retry-After）。読めなければ無し */
  retryAfterSec?: number;
}

/**
 * Slack chat.postMessage を呼び出す。
 *
 * 失敗時は ok:false の SlackPostResult を返す（throw しない）。
 * 呼び出し側が fire-and-forget で投げる場合に本体応答を壊さないため。
 *
 * SLACK_BOT_TOKEN 未設定時も error: 'not_configured' を返すのみ。
 */
export async function postToSlack(opts: SlackPostOptions): Promise<SlackPostResult> {
  // 公開閲覧専用の Preview は誰でも開ける。そこには本番の Slack トークンが入っているが、
  // middleware の対象外の API（withRoute を使わないもの）は Preview でも処理まで届くため、
  // 送信の唯一の出口であるここで止める（外部の人が本番の Slack へ投稿させられないように）。
  if (isPublicReadOnlyPreview()) return { ok: false, error: 'preview_read_only' };
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = opts.channel || process.env.SLACK_DEFAULT_CHANNEL;

  if (!token) return { ok: false, error: 'not_configured' };
  if (!channel) return { ok: false, error: 'no_channel' };
  if (!opts.text && !opts.blocks) return { ok: false, error: 'empty_payload' };

  const threadTs = opts.thread_ts || (opts.projectThread ? projectThreadTs(channel) : undefined);
  const first = await sendPostMessage(token, channel, { ...opts, thread_ts: threadTs });
  if (!opts.thread_ts && threadTs && (first.error === 'thread_not_found' || first.error === 'invalid_thread_ts')) {
    return sendPostMessage(token, channel, { ...opts, thread_ts: undefined });
  }
  return first;
}

async function sendPostMessage(token: string, channel: string, opts: SlackPostOptions): Promise<SlackPostResult> {
  const body: Record<string, unknown> = { channel };
  if (opts.text) body.text = opts.text;
  if (opts.blocks) body.blocks = opts.blocks;
  if (opts.thread_ts) body.thread_ts = opts.thread_ts;
  if (opts.reply_broadcast) body.reply_broadcast = true;
  if (opts.username) body.username = opts.username;
  if (opts.icon_emoji) body.icon_emoji = opts.icon_emoji;
  if (opts.unfurl_links !== undefined) body.unfurl_links = opts.unfurl_links;
  if (opts.unfurl_media !== undefined) body.unfurl_media = opts.unfurl_media;

  try {
    const res = await fetch(`${SLACK_API_BASE}/chat.postMessage`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after'));
      return res.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0
        ? { ok: false, error: 'http_429', retryAfterSec: retryAfter }
        : { ok: false, error: `http_${res.status}` };
    }

    const json = (await res.json()) as { ok: unknown; ts?: string; channel?: string; error?: unknown };
    // ok は真偽値の true だけを成功にする（文字列の "false" や数値を成功に読み替えない）
    if (json.ok !== true) return { ok: false, error: typeof json.error === 'string' && SAFE_SLACK_ERROR_CODES.has(json.error) ? json.error : 'unknown' };
    return { ok: true, ts: json.ts, channel: json.channel };
  } catch {
    return { ok: false, error: 'fetch_failed' };
  }
}

// ===== Phase 7c: Incident thread 集約 =====

/**
 * 同じ thread_key で連発する通知を Slack スレッドに集約する。
 *
 * 動作:
 *  1. supabase RPC get_incident_thread(thread_key) で既存スレッド ts を取得
 *  2. 見つかれば thread_ts 指定で reply（同スレッド内に追加）
 *  3. 見つからなければ通常投稿 → record_incident_thread(...) で ts 保存
 *
 * 期限: 24h（migration で設定）。それを超えると新スレッドが立つ。
 *
 * 例: thread_key = `alert:route=/api/profile:commit=abc1234`
 *     → 同 route + 同 commit の 500 連発が 1 スレッドにまとまる
 */
export async function postToSlackWithThreadGrouping(opts: {
  thread_key: string;
  channel?: string;
  text?: string;
  blocks?: unknown[];
}): Promise<SlackPostResult> {
  const channel = opts.channel || process.env.SLACK_DEFAULT_CHANNEL;
  if (!channel) return { ok: false, error: 'no_channel' };

  // 直前の522で同一障害を投稿済みなら、障害中のSupabase RPC自体を再実行しない。
  // SlackにもDBにも依存しないprocess内Mapなので、接続障害を増幅させずに通知連投を防ぐ。
  if (isGroupingSuppressed(opts.thread_key)) return { ok: true };

  // 1. 既存スレッド ts を取得
  let existingTs: string | null = null;
  let transientGroupingFailure = false;
  try {
    const supabase = createServiceRoleClient();
    const { data, error } = await supabase.rpc('get_incident_thread', {
      p_key: opts.thread_key,
    });
    if (!error && Array.isArray(data) && data.length > 0) {
      existingTs = data[0].thread_ts;
    } else if (error) {
      transientGroupingFailure = isTransientSupabaseError(error);
      console.error('[slack-thread] get_incident_thread failed:', transientGroupingFailure ? 'Supabase 接続障害（Cloudflare 522）' : 'dependency_failure');
    }
  } catch (e) {
    // RPC 失敗時は thread 集約なしで通常投稿にフォールバック
    transientGroupingFailure = isTransientSupabaseError(e);
    console.error('[slack-thread] get_incident_thread failed:', transientGroupingFailure ? 'Supabase 接続障害（Cloudflare 522）' : 'dependency_failure');
  }

  // 通知専用チャンネルでは障害別の旧親より固定親を優先する。
  // 明示した親への投稿に失敗しても直下へ再送しない。
  if (channel === SLACK_PROJECT_CHANNEL) {
    existingTs = projectThreadTs(channel) ?? null;
    if (existingTs !== SLACK_PROJECT_THREAD_TS_DEFAULT) return { ok: false, error: 'invalid_thread_ts' };
  }
  // その他のチャンネルでは既存の障害別集約を維持する。
  const postResult = await postToSlack({
    channel,
    text: opts.text,
    blocks: opts.blocks,
    ...(existingTs ? { thread_ts: existingTs } : {}),
  });

  if (!postResult.ok || !postResult.ts) return postResult;

  // Supabase 側のスレッド集約が障害中でも、最初の Slack 通知だけは届ける。同一インスタンス内の
  // 同じ障害は以後 1 時間抑制するため、15分間隔の cron が新規投稿を連投しない。
  // サーバーレスの再起動をまたぐ恒久的な抑制は、Supabase 以外の独立ストア導入時に拡張する。
  if (transientGroupingFailure) {
    transientGroupingSuppressions.set(opts.thread_key, Date.now() + TRANSIENT_GROUPING_SUPPRESSION_MS);
  }

  // 3. 親メッセージとして post した場合のみ ts を DB に保存
  //    （reply の場合は親 ts を上書きしてはいけない）
  if (!existingTs && !transientGroupingFailure) {
    try {
      const supabase = createServiceRoleClient();
      const { error } = await supabase.rpc('record_incident_thread', {
        p_key: opts.thread_key,
        p_channel: postResult.channel || channel,
        p_thread_ts: postResult.ts,
      });
      if (error) console.error('[slack-thread] record_incident_thread failed:', 'dependency_failure');
    } catch {
      // 記録失敗は致命ではない（次回も親として post されるだけ）
      console.error('[slack-thread] record_incident_thread failed:', 'dependency_failure');
    }
  }

  return postResult;
}

/**
 * ボタン操作の response_url として送ってよい値か。受信した JSON の値は文字列とは限らないので型から確かめる
 * （数値などで startsWith が例外になり、本人への代替の返事まで止まっていた・Codex 指摘 SLACK-10）。
 */
export function isSlackResponseUrl(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('https://hooks.slack.com/');
}

/**
 * Slack ユーザーのメールアドレスを users.info で取る（ボタンを押した人の確認用・users:read.email の権限が要る）。
 * 取れない・退会済み・bot・Preview は null。throw しない。
 */
export async function getSlackUserEmail(userId: string): Promise<string | null> {
  if (isPublicReadOnlyPreview()) return null;
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) return null;
  try {
    const res = await fetch(`${SLACK_API_BASE}/users.info?user=${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${token}` } });
    // HTTP が失敗なら本文に関係なく本人確認を打ち切る（Codex 指摘 SLACK-09）
    if (!res.ok) return null;
    const json = await res.json() as { ok?: unknown; user?: { deleted?: boolean; is_bot?: boolean; profile?: { email?: string } } };
    if (json.ok !== true || !json.user || json.user.deleted || json.user.is_bot) return null;
    const email = json.user.profile?.email?.trim().toLowerCase();
    return email ? email : null;
  } catch {
    return null;
  }
}

/**
 * ボタン操作の response_url を使って、元のメッセージのスレッドにチャンネルの全員へ見える返信を送る。
 * bot がチャンネルに投稿できない（not_in_channel 等）ときでも、response_url は Slack が操作に対して用意した
 * 送り先なので届く（Codex 指摘 SLACK-08・Slack 公式「Publishing responses in thread」）。
 * HTTP の成功だけで届いたとみなす（response_url は成功時に本文で ok を返さないため）。
 */
export async function replyInThreadViaResponseUrl(
  responseUrl: unknown,
  threadTs: string,
  text: string,
  blocks: Record<string, unknown>[],
): Promise<boolean> {
  if (isPublicReadOnlyPreview()) return false;
  if (!isSlackResponseUrl(responseUrl)) return false;
  try {
    const res = await fetch(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response_type: 'in_channel', replace_original: false, thread_ts: threadTs, text, blocks }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * ボタン操作への返事を、押した本人にだけ見える形で返す（response_url）。
 * 送り先は Slack の hooks.slack.com だけに限る（payload の値をそのまま送り先にしないため）。throw しない。
 * response_url が無い・Slack 以外のときは、channel と user が分かれば chat.postEphemeral で本人にだけ返す
 * （Slack の block_actions では response_url は必ず付くとは限らない・Codex 指摘 SLACK-02）。
 * text は通知の要約に使われ Slack の書式として解釈されるので、利用者の入力は blocks（plain_text）にだけ入れる。
 * 本人に届いたと Slack が答えたら true。どの経路も受け付けられなければ記録して false（throw しない）。
 */
export async function respondToSlackAction(
  responseUrl: unknown,
  text: string,
  extra: { blocks?: Record<string, unknown>[]; channel?: string; user?: string } = {},
): Promise<boolean> {
  if (isPublicReadOnlyPreview()) return false;
  const blocks = extra.blocks ? { blocks: extra.blocks } : {};
  // 1. response_url（Slack が受け付けたか HTTP の状態まで確かめる）。だめなら 2. へ進む（Codex 指摘 SLACK-02）
  if (isSlackResponseUrl(responseUrl)) {
    try {
      const res = await fetch(responseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text, ...blocks }), signal: AbortSignal.timeout(10000) });
      if (res.ok) return true;
    } catch {
      // 2. へ進む
    }
  }
  // 2. chat.postEphemeral（Slack の ok まで確かめる）
  const token = process.env.SLACK_BOT_TOKEN;
  if (token && extra.channel && extra.user) {
    try {
      const res = await fetch(`${SLACK_API_BASE}/chat.postEphemeral`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ channel: extra.channel, user: extra.user, text, ...blocks }),
        signal: AbortSignal.timeout(10000),
      });
      // HTTP の成功と Slack の ok の両方がそろったときだけ届いたとみなす（Codex 指摘 SLACK-05）
      const json = await res.json() as { ok?: unknown };
      if (res.ok && json.ok === true) return true;
    } catch {
      // 下で記録する
    }
  }
  console.error('[slack] respond failed:', 'notification_failure');
  return false;
}

// ===== Block Kit ヘルパー（Phase 7b で活用） =====

/**
 * セクションブロック（テキスト or fields）
 */
export function sectionBlock(text: string, fields?: string[]): Record<string, unknown> {
  const block: Record<string, unknown> = {
    type: 'section',
    text: { type: 'mrkdwn', text },
  };
  if (fields && fields.length > 0) {
    block.fields = fields.map((f) => ({ type: 'mrkdwn', text: f }));
  }
  return block;
}

/**
 * 見出しブロック（大きく太い文字の見出し）。
 * 「*太字*」の記号は、日本語の文字が隣り合うと太字にならず記号のまま出るため、見出しはこれを使う（2026年11月27日）。
 * Slack の上限 150 文字を超える分は切る。
 */
export function headerBlock(text: string): Record<string, unknown> {
  const chars = Array.from(text);
  return { type: 'header', text: { type: 'plain_text', text: chars.length > 150 ? `${chars.slice(0, 149).join('')}…` : text, emoji: true } };
}

/** 書式を解釈させない文のブロック（利用者の入力や「*」を含む文をそのまま出す）。 */
export function plainTextBlock(text: string): Record<string, unknown> {
  return { type: 'section', text: { type: 'plain_text', text, emoji: false } };
}

/**
 * ボタンブロック（actions 内に入れる）
 * @param text ボタン表示テキスト
 * @param action_id Slack interactions endpoint で受け取る action 識別子
 * @param value 任意のメタデータ（受信側で取得可能）
 * @param style 'primary' | 'danger' | undefined
 */
export function buttonElement(
  text: string,
  action_id: string,
  value?: string,
  style?: 'primary' | 'danger'
): Record<string, unknown> {
  const btn: Record<string, unknown> = {
    type: 'button',
    text: { type: 'plain_text', text, emoji: true },
    action_id,
  };
  if (value !== undefined) btn.value = value;
  if (style) btn.style = style;
  return btn;
}

/**
 * リンクボタン（クリックで URL に飛ぶ、interactions 不要）
 */
export function linkButtonElement(text: string, url: string): Record<string, unknown> {
  return {
    type: 'button',
    text: { type: 'plain_text', text, emoji: true },
    url,
  };
}

/**
 * アクションブロック（ボタン群のコンテナ）
 */
export function actionsBlock(elements: Record<string, unknown>[]): Record<string, unknown> {
  return { type: 'actions', elements };
}

/**
 * コンテキスト（小さい補助テキスト）
 */
export function contextBlock(items: string[]): Record<string, unknown> {
  return {
    type: 'context',
    elements: items.map((t) => ({ type: 'mrkdwn', text: t })),
  };
}
