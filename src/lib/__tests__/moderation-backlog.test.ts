/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { countModerationBacklog, reportModerationBacklog } from '@/lib/moderation-backlog';
import { claimDailyOperatorReport, notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: true })), claimDailyOperatorReport: jest.fn(async () => true) }));

const NOW = new Date('2026-12-12T00:07:00Z');
/** 種類ごとの件数（null は全体）を返す模擬。値に Error を入れると読み取り失敗にする */
function fakeDb(counts: Record<string, unknown>) {
  const calls: unknown[][] = [];
  return {
    calls,
    db: {
      from: (table: string) => {
        let type = 'all';
        const b = {
          select: (...a: unknown[]) => { calls.push([table, 'select', ...a]); return b; },
          in: (...a: unknown[]) => { calls.push([table, 'in', ...a]); return b; },
          eq: (_c: string, v: string) => { type = v; return b; },
          then: (resolve: (v: unknown) => void) => {
            const value = counts[type];
            resolve(value instanceof Error ? { count: null, error: { message: 'x' } } : { count: value, error: null });
          },
        };
        return b;
      },
    } as never,
  };
}

beforeEach(() => jest.clearAllMocks());

test('種類ごとに件数だけを数え、上限で内訳が欠けない（Codex 指摘 ON-06）', async () => {
  const { db, calls } = fakeDb({ all: 1201, review: 1200, photo: 1, qa_answer: 0, blog_comment: 0 });
  expect(await countModerationBacklog(db)).toEqual({ total: 1201, byType: [{ label: '口コミ', count: 1200 }, { label: '写真', count: 1 }] });
  expect(calls).toContainEqual(['moderation_queue', 'select', 'id', { count: 'exact', head: true }]);
  expect(calls).toContainEqual(['moderation_queue', 'in', 'status', ['pending', 'escalated']]);
});

test.each([
  ['全体が読めない', { all: new Error(), review: 0, photo: 0, qa_answer: 0, blog_comment: 0 }],
  ['種類が読めない', { all: 0, review: new Error(), photo: 0, qa_answer: 0, blog_comment: 0 }],
  ['件数が数値でない', { all: null, review: 0, photo: 0, qa_answer: 0, blog_comment: 0 }],
  ['件数が負', { all: -1, review: 0, photo: 0, qa_answer: 0, blog_comment: 0 }],
  ['件数が整数でない', { all: 1.5, review: 0, photo: 0, qa_answer: 0, blog_comment: 0 }],
  ['種類の外の値がある（合計が合わない・ON-07）', { all: 2, review: 1, photo: 0, qa_answer: 0, blog_comment: 0 }],
])('%s ときは例外にする', async (_l, counts) => {
  await expect(countModerationBacklog(fakeDb(counts).db)).rejects.toThrow();
});

test('0件なら知らせず、あれば1日1回だけ知らせる', async () => {
  expect(await reportModerationBacklog(fakeDb({ all: 0, review: 0, photo: 0, qa_answer: 0, blog_comment: 0 }).db, NOW)).toBe('none');
  expect(notifyOperator).not.toHaveBeenCalled();
  const { db } = fakeDb({ all: 1, review: 0, photo: 0, qa_answer: 0, blog_comment: 1 });
  expect(await reportModerationBacklog(db, NOW)).toBe(1);
  expect(claimDailyOperatorReport).toHaveBeenCalledWith(db, 'moderation', NOW);
  expect(notifyOperator).toHaveBeenCalledWith({ title: '審査待ちの投稿が1件あります（通報・自動検知・表現の確認）', lines: [{ label: 'ブログのコメント', value: '1件' }], adminPath: '/admin/moderation' });
  (claimDailyOperatorReport as jest.Mock).mockResolvedValueOnce(false);
  expect(await reportModerationBacklog(db, NOW)).toBe('already');
});
