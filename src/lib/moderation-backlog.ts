import type { SupabaseClient } from '@supabase/supabase-js';
import { claimOperatorNotice, notifyOperator } from '@/lib/operator-notify';

const TYPE_LABELS: Record<string, string> = { review: '口コミ', photo: '写真', qa_answer: 'Q&A の回答', blog_comment: 'ブログのコメント' };
const SCAN_LIMIT = 500;

/**
 * 審査待ち（moderation_queue の pending・escalated）を種類ごとに数える。
 * 通報された口コミ、自動検知した怪しい口コミ、医療広告で使えない表現の口コミがここに入る（整理表 7・14・23番）。
 * 読めなければ例外を投げる（「0件」と取り違えないため）。
 */
export async function countModerationBacklog(db: SupabaseClient): Promise<{ total: number; byType: Record<string, number>; truncated: boolean }> {
  const { data, error } = await db.from('moderation_queue').select('content_type').in('status', ['pending', 'escalated']).limit(SCAN_LIMIT + 1);
  if (error || !Array.isArray(data)) throw new Error('moderation_unavailable');
  const rows = data.slice(0, SCAN_LIMIT) as { content_type?: unknown }[];
  const byType: Record<string, number> = {};
  for (const row of rows) {
    const label = typeof row.content_type === 'string' && TYPE_LABELS[row.content_type] ? TYPE_LABELS[row.content_type] : 'その他';
    byType[label] = (byType[label] ?? 0) + 1;
  }
  return { total: rows.length, byType, truncated: data.length > SCAN_LIMIT };
}

/** 毎朝1回、審査待ちがあれば運営へ Slack とメールで知らせる。無ければ 'none'、同じ日の2回目は 'already'。 */
export async function reportModerationBacklog(db: SupabaseClient, now: Date): Promise<number | 'none' | 'already'> {
  const { total, byType, truncated } = await countModerationBacklog(db);
  if (total === 0) return 'none';
  const day = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  if (!(await claimOperatorNotice(db, `moderation-backlog:${day}`, 26 * 3600_000))) return 'already';
  await notifyOperator({
    title: `審査待ちの投稿が${total}${truncated ? '件以上' : '件'}あります（通報・自動検知・表現の確認）`,
    lines: Object.entries(byType).map(([label, count]) => ({ label, value: `${count}件` })),
    adminPath: '/admin/moderation',
  });
  return total;
}
