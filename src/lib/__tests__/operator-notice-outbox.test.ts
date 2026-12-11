/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { deliverOperatorNotices, enqueueOperatorNotice } from '@/lib/operator-notice-outbox';
import { notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: false })) }));

const NOW = new Date('2026-12-12T00:07:00Z');
const NOTICE = { title: '見出し', lines: [{ label: '店舗', value: 'A' }], adminPath: '/admin/registrations' as const };

type Step = { data?: unknown; error?: unknown };
/** 呼ばれた順に結果を返す模擬（select・claim・done の順） */
function fakeDb(results: Step[]) {
  const calls: unknown[][] = [];
  let n = 0;
  const chain = () => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'is', 'gte', 'or', 'order', 'limit', 'in', 'eq', 'update', 'upsert']) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); return b; };
    b.then = (res: (v: unknown) => unknown) => { const r = results[n++] ?? {}; return Promise.resolve({ data: r.data ?? null, error: r.error ?? null }).then(res); };
    return b;
  };
  return { calls, db: { from: (table: string) => { calls.push(['from', table]); return chain(); } } as never };
}

beforeEach(() => jest.clearAllMocks());

describe('enqueueOperatorNotice', () => {
  test('出来事の鍵で1行だけ積む（既にあれば何もしない）', async () => {
    const { db, calls } = fakeDb([{}]);
    await enqueueOperatorNotice(db, 'payjp:evnt_1', NOTICE);
    expect(calls).toContainEqual(['upsert', { key: 'payjp:evnt_1', payload: NOTICE }, { onConflict: 'key', ignoreDuplicates: true }]);
  });

  test('積めない・中身の形が違うときは例外', async () => {
    await expect(enqueueOperatorNotice(fakeDb([{ error: { message: 'x' } }]).db, 'k', NOTICE)).rejects.toThrow('operator_notice_enqueue_failed');
    await expect(enqueueOperatorNotice(fakeDb([{}]).db, 'k', { ...NOTICE, title: '' })).rejects.toThrow();
  });
});

describe('deliverOperatorNotices', () => {
  test('送信中の印を条件付きで付けてから送り、どちらかに届いたら送信済みにする', async () => {
    const { db, calls } = fakeDb([{ data: [{ key: 'a', payload: NOTICE }] }, { data: [{ key: 'a' }] }, {}]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE);
    expect(calls).toContainEqual(['is', 'sent_at', null]);
    expect(calls).toContainEqual(['gte', 'created_at', '2026-12-05T00:07:00.000Z']);
    expect(calls).toContainEqual(['or', 'claimed_at.is.null,claimed_at.lt.2026-12-11T23:57:00.000Z']);
    expect(calls).toContainEqual(['update', { claimed_at: NOW.toISOString() }]);
    // 送ろうとしていないもの → 送ろうとしたのが古いもの、の順（届かないものが後ろを塞がない・ON-12）
    expect(calls).toContainEqual(['order', 'claimed_at', { ascending: true, nullsFirst: true }]);
    expect(calls.filter((c) => c[0] === 'update').pop()![1]).toEqual({ sent_at: expect.any(String) });
  });

  test('鍵を渡せばその出来事だけを送る', async () => {
    const { db, calls } = fakeDb([{ data: [] }]);
    expect(await deliverOperatorNotices(db, NOW, ['payjp:evnt_1'])).toEqual({ sent: 0, failed: 0 });
    expect(calls).toContainEqual(['in', 'key', ['payjp:evnt_1']]);
  });

  test('ほかの回が印を付けていたら送らない（同時に動いても2回送らない）', async () => {
    const { db } = fakeDb([{ data: [{ key: 'a', payload: NOTICE }, { key: 'b', payload: NOTICE }] }, { data: [] }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 0, failed: 0 });
    expect(notifyOperator).not.toHaveBeenCalled();
  });

  test('両方届かない・中身の形が違うものは failed に数え、送信済みにしない（印の期限後に送り直す）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
    const { db, calls } = fakeDb([{ data: [{ key: 'a', payload: NOTICE }, { key: 'b', payload: { title: 1 } }] }, { data: [{ key: 'a' }] }, { data: [{ key: 'b' }] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 0, failed: 2 });
    expect(calls.some((c) => c[0] === 'update' && 'sent_at' in (c[1] as object))).toBe(false);
  });

  test.each([
    ['読めない', [{ error: { message: 'x' } }], 'operator_notice_read_failed'],
    ['行の形が違う', [{ data: [{ payload: {} }] }], undefined],
    ['印を付けられない', [{ data: [{ key: 'a', payload: NOTICE }] }, { error: { message: 'x' } }], 'operator_notice_claim_failed'],
    ['印の応答が空（null）', [{ data: [{ key: 'a', payload: NOTICE }] }, { data: null }], 'operator_notice_claim_failed'],
    ['印を付けた行が別の鍵（ON-14）', [{ data: [{ key: 'a', payload: NOTICE }] }, { data: [{ key: 'b' }] }], 'operator_notice_claim_mismatch'],
    ['印を付けた行が2行', [{ data: [{ key: 'a', payload: NOTICE }] }, { data: [{ key: 'a' }, { key: 'a' }] }], 'operator_notice_claim_mismatch'],
    ['送信済みにできない', [{ data: [{ key: 'a', payload: NOTICE }] }, { data: [{ key: 'a' }] }, { error: { message: 'x' } }], 'operator_notice_mark_failed'],
  ])('%s ときは例外', async (_l, steps, message) => {
    await expect(deliverOperatorNotices(fakeDb(steps as Step[]).db, NOW)).rejects.toThrow(message);
  });
});
