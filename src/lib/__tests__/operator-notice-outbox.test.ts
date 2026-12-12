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
  test('DB の関数に日時と種類を渡し、積んだ数を返す', async () => {
    const { db, calls } = fakeDb([{ data: { submitted: 1, listingReport: 1, moderationReport: 0 } }]);
    expect(await enqueueOperatorReports(db, NOW, 'listing')).toEqual({ submitted: 1, listingReport: 1, moderationReport: 0 });
    expect(calls).toContainEqual(['rpc', 'enqueue_operator_reports', { p_now: NOW.toISOString(), p_kind: 'listing' }]);
    expect(calls).toContainEqual(['abortSignal', true]);
  });

  test.each([
    ['読めない', { error: { message: 'x' } }],
    ['応答が来ない', { reject: true }],
    ['形が違う', { data: { submitted: -1, listingReport: 0, moderationReport: 0 } }],
    ['空', { data: null }],
  ])('%s ときは例外（0件と取り違えない）', async (_l, result) => {
    await expect(enqueueOperatorReports(fakeDb([result as Result]).db, NOW, 'submitted')).rejects.toThrow();
  });
});

const row = (key: string) => ({ key, payload: NOTICE });
const done = (sent: Date) => ['update', { sent_at: sent.toISOString() }];

describe('deliverOperatorNotices', () => {
  test('1行ずつ取り出して送り、届いたら送信済みにする。空になったら止める', async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { db, calls } = fakeDb([{ data: [row('a')] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(calls).toContainEqual(['rpc', 'claim_operator_notices', { p_now: NOW.toISOString(), p_limit: 1, p_keys: null }]);
    expect(calls).toContainEqual(done(NOW));
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE, { idempotencyKey: 'operator-notice/a' });
    jest.useRealTimers();
  });

  test('鍵を渡せばその出来事だけを取り出す', async () => {
    const { db, calls } = fakeDb([{ data: [] }]);
    expect(await deliverOperatorNotices(db, NOW, ['payjp:e'])).toEqual({ sent: 0, failed: 0 });
    expect(calls).toContainEqual(['rpc', 'claim_operator_notices', { p_now: NOW.toISOString(), p_limit: 1, p_keys: ['payjp:e'] }]);
  });

  test.each([
    ['取り出せない', { error: { message: 'x' } }],
    ['応答が来ない', { reject: true }],
    ['応答が配列でない', { data: null }],
  ])('最初の取り出しが %s ときは例外', async (_l, result) => {
    await expect(deliverOperatorNotices(fakeDb([result as Result]).db, NOW)).rejects.toThrow();
  });

  test('2回目以降の取り出しに失敗したら失敗に数えて止める', async () => {
    const { db } = fakeDb([{ data: [row('a')] }, {}, { error: { message: 'x' } }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 1 });
  });

  test('形の違う行・両方届かない行・送信済みにできない行・2行返った応答は失敗に数え、次の行を送る', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: true, email: false })
      .mockResolvedValueOnce({ slack: false, email: false })
      .mockResolvedValueOnce({ slack: false, email: true })
      .mockResolvedValueOnce({ slack: true, email: false });
    const { db } = fakeDb([
      { data: [{ key: 'bad', payload: { title: '' } }] },
      { data: [{ nokey: 1 }] },
      { data: [row('x'), row('y')] },
      { data: [row('a')] }, { error: { message: 'x' } },
      { data: [row('b')] },
      { data: [row('c')] }, { reject: true },
      { data: [row('d')] }, {},
      { data: [] },
    ]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 7 });
  });
});

describe('deliverOperatorNotices（返り値を信じきらない・時間の上限）', () => {
  test('頼んだ鍵以外・同じ鍵の2回目は送らずに失敗に数える（ON-14）', async () => {
    const { db } = fakeDb([{ data: [row('other')] }, { data: [row('payjp:e')] }, {}, { data: [row('payjp:e')] }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW, ['payjp:e'])).toEqual({ sent: 1, failed: 2 });
    expect(notifyOperator).toHaveBeenCalledTimes(1);
  });

  test('送信が応答しなければ打ち切って失敗に数える', async () => {
    jest.useFakeTimers();
    (notifyOperator as jest.Mock).mockImplementationOnce(() => new Promise(() => {}));
    const { db } = fakeDb([{ data: [row('a')] }, { data: [] }]);
    const p = deliverOperatorNotices(db, NOW);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await p).toEqual({ sent: 0, failed: 1 });
    jest.useRealTimers();
  });

  test('巡回の上限を過ぎたら次の行を取り出さない（試せなかった行に送信中の印を付けない・ON-12）', async () => {
    jest.useFakeTimers();
    (notifyOperator as jest.Mock).mockImplementation(() => new Promise(() => {}));
    const { db, calls } = fakeDb([{ data: [row('a')] }, { data: [row('b')] }, { data: [row('c')] }]);
    const p = deliverOperatorNotices(db, NOW, undefined, 20_000);
    for (let i = 0; i < 3; i++) await jest.advanceTimersByTimeAsync(15_000);
    expect(await p).toEqual({ sent: 0, failed: 2 });
    expect(calls.filter((c) => c[0] === 'rpc')).toHaveLength(2);
    (notifyOperator as jest.Mock).mockImplementation(async () => ({ slack: true, email: false }));
    jest.useRealTimers();
  });
});
