import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { withDeadline } from './deadline';
import { deliverOperatorNotices } from './operator-notice-outbox';
import { createServiceRoleClient } from './supabase-server';

/** 1行を取り出して Slack・メールへ送り、印を付けるまでの上限（deliverOperatorNotices が1行に要る約16秒＋余裕） */
const BUDGET_MS = 20_000;
/** 送信待ちの行の更新の上限 */
const MARK_TIMEOUT_MS = 5_000;

/**
 * 本人LINEへ送れなかった・届いていない可能性がある相談の知らせを、その場で運営（Slack・メール）へ送る。
 * 知らせは DB が送信待ち（operator_notices）に記録済みなので、ここで送れなくても死活監視の回（30分ごと）が送り直す。
 * そのため例外を投げず、相談の処理結果を変えない。
 */
export async function deliverLineSupportOperatorNotice(eventId: string): Promise<void> {
  try {
    const result = await deliverOperatorNotices(createServiceRoleClient() as SupabaseClient, new Date(), [`line-support-operator:${eventId}`], BUDGET_MS);
    if (result.failed > 0) console.warn('[line-support-operator-notice] delivery deferred to the scheduled retry');
  } catch {
    console.warn('[line-support-operator-notice] delivery deferred to the scheduled retry');
  }
}

/**
 * 返信案を作れなかった知らせ（DB が「送信中」の印を付けて記録済み）を、その場の Slack 通知の結果に合わせて片付ける。
 * 届いたら送信済みにする。届かなければ印を外し、すぐ後の処理か死活監視の回が Slack とメールで送り直せるようにする。
 * 更新できなくても印は5分で切れ、死活監視の回が送る（重なっても運営に2回届くだけで、届かないことはない）。
 */
export async function settleLineSupportFallbackNotice(eventId: string, posted: boolean): Promise<void> {
  try {
    const at = new Date().toISOString();
    const db = createServiceRoleClient() as SupabaseClient;
    const { error } = await withDeadline(
      db.from('operator_notices').update(posted ? { slack_sent_at: at, sent_at: at } : { claimed_at: null })
        .eq('key', `line-support-operator:${eventId}`).is('sent_at', null).abortSignal(AbortSignal.timeout(MARK_TIMEOUT_MS)),
      MARK_TIMEOUT_MS, 'fallback-notice');
    if (error !== null) throw new Error('unavailable');
  } catch {
    console.warn('[line-support-operator-notice] fallback receipt deferred to the scheduled retry');
  }
}

/** 途中で10分以上止まっている相談を送信待ちに積み、件数を返す（判定は DB が行う）。読めない・形が違うときは例外。 */
export async function enqueueStalledLineSupportNotices(db: SupabaseClient, now: Date, timeoutMs: number): Promise<number> {
  const { data, error } = await withDeadline(
    db.rpc('enqueue_stalled_line_support_notices', { p_now: now.toISOString() }).abortSignal(AbortSignal.timeout(timeoutMs)),
    timeoutMs, 'line-support-stalled');
  if (error !== null) throw new Error('line_support_stalled_failed');
  return z.number().int().min(0).parse(data);
}
