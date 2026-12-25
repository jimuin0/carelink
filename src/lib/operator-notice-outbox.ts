import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { withDeadline } from './deadline';
import { notifyOperator, type OperatorNotice } from '@/lib/operator-notify';

/**
 * 運営への通知の送信待ち（public.operator_notices・2026年12月12日 新設）。
 *
 * 【なぜ表を作ったか】同じ出来事を1回だけ知らせる判定を、流量制限の枠や死活監視の実行記録から
 * 推し量っていたため、枠が消える・記録が残らない・送信が両方失敗した、のどれかで
 * 「2回届く」「1回も届かない」が繰り返し起きた（Codex 指摘 ON-01・ON-02・ON-12）。
 * 出来事ごとの鍵で1行だけ記録し（記録できなければ呼び出し側が失敗として扱う）、
 * Slack かメールのどちらかに届いたときだけ送信済みにする。届かなければ死活監視の回ごとに送り直す。
 */

/** DB への1回の問い合わせの上限時間。応答が来なくても後ろの処理と記録を止めない（Codex 指摘 ON-03・12・18） */
const DB_TIMEOUT_MS = 10_000;
const BATCH = 50;
/** 1回の送信の巡回全体の上限。過ぎたら残りの行は取り出さずに返す（次の回が送る・ON-12）。上限を超えて待つ処理は無い */
const DELIVERY_BUDGET_MS = 30_000;
/** 届いた経路の印を付ける時間。送信はこの分を残して打ち切る（送れたのに印を付けられない、を減らす・ON-18） */
const MARK_RESERVE_MS = 4_000;
/** Slack 送信の上限（src/lib/slack.ts の fetch が10秒で打ち切る）。Slack は途中で打ち切らずに待つので、これだけの時間が要る */
const SLACK_MAX_MS = 10_500;
/** 1行を取り出してよい最小の残り時間（印4秒＋メール送信の最小3秒）。これを下回るなら取り出さない（取り出して送らない行を作らない・ON-12） */
const MIN_SEND_MS = SLACK_MAX_MS + MARK_RESERVE_MS;
/** 取り出し（RPC）に最低限あてる時間。取り出しは「残り − 送信に要る時間」まで待つ */
const CLAIM_MIN_MS = 1_000;
/** 取り出しの応答から送信を始めるまでの余裕 */
const CLAIM_SLACK_MS = 500;
/** 1件の送信（Slack・メール）の上限 */
const NOTIFY_TIMEOUT_MS = 15_000;

const payloadSchema = z.object({
  title: z.string().min(1).max(200),
  lines: z.array(z.object({ label: z.string().min(1).max(50), value: z.string().max(2000) }).strict()).max(20),
  adminPath: z.string().regex(/^\/admin\/[a-z0-9\-/]*$/).optional(),
  whereToCheck: z.string().min(1).max(200).optional(),
}).strict();
const claimedRow = z.object({ key: z.string().min(1), payload: z.unknown(), slack_sent: z.boolean(), email_sent: z.boolean(), email_until: z.string().nullable() }).strict();

const timeout = () => AbortSignal.timeout(DB_TIMEOUT_MS);

/** 出来事を送信待ちに記録する（既にあれば何もしない）。記録できない・応答が来なければ例外。 */
export async function enqueueOperatorNotice(db: SupabaseClient, key: string, notice: OperatorNotice): Promise<void> {
  const payload = payloadSchema.parse(notice);
  // 依存層が打ち切りの合図に応じなくても、上限時間で必ず返す（PAY.JP に再送させる・Codex 指摘 ON-03）
  const { error } = await withDeadline(
    db.from('operator_notices').upsert({ key, payload }, { onConflict: 'key', ignoreDuplicates: true }).abortSignal(timeout()),
    DB_TIMEOUT_MS, 'enqueue');
  if (error !== null) throw new Error('operator_notice_enqueue_failed');
}

/** 積んだ件数（その種類の分だけが 0 以上） */
export type ReportResult = { submitted: number; listingReport: number; moderationReport: number };

/**
 * 書類の提出・毎朝の確認待ち・審査待ちを送信待ちに積む（判定は DB の enqueue_operator_reports が1文で行う）。
 * 読めない・応答が来ない・結果の形が違うときは例外（「0件」と取り違えない）。
 */
export type ReportKind = 'submitted' | 'listing' | 'moderation';

