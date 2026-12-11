import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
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

/** 送り直す期間。これより古い送信待ちは諦める（死活監視の error と cron_logs に残る） */
const RETRY_DAYS = 7;
/** 送信中の印の有効期間。これより古い印は、途中で止まったものとして取り直す */
const CLAIM_LEASE_MS = 10 * 60 * 1000;
const BATCH = 50;

const payloadSchema = z.object({
  title: z.string().min(1).max(200),
  lines: z.array(z.object({ label: z.string().min(1).max(50), value: z.string().max(2000) }).strict()).max(20),
  adminPath: z.string().regex(/^\/admin\/[a-z0-9\-/]*$/).optional(),
  whereToCheck: z.string().min(1).max(200).optional(),
}).strict();
const rowSchema = z.object({ key: z.string(), payload: z.unknown() });

/** 出来事を送信待ちに記録する（既にあれば何もしない）。記録できなければ例外。 */
export async function enqueueOperatorNotice(db: SupabaseClient, key: string, notice: OperatorNotice): Promise<void> {
  const payload = payloadSchema.parse(notice);
  const { error } = await db.from('operator_notices').upsert({ key, payload }, { onConflict: 'key', ignoreDuplicates: true });
  if (error) throw new Error('operator_notice_enqueue_failed');
}

export type DeliveryResult = { sent: number; failed: number };

/**
 * 送信待ちを送る。keys を渡せばその出来事だけ、省けば期間内の送信待ち全部（死活監視の回で使う）。
 * 1件ずつ「送信中」の印を条件付きで付けてから送るので、同時に動いても同じ通知を2回送らない。
 * 読めない・印を付けられないときは例外。送信が両方失敗したものは failed に数え、印の期限が切れたら送り直す。
 */
export async function deliverOperatorNotices(db: SupabaseClient, now: Date, keys?: string[]): Promise<DeliveryResult> {
  const since = new Date(now.getTime() - RETRY_DAYS * 86400_000).toISOString();
  const staleClaim = new Date(now.getTime() - CLAIM_LEASE_MS).toISOString();
  let query = db.from('operator_notices').select('key,payload').is('sent_at', null).gte('created_at', since)
    .or(`claimed_at.is.null,claimed_at.lt.${staleClaim}`)
    // まだ送ろうとしていないもの → 送ろうとしたのが古いもの、の順。届かないものが先頭に居座って後ろを塞がない（Codex 指摘 ON-12）
    .order('claimed_at', { ascending: true, nullsFirst: true }).order('created_at', { ascending: true }).limit(BATCH);
  if (keys) query = query.in('key', keys);
  const { data, error } = await query;
  if (error) throw new Error('operator_notice_read_failed');
  const rows = z.array(rowSchema).parse(data);
  const result: DeliveryResult = { sent: 0, failed: 0 };
  for (const row of rows) {
    const claim = await db.from('operator_notices').update({ claimed_at: now.toISOString() })
      .eq('key', row.key).is('sent_at', null).or(`claimed_at.is.null,claimed_at.lt.${staleClaim}`).select('key');
    // 印を付けられない・結果が合わない行は失敗に数えて次の行へ進む（1行が後ろを塞がない・Codex 指摘 ON-12）
    if (claim.error || !Array.isArray(claim.data)) { result.failed += 1; continue; }
    if (claim.data.length === 0) continue; // ほかの回が送っている
    // 印を付けた行がこの鍵の1行でなければ、書き込みの結果を信じない（Codex 指摘 ON-14）
    const claimed = z.array(z.object({ key: z.literal(row.key) })).length(1).safeParse(claim.data);
    if (!claimed.success) { result.failed += 1; continue; }
    const payload = payloadSchema.safeParse(row.payload);
    if (!payload.success) { result.failed += 1; continue; }
    const sent = await notifyOperator(payload.data as OperatorNotice);
    if (!sent.slack && !sent.email) { result.failed += 1; continue; }
    const done = await db.from('operator_notices').update({ sent_at: new Date().toISOString() }).eq('key', row.key);
    // 送れたのに送信済みにできなかったときは、印の期限後に重ねて送ることがある（取りこぼしより重複を選ぶ）
    if (done.error) { result.failed += 1; continue; }
    result.sent += 1;
  }
  return result;
}
