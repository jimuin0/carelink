import type { SupabaseClient } from '@supabase/supabase-js';
import { deliverOperatorNotices } from './operator-notice-outbox';
import { createServiceRoleClient } from './supabase-server';

/** 1行を取り出して Slack・メールへ送り、印を付けるまでの上限（deliverOperatorNotices が1行に要る約16秒＋余裕） */
const BUDGET_MS = 20_000;

/**
 * 担当者が無効で本人LINEへ送れなかった相談の知らせを、その場で運営（Slack・メール）へ送る。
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
