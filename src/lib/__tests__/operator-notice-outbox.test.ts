/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { deliverOperatorNotices, enqueueOperatorNotice, enqueueOperatorReports } from '@/lib/operator-notice-outbox';
import { notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: false })) }));

const NOW = new Date('2026-12-12T00:07:00Z');
const NOTICE = { title: '見出し', lines: [{ label: '店舗', value: 'A' }], adminPath: '/admin/registrations' as const };

type Result = { data?: unknown; error?: unknown; reject?: boolean };
/** rpc・from(...).update/upsert の呼び出しを記録し、呼ばれた順に結果を返す模擬 */
function fakeDb(results: Result[]) {
  const calls: unknown[][] = [];
  let n = 0;
  const builder = () => {
    const b: Record<string, unknown> = {};
    for (const m of ['eq', 'update', 'upsert']) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); return b; };
    b.abortSignal = (signal: unknown) => { calls.push(['abortSignal', signal instanceof AbortSignal]); return b; };
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      const r = results[n++] ?? {};
      return (r.reject ? Promise.reject(new Error('aborted')) : Promise.resolve({ data: r.data ?? null, error: r.error ?? null })).then(res, rej);
    };
    return b;
  };
  return {
    calls,
    db: {
      from: (table: string) => { calls.push(['from', table]); return builder(); },
      rpc: (name: string, args: unknown) => { calls.push(['rpc', name, args]); return builder(); },
    } as never,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('enqueueOperatorNotice', () => {
  test('出来事の鍵で1行だけ積む（既にあれば何もしない）。応答待ちは打ち切る', async () => {
    const { db, calls } = fakeDb([{}]);
    await enqueueOperatorNotice(db, 'payjp:evnt_1', NOTICE);
    expect(calls).toContainEqual(['upsert', { key: 'payjp:evnt_1', payload: NOTICE }, { onConflict: 'key', ignoreDuplicates: true }]);
    expect(calls).toContainEqual(['abortSignal', true]);
  });

  test('積めない・応答が来ない・中身の形が違うときは例外', async () => {
    await expect(enqueueOperatorNotice(fakeDb([{ error: { message: 'x' } }]).db, 'k', NOTICE)).rejects.toThrow('operator_notice_enqueue_failed');
    await expect(enqueueOperatorNotice(fakeDb([{ reject: true }]).db, 'k', NOTICE)).rejects.toThrow();
    await expect(enqueueOperatorNotice(fakeDb([{}]).db, 'k', { ...NOTICE, title: '' })).rejects.toThrow();
  });
});

describe('enqueueOperatorReports', () => {
  test('DB の関数に日時と朝の回かを渡し、積んだ数を返す', async () => {
    const { db, calls } = fakeDb([{ data: { submitted: 1, listingReport: 1, moderationReport: 0 } }]);
    expect(await enqueueOperatorReports(db, NOW, true)).toEqual({ submitted: 1, listingReport: 1, moderationReport: 0 });
    expect(calls).toContainEqual(['rpc', 'enqueue_operator_reports', { p_now: NOW.toISOString(), p_daily: true }]);
    expect(calls).toContainEqual(['abortSignal', true]);
  });

  test.each([
    ['読めない', { error: { message: 'x' } }],
    ['応答が来ない', { reject: true }],
    ['形が違う', { data: { submitted: -1, listingReport: 0, moderationReport: 0 } }],
    ['空', { data: null }],
  ])('%s ときは例外（0件と取り違えない）', async (_l, result) => {
    await expect(enqueueOperatorReports(fakeDb([result as Result]).db, NOW, false)).rejects.toThrow();
  });
});

describe('deliverOperatorNotices', () => {
  test('DB が送信中にして返した行を送り、どちらかに届いたら送信済みにする', async () => {
    const { db, calls } = fakeDb([{ data: [{ key: 'a', payload: NOTICE }] }, {}]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(calls).toContainEqual(['rpc', 'claim_operator_notices', { p_now: NOW.toISOString(), p_limit: 50, p_keys: null }]);
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE);
    expect(calls).toContainEqual(['eq', 'key', 'a']);
  });

  test('鍵を渡せばその出来事だけを取り出す', async () => {
    const { db, calls } = fakeDb([{ data: [] }]);
    expect(await deliverOperatorNotices(db, NOW, ['payjp:e'])).toEqual({ sent: 0, failed: 0 });
    expect(calls).toContainEqual(['rpc', 'claim_operator_notices', { p_now: NOW.toISOString(), p_limit: 50, p_keys: ['payjp:e'] }]);
  });

  test.each([
    ['取り出せない', { error: { message: 'x' } }],
    ['応答が来ない', { reject: true }],
    ['応答が配列でない', { data: null }],
  ])('%s ときは例外', async (_l, result) => {
    await expect(deliverOperatorNotices(fakeDb([result as Result]).db, NOW)).rejects.toThrow();
  });

  test('形の違う行・両方届かない行・送信済みにできない行は失敗に数え、次の行を送る（1行が後ろを塞がない）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
    const rows = [
      { key: null, payload: NOTICE },
      { key: 'b', payload: { title: '' } },
      { key: 'c', payload: NOTICE }, // 両方届かない
      { key: 'd', payload: NOTICE }, // 送信済みにできない（応答が来ない）
      { key: 'e', payload: NOTICE },
    ];
    const { db } = fakeDb([{ data: rows }, { reject: true }, {}]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 4 });
    expect(notifyOperator).toHaveBeenCalledTimes(3);
  });

  test('送信済みの書き込みがエラーなら失敗に数える', async () => {
    const { db } = fakeDb([{ data: [{ key: 'a', payload: NOTICE }] }, { error: { message: 'x' } }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 0, failed: 1 });
  });
});