export async function enqueueOperatorReports(db: SupabaseClient, now: Date, kind: ReportKind, timeoutMs = DB_TIMEOUT_MS): Promise<ReportResult> {
  const { data, error } = await withDeadline(
    db.rpc('enqueue_operator_reports', { p_now: now.toISOString(), p_kind: kind }).abortSignal(AbortSignal.timeout(Math.max(1, timeoutMs))),
    Math.max(1, timeoutMs), 'reports');
  if (error !== null) throw new Error('operator_reports_failed');
  const count = z.number().int().min(0);
  const result = z.object({ submitted: count, listingReport: count, moderationReport: count }).strict().parse(data);
  // 頼んだ種類以外の件数が入っていたら、取り違えとして失敗にする。朝の報告は1回に1件までしか積まない（Codex 指摘 ON-23）
  const own = { submitted: 'submitted', listing: 'listingReport', moderation: 'moderationReport' } as const;
  for (const k of Object.keys(result) as (keyof ReportResult)[]) {
    if (k !== own[kind] && result[k] !== 0) throw new Error('operator_reports_mismatch');
  }
  if (kind !== 'submitted' && result[own[kind]] > 1) throw new Error('operator_reports_mismatch');
  return result;
}

/** 送信の印を付ける。巡回の残り時間の中でだけ待ち、付けられたかを返す */
async function markRow(db: SupabaseClient, key: string, claimedAt: string, mark: Record<string, string>, left: () => number): Promise<boolean> {
  const ms = Math.max(1, Math.min(DB_TIMEOUT_MS, left()));
  try {
    const done = await withDeadline(
      db.from('operator_notices').update(mark).eq('key', key)
        .eq('claimed_at', claimedAt).select('key').abortSignal(AbortSignal.timeout(ms)),
      ms, 'done');
    return done?.error === null && Array.isArray(done.data) && done.data.length === 1 && done.data[0]?.key === key;
  } catch {
    // 更新開始時の例外もこの行の失敗にとどめ、後続の通知と巡回結果を失わない（ON-12）。
    return false;
  }
}

