/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { countModerationBacklog, enqueueModerationBacklog } from '@/lib/moderation-backlog';
import { enqueueOperatorNotice } from '@/lib/operator-notice-outbox';

jest.mock('@/lib/operator-notice-outbox', () => ({ enqueueOperatorNotice: jest.fn(async () => undefined) }));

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

test('審査待ちがあれば、その日の鍵で送信待ちに1件積む', async () => {
  const { db } = fakeDb({ all: 2, review: 1, photo: 0, qa_answer: 1, blog_comment: 0 });
  expect(await enqueueModerationBacklog(db, NOW)).toBe(2);
  expect(enqueueOperatorNotice).toHaveBeenCalledWith(db, 'daily:moderation:2026-12-12', {
    title: expect.stringContaining('2件'),
    lines: [{ label: '口コミ', value: '1件' }, { label: 'Q&A の回答', value: '1件' }],
    adminPath: '/admin/moderation',
  });
});

test('0件なら積まない。積めなければ例外', async () => {
  expect(await enqueueModerationBacklog(fakeDb({ all: 0, review: 0, photo: 0, qa_answer: 0, blog_comment: 0 }).db, NOW)).toBe(0);
  expect(enqueueOperatorNotice).not.toHaveBeenCalled();
  (enqueueOperatorNotice as jest.Mock).mockRejectedValueOnce(new Error('operator_notice_enqueue_failed'));
  await expect(enqueueModerationBacklog(fakeDb({ all: 1, review: 1, photo: 0, qa_answer: 0, blog_comment: 0 }).db, NOW)).rejects.toThrow();
});
