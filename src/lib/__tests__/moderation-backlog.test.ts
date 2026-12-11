/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { countModerationBacklog, reportModerationBacklog } from '@/lib/moderation-backlog';
import { claimOperatorNotice, notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: true })), claimOperatorNotice: jest.fn(async () => true) }));

const NOW = new Date('2026-12-12T00:07:00Z');
function fakeDb(result: { data: unknown; error: unknown }) {
  const calls: unknown[][] = [];
  const b = { select: (...a: unknown[]) => { calls.push(['select', ...a]); return b; }, in: (...a: unknown[]) => { calls.push(['in', ...a]); return b; }, limit: async () => result };
  return { calls, db: { from: (t: string) => { calls.push(['from', t]); return b; } } as never };
}

beforeEach(() => jest.clearAllMocks());

test('審査待ち（pending・escalated）を種類ごとに数える', async () => {
  const { db, calls } = fakeDb({ data: [{ content_type: 'review' }, { content_type: 'review' }, { content_type: 'photo' }, { content_type: 'zzz' }, {}], error: null });
  expect(await countModerationBacklog(db)).toEqual({ total: 5, byType: { 口コミ: 2, 写真: 1, その他: 2 }, truncated: false });
  expect(calls).toContainEqual(['in', 'status', ['pending', 'escalated']]);
});

test('上限を超えたら truncated。読めなければ例外', async () => {
  expect(await countModerationBacklog(fakeDb({ data: Array.from({ length: 501 }, () => ({ content_type: 'qa_answer' })), error: null }).db)).toMatchObject({ total: 500, truncated: true });
  await expect(countModerationBacklog(fakeDb({ data: null, error: { message: 'x' } }).db)).rejects.toThrow();
  await expect(countModerationBacklog(fakeDb({ data: null, error: null }).db)).rejects.toThrow();
});

test('0件なら知らせず、あれば1日1回だけ知らせる', async () => {
  expect(await reportModerationBacklog(fakeDb({ data: [], error: null }).db, NOW)).toBe('none');
  expect(notifyOperator).not.toHaveBeenCalled();
  const { db } = fakeDb({ data: [{ content_type: 'blog_comment' }], error: null });
  expect(await reportModerationBacklog(db, NOW)).toBe(1);
  expect(claimOperatorNotice).toHaveBeenCalledWith(db, 'moderation-backlog:2026-12-12', 26 * 3600_000);
  expect(notifyOperator).toHaveBeenCalledWith({ title: '審査待ちの投稿が1件あります（通報・自動検知・表現の確認）', lines: [{ label: 'ブログのコメント', value: '1件' }], adminPath: '/admin/moderation' });
  (claimOperatorNotice as jest.Mock).mockResolvedValueOnce(false);
  expect(await reportModerationBacklog(db, NOW)).toBe('already');
  const many = fakeDb({ data: Array.from({ length: 501 }, () => ({ content_type: 'review' })), error: null });
  await reportModerationBacklog(many.db, NOW);
  expect((notifyOperator as jest.Mock).mock.calls[1][0].title).toContain('500件以上');
});