/** PostgREST が返す UTC の時刻（…+00:00 / …Z）だけを読む。実在しない日付・ほかの形は NaN（補正された期限で送らない・ON-01） */
function strictTime(text: string): number {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,6})?(Z|\+00:00)$/.exec(text);
  if (!m) return NaN;
  const t = Date.parse(`${m[1]}${m[2] ?? ''}Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 19) === m[1] ? t : NaN;
}

/** deferred：時間が足りず、送信待ちが残っているかもしれないまま終えた（次の回が送る。呼び出し側は error で知らせる） */
export type DeliveryResult = { sent: number; failed: number; recordFailures?: number; deferred?: true };

/**
 * 送信待ちを送る。DB の claim_operator_notices が、ほかの回が掴んでいない行だけを1文で「送信中」にして返す
 * （同時に動いても同じ行を2回送らない。送ろうとしていないもの→古い印のもの、の順なので届かない行が後ろを塞がない）。
 * keys を渡せばその出来事だけを取り出して送る。
 * 取り出せない・応答が来ないときは例外にせず、失敗1件を数えて送り残し（deferred: true）で返す。送れなかった行・送信済みにできなかった行は failed に数えて次へ進む。
 */
export async function deliverOperatorNotices(db: SupabaseClient, now: Date, keys?: string[], budgetMs = DELIVERY_BUDGET_MS): Promise<DeliveryResult> {
  const result: DeliveryResult = { sent: 0, failed: 0 };
  const deadline = Date.now() + budgetMs;
  const left = () => deadline - Date.now();
  const seen = new Set<string>();
  // 1行ずつ取り出す。取り出した行だけが「送信中」になるので、時間切れで試せなかった行に印は付かず、
  // 次の回で先頭から試される（まとめて取り出すと、試せなかった行まで印が付いて後回しになる・Codex 指摘 ON-12）
  // 1行を取り出すのは、取り出した後に Slack・メールの両方を送って印を付ける時間が残るときだけ
  // （取り出して送らない行を作らない・ON-12。取り出しの待ちは残り時間に合わせて伸ばす・ON-27）
  let drained = false;
  for (let i = 0; i < BATCH; i++) {
    if (left() < CLAIM_MIN_MS + MIN_SEND_MS + CLAIM_SLACK_MS) break;
    const claimMs = left() - MIN_SEND_MS - CLAIM_SLACK_MS;
    // RPCの開始時に例外が出ても、ここまでの送信結果と送り残しを記録する（ON-29）。
    let claimed;
    try {
      claimed = await withDeadline(
        db.rpc('claim_operator_notices', { p_now: now.toISOString(), p_limit: 1, p_keys: keys ?? null }).abortSignal(AbortSignal.timeout(claimMs)),
        claimMs, 'claim');
    } catch {
      claimed = null;
    }
    if (!claimed || claimed.error !== null || !Array.isArray(claimed.data)) {
      result.failed += 1;
      break;
    }
    if (claimed.data.length === 0) { drained = true; break; }
    if (claimed.data.length > 1) { result.failed += claimed.data.length; continue; }
    const row = claimedRow.safeParse(claimed.data[0]);
    const payload = row.success ? payloadSchema.safeParse(row.data.payload) : null;
    if (!row.success || !payload?.success) { result.failed += 1; continue; }
    // 頼んだ鍵以外・同じ鍵の2回目は送らない（DB の返り値を信じきらない・ON-14）
    if ((keys && !keys.includes(row.data.key)) || seen.has(row.data.key)) { result.failed += 1; continue; }
    seen.add(row.data.key);
    const { slack_sent: slackBefore, email_sent: emailBefore, email_until: emailUntil } = row.data;
    // Slack は最後まで待つ。取り出す前に Slack・印の時間（MIN_SEND_MS）が残ることを確かめてある（ON-25・ON-12）
    const slackNow = !slackBefore;
    const notifyMs = Math.max(1, Math.min(NOTIFY_TIMEOUT_MS, left() - MARK_RESERVE_MS));
    // メールは、送信を待ち終える時刻でも期限内のときだけ送る（送る直前の時刻で確かめる・ON-01）
    const untilMs = emailUntil === null ? NaN : strictTime(emailUntil);
    const emailDue = !emailBefore && Number.isFinite(untilMs) && Date.now() + notifyMs < untilMs;
    // 届いていない経路だけを送る。経路ごとに上限を持たせ、片方が遅くてももう片方の結果を失わない（ON-01）。
    // 印を付ける時間を残して打ち切る（巡回全体の上限を超えない・ON-18）
    if (!slackNow && !emailDue) {
      // Slack は届き済みでメールはもう送らない（期限切れ）なら、送り終えた扱いにして次の行へ（ON-27）。
      // 印を付けられなくても Slack には届いている（次の回が閉じ直す）
      if (!(await markRow(db, row.data.key, now.toISOString(), { sent_at: new Date().toISOString() }, left))) {
        result.recordFailures = (result.recordFailures ?? 0) + 1;
      }
      result.sent += 1;
      continue;
    }
    const sent = await notifyOperator(payload.data as OperatorNotice, {
      idempotencyKey: `operator-notice/${row.data.key}`,
      slack: slackNow, email: emailDue,
      timeoutMs: notifyMs,
      // Slack は打ち切らずに待つが、fetch が中断に応じなくても巡回は終える（ON-18）
      slackTimeoutMs: Math.max(SLACK_MAX_MS, left() - MARK_RESERVE_MS),
    }).catch(() => ({ slack: false, email: false }));
    const slackDone = slackBefore || sent.slack;
    // メールは届いたか、もう送らない（期限切れ）なら済んだ扱い
    const emailNow = emailBefore || !emailDue || sent.email;
    if (sent.slack || sent.email) {
      const at = new Date().toISOString();
      const mark = {
        ...(sent.slack ? { slack_sent_at: at } : {}),
        ...(sent.email ? { email_sent_at: at } : {}),
        ...(slackDone && emailNow ? { sent_at: at } : {}),
      };
      // 印は巡回の残り時間の中でだけ待つ。付けられなければ、その経路は次の回に送り直す
      // （Slack は重なることがある。メールは鍵で1通にまとまる）
      if (!(await markRow(db, row.data.key, now.toISOString(), mark, left))) {
        result.recordFailures = (result.recordFailures ?? 0) + 1;
        // 前にどちらかへ届いていれば、運営は知っているので失敗に数えない（ON-24）
        if (slackBefore || emailBefore) result.sent += 1; else result.failed += 1;
        continue;
      }
    }
    // どちらかの経路に一度でも届いていれば運営は知っている。どちらにも届いていなければ失敗（ON-12）
    if (slackBefore || emailBefore || sent.slack || sent.email) result.sent += 1;
    else result.failed += 1;
  }
  if (!drained) result.deferred = true;
  return result;
}


/** 朝の報告（書類確認・審査待ち）を積む時間か。日本時間9時以降なら毎回（その日の鍵で1回にまとまる） */
export function isOperatorMorningReportDue(now: Date): boolean {
  return new Date(now.getTime() + 9 * 3600_000).getUTCHours() >= 9;
}
