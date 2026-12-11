import type { SupabaseClient } from '@supabase/supabase-js';
import { claimDailyOperatorReport, notifyOperator } from '@/lib/operator-notify';

/** moderation_queue.content_type の取りうる値（CHECK 制約 moderation_queue_content_type_check と同じ） */
const TYPES = [
  ['review', '口コミ'],
  ['photo', '写真'],
  ['qa_answer', 'Q&A の回答'],
  ['blog_comment', 'ブログのコメント'],
] as const;
const OPEN = ['pending', 'escalated'];

async function count(db: SupabaseClient, type: string | null): Promise<number> {
  let query = db.from('moderation_queue').select('id', { count: 'exact', head: true }).in('status', OPEN);
  if (type) query = query.eq('content_type', type);
  const { count: n, error } = await query;
  if (error || typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error('moderation_unavailable');
  return n;
}

/**
 * 審査待ち（moderation_queue の pending・escalated）を種類ごとに数える。
 * 通報された口コミ、自動検知した怪しい口コミ、医療広告で使えない表現の口コミがここに入る（整理表 7・14・23番）。
 * 行を読んで数えると上限で内訳が欠けるので、種類ごとに件数だけを数える（Codex 指摘 ON-06）。
 * 読めない、又は種類の合計が全体と合わない（制約の外の値がある）ときは例外を投げる（「0件」と取り違えない・ON-07）。
 */
export async function countModerationBacklog(db: SupabaseClient): Promise<{ total: number; byType: { label: string; count: number }[] }> {
  const [total, ...each] = await Promise.all([count(db, null), ...TYPES.map(([type]) => count(db, type))]);
  if (each.reduce((sum, n) => sum + n, 0) !== total) throw new Error('moderation_unknown_type');
  return { total, byType: TYPES.map(([, label], i) => ({ label, count: each[i] })).filter((item) => item.count > 0) };
}

/** 毎朝1回、審査待ちがあれば運営へ Slack とメールで知らせる。無ければ 'none'、同じ日の2回目は 'already'。 */
export async function reportModerationBacklog(db: SupabaseClient, now: Date): Promise<number | 'none' | 'already'> {
  const { total, byType } = await countModerationBacklog(db);
  if (total === 0) return 'none';
  if (!(await claimDailyOperatorReport(db, 'moderation', now))) return 'already';
  await notifyOperator({
    title: `審査待ちの投稿が${total}件あります（通報・自動検知・表現の確認）`,
    lines: byType.map((item) => ({ label: item.label, value: `${item.count}件` })),
    adminPath: '/admin/moderation',
  });
  return total;
}
