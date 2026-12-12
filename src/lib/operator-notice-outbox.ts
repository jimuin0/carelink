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
/** 1回の送信の巡回全体の上限。過ぎたら残りの行は送らずに返す（送信中の印の期限後に次の回が送る・ON-12） */
const DELIVERY_BUDGET_MS = 30_000;
/** 1件の送信（Slack・メール）の上限 */
const NOTIFY_TIMEOUT_MS = 15_000;

const payloadSchema = z.object({
  title: z.string().min(1).max(200),
  lines: z.array(z.object({ label: z.string().min(1).max(50), value: z.string().max(2000) }).strict()).max(20),
  adminPath: z.string().regex(/^\/admin\/[a-z0-9\-/]*$/).optional(),
  whereToCheck: z.string().min(1).max(200).optional(),
}).strict();
const claimedRow = z.object({ key: z.string().min(1), payload: z.unknown() }).strict();

const timeout = () => AbortSignal.timeout(DB_TIMEOUT_MS);

/** 出来事を送信待ちに記録する（既にあれば何もしない）。記録できない・応答が来なければ例外。 */
export async function enqueueOperatorNotice(db: SupabaseClient, key: string, notice: OperatorNotice): Promise<void> {
  const payload = payloadSchema.parse(notice);
  const { error } = await db.from('operator_notices').upsert({ key, payload }, { onConflict: 'key', ignoreDuplicates: true }).abortSignal(timeout());
  if (error) throw new Error('operator_notice_enqueue_failed');
}

export type ReportResult = { submitted: number; listingReport: number; moderationReport: number };

/**
 * 書類の提出・毎朝の確認待ち・審査待ちを送信待ちに積む（判定は DB の enqueue_operator_reports が1文で行う）。
 * 読めない・応答が来ない・結果の形が違うときは例外（「0件」と取り違えない）。
 */
export async function enqueueOperatorReports(db: SupabaseClient, now: Date, daily: boolean): Promise<ReportResult> {
  const { data, error } = await db.rpc('enqueue_operator_reports', { p_now: now.toISOString(), p_daily: daily }).abortSignal(timeout());
  if (error) throw new Error('operator_reports_failed');
  const count = z.number().int().min(0);
  return z.object({ submitted: count, listingReport: count, moderationReport: count }).strict().parse(data);
}

/** skipped：巡回の上限時間を過ぎて送らなかった行（次の回が送る） */
export type DeliveryResult = { sent: number; failed: number; skipped: number };

/**
 * 送信待ちを送る。DB の claim_operator_notices が、ほかの回が掴んでいない行だけを1文で「送信中」にして返す
 * （同時に動いても同じ行を2回送らない。送ろうとしていないもの→古い印のもの、の順なので届かない行が後ろを塞がない）。
 * keys を渡せばその出来事だけを取り出して送る。
 * 取り出せない・応答が来ないときは例外。送れなかった行・送信済みにできなかった行は failed に数えて次へ進む。
 */
export async function deliverOperatorNotices(db: SupabaseClient, now: Date, keys?: string[]): Promise<DeliveryResult> {
  const { data, error } = await db.rpc('claim_operator_notices', { p_now: now.toISOString(), p_limit: BATCH, p_keys: keys ?? null }).abortSignal(timeout());
  if (error || !Array.isArray(data)) throw new Error('operator_notice_read_failed');
  const result: DeliveryResult = { sent: 0, failed: 0, skipped: 0 };
  const deadline = Date.now() + DELIVERY_BUDGET_MS;
  const seen = new Set<string>();
  for (const raw of data) {
    if (Date.now() >= deadline) { result.skipped += 1; continue; }
    const row = claimedRow.safeParse(raw);
    const payload = row.success ? payloadSchema.safeParse(row.data.payload) : null;
    if (!row.success || !payload?.success) { result.failed += 1; continue; }
    // 頼んだ鍵以外・同じ鍵の2行目は送らない（DB の返り値を信じきらない・ON-14）
    if ((keys && !keys.includes(row.data.key)) || seen.has(row.data.key)) { result.failed += 1; continue; }
    seen.add(row.data.key);
    const sent = await withDeadline(notifyOperator(payload.data as OperatorNotice), NOTIFY_TIMEOUT_MS, 'notify')
      .catch(() => ({ slack: false, email: false }));
    if (!sent.slack && !sent.email) { result.failed += 1; continue; }
    // 送れたのに送信済みにできなかったときは、印の期限後に重ねて送ることがある（取りこぼしより重複を選ぶ）
    const done = await db.from('operator_notices').update({ sent_at: new Date().toISOString() }).eq('key', row.data.key)
      .abortSignal(timeout()).then((r) => r, () => ({ error: 'timeout' }));
    if (done.error) { result.failed += 1; continue; }
    result.sent += 1;
  }
  return result;
}

