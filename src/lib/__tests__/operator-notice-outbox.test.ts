/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { deliverOperatorNotices, enqueueOperatorNotice, enqueueOperatorReports } from '@/lib/operator-notice-outbox';
import { notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: false })) }));

const NOW = new Date('2026-12-12T00:07:00Z');
const NOTICE = { title: '見出し', lines: [{ label: '店舗', value: 'A' }], adminPath: '/admin/registrations' as const };

type Result = { raw?: unknown; data?: unknown; error?: unknown; reject?: boolean };
/** rpc・from(...).update/upsert の呼び出しを記録し、呼ばれた順に結果を返す模擬 */
function fakeDb(results: Result[]) {
  const calls: unknown[][] = [];
  let n = 0;
  const builder = () => {
    const b: Record<string, unknown> = {};
    for (const m of ['eq', 'update', 'upsert']) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); return b; };
    b.select = (column: string) => { calls.push(['select', column]); return b; };
    b.abortSignal = (signal: unknown) => { calls.push(['abortSignal', signal instanceof AbortSignal]); return b; };
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      const r = results[n++] ?? {};
      if ('raw' in r) return Promise.resolve(r.raw).then(res, rej);
      const key = calls.at(-2)?.[0] === 'select' ? calls.at(-4)?.[2] : undefined;
      return (r.reject ? Promise.reject(new Error('aborted')) : Promise.resolve({ data: r.data ?? (key ? [{ key }] : null), error: r.error ?? null })).then(res, rej);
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

describe('enqueueOperatorReports（取り違え）', () => {
  test('頼んだ種類以外の件数が入っていたら失敗にする（ON-23）', async () => {
    const { db } = fakeDb([{ data: { submitted: 1, listingReport: 0, moderationReport: 0 } }]);
    await expect(enqueueOperatorReports(db, NOW, 'moderation')).rejects.toThrow('operator_reports_mismatch');
    const ok = fakeDb([{ data: { submitted: 0, listingReport: 0, moderationReport: 1 } }]);
    expect(await enqueueOperatorReports(ok.db, NOW, 'moderation')).toEqual({ submitted: 0, listingReport: 0, moderationReport: 1 });
    // 朝の報告は1回に1件まで。2件は取り違え
    await expect(enqueueOperatorReports(fakeDb([{ data: { submitted: 0, listingReport: 2, moderationReport: 0 } }]).db, NOW, 'listing')).rejects.toThrow('operator_reports_mismatch');
    expect(await enqueueOperatorReports(fakeDb([{ data: { submitted: 3, listingReport: 0, moderationReport: 0 } }]).db, NOW, 'submitted')).toEqual({ submitted: 3, listingReport: 0, moderationReport: 0 });
  });
});

describe('enqueueOperatorNotice（応答しない依存層）', () => {
  test('打ち切りの合図に応じなくても上限時間で例外にする（ON-03）', async () => {
    jest.useFakeTimers();
    const db = { from: () => { const b: Record<string, unknown> = {}; b.upsert = () => b; b.abortSignal = () => b; b.then = () => undefined; return b; } } as never;
    const p = enqueueOperatorNotice(db, 'k', NOTICE);
    const check = expect(p).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(10_000);
    await check;
    jest.useRealTimers();
  });
});

describe('enqueueOperatorReports', () => {
  test('DB の関数に日時と種類を渡し、積んだ数を返す', async () => {
    const { db, calls } = fakeDb([{ data: { submitted: 0, listingReport: 1, moderationReport: 0 } }]);
    expect(await enqueueOperatorReports(db, NOW, 'listing')).toEqual({ submitted: 0, listingReport: 1, moderationReport: 0 });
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

const FUTURE = '2099-01-01T00:00:00.000Z';
const row = (key: string, slack_sent = false, email_due = true, email_sent = false) => ({ key, payload: NOTICE, slack_sent, email_sent, email_until: email_due ? FUTURE : (email_sent ? null : '2000-01-01T00:00:00.000Z') });


describe('deliverOperatorNotices', () => {
  test('1行ずつ取り出して送り、届いたら送信済みにする。空になったら止める', async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { db, calls } = fakeDb([{ data: [row('a')] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(calls).toContainEqual(['rpc', 'claim_operator_notices', { p_now: NOW.toISOString(), p_limit: 1, p_keys: null }]);
    expect(calls).toContainEqual(['update', { slack_sent_at: NOW.toISOString() }]);
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE, expect.objectContaining({ idempotencyKey: 'operator-notice/a', slack: true, email: true }));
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
  ])('最初の取り出しが %s ときも例外にせず失敗1件・送り残しで返す（ON-29）', async (_l, result) => {
    expect(await deliverOperatorNotices(fakeDb([result as Result]).db, NOW)).toEqual({ sent: 0, failed: 1, deferred: true });
  });

  test('最初の取り出しが応答しなくても例外にせず失敗1件・送り残しで返す（ON-29）', async () => {
    jest.useFakeTimers();
    const db = { rpc: () => ({ abortSignal: () => new Promise(() => {}) }) } as never;
    const p = deliverOperatorNotices(db, NOW, undefined, 40_000);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await p).toEqual({ sent: 0, failed: 1, deferred: true });
    jest.useRealTimers();
  });

  test('2回目以降の取り出しに失敗したら失敗に数えて止める（送り残しとして返す）', async () => {
    const { db } = fakeDb([{ data: [row('a')] }, {}, { error: { message: 'x' } }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 1, deferred: true });
  });

  test('2回目の取り出し開始時に例外が出ても、送信済み件数を保ち再送しない（ON-29）', async () => {
    const { db } = fakeDb([{ data: [row('a')] }, {}]);
    const rpc = jest.fn().mockImplementationOnce((db as { rpc: jest.Mock }).rpc)
      .mockImplementationOnce(() => { throw new Error('rpc unavailable'); });
    Object.assign(db, { rpc });
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 1, deferred: true });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(notifyOperator).toHaveBeenCalledTimes(1);
  });

  test('2回目以降の取り出しが応答しなくても、それまでの結果を返す（ON-29）', async () => {
    jest.useFakeTimers();
    const { db } = fakeDb([{ data: [row('a')] }, {}]);
    const orig = (db as unknown as { rpc: (...a: unknown[]) => unknown }).rpc;
    let n = 0;
    (db as unknown as { rpc: (...a: unknown[]) => unknown }).rpc = (...a: unknown[]) => {
      n += 1;
      if (n === 1) return orig(...a);
      return { abortSignal: () => new Promise(() => {}) };
    };
    const p = deliverOperatorNotices(db, NOW, undefined, 40_000);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await p).toEqual({ sent: 1, failed: 1, deferred: true });
    jest.useRealTimers();
  });

  test('形の違う行・両方届かない行・送信済みにできない行・2行返った応答は失敗に数え、次の行を送る', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: true, email: false })
      .mockResolvedValueOnce({ slack: false, email: false })
      .mockResolvedValueOnce({ slack: false, email: true })
      .mockResolvedValueOnce({ slack: true, email: false });
    const { db } = fakeDb([
      { data: [{ key: 'bad', payload: { title: '' }, slack_sent: false, email_sent: false, email_until: FUTURE }] },
      { data: [{ nokey: 1 }] },
      { data: [row('x'), row('y')] },
      { data: [row('a')] }, { error: { message: 'x' } },
      { data: [row('b')] },
      { data: [row('c')] }, { reject: true },
      { data: [row('d')] }, {},
      { data: [] },
    ]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ recordFailures: 2, sent: 1, failed: 7 });
  });
});

describe('deliverOperatorNotices（返り値を信じきらない・時間の上限）', () => {
  test('頼んだ鍵以外・同じ鍵の2回目は送らずに失敗に数える（ON-14）', async () => {
    const { db } = fakeDb([{ data: [row('other')] }, { data: [row('payjp:e')] }, {}, { data: [row('payjp:e')] }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW, ['payjp:e'])).toEqual({ sent: 1, failed: 2 });
    expect(notifyOperator).toHaveBeenCalledTimes(1);
  });

  test('巡回の上限を過ぎたら次の行を取り出さない（試せなかった行に送信中の印を付けない・ON-12）', async () => {
    jest.useFakeTimers();
    (notifyOperator as jest.Mock).mockResolvedValue({ slack: false, email: false });
    const { db, calls } = fakeDb([{ data: [row('a')] }, { data: [row('b')] }, { data: [row('c')] }]);
    const p = deliverOperatorNotices(db, NOW, undefined, 0);
    expect(await p).toEqual({ sent: 0, failed: 0, deferred: true });
    expect(calls.filter((c) => c[0] === 'rpc')).toHaveLength(0);
    (notifyOperator as jest.Mock).mockImplementation(async () => ({ slack: true, email: false }));
    jest.useRealTimers();
  });

  test('送信は印を付ける時間を残した上限で経路ごとに打ち切る（ON-18・ON-01）', async () => {
    const { db } = fakeDb([{ data: [row('a')] }, {}, { data: [] }]);
    await deliverOperatorNotices(db, NOW, undefined, 20_000);
    const opts = (notifyOperator as jest.Mock).mock.calls[0][1];
    expect(opts.timeoutMs).toBeGreaterThan(0);
    expect(opts.timeoutMs).toBeLessThanOrEqual(16_000);
    expect(opts.slackTimeoutMs).toBeGreaterThanOrEqual(10_500);
    // 取り出した後に Slack・メール・印の時間（14.5秒）＋取り出し1秒＋余裕が無ければ取り出さず、送り残しとして返す（ON-12）
    const few = fakeDb([{ data: [row('b')] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(few.db, NOW, undefined, 15_000)).toEqual({ sent: 0, failed: 0, deferred: true });
    expect(few.calls.filter((c) => c[0] === 'rpc')).toHaveLength(0);
    expect(notifyOperator).toHaveBeenCalledTimes(1);
    // Slack が届き済みでメールの期限が過ぎた行は、送らずに閉じて次の行へ進む（ON-27）
    (notifyOperator as jest.Mock).mockClear();
    const closing = fakeDb([{ data: [row('f', true, false)] }, {}, { data: [row('g')] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(closing.db, NOW, undefined, 60_000)).toEqual({ sent: 2, failed: 0 });
    expect(notifyOperator).toHaveBeenCalledTimes(1);
  });

  test('前に届いた行は、今回の印の書き込みに失敗しても失敗に数えない（ON-24）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: true });
    const { db } = fakeDb([{ data: [row('a', true, true)] }, { error: { message: 'x' } }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ recordFailures: 1, sent: 1, failed: 0 });
  });

  test('届いた経路は送り直さず、届いた経路の印だけを付ける。両方そろえば送信済み（ON-01）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: true });
    const { db, calls } = fakeDb([{ data: [row('a', true, true)] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE, expect.objectContaining({ slack: false, email: true }));
    const update = calls.find((c) => c[0] === 'update')![1] as Record<string, string>;
    expect(Object.keys(update).sort()).toEqual(['email_sent_at', 'sent_at']);
  });

  test('メールの期限が過ぎた行はメールを送らず、Slack が届けば送信済み（ON-01）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: true, email: false });
    const { db, calls } = fakeDb([{ data: [row('a', false, false)] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE, expect.objectContaining({ slack: true, email: false }));
    const update = calls.find((c) => c[0] === 'update')![1] as Record<string, string>;
    expect(Object.keys(update).sort()).toEqual(['sent_at', 'slack_sent_at']);
  });

  test('前にメールだけ届いていれば、Slack が今回も届かなくても失敗にしない（ON-24）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
    const { db } = fakeDb([{ data: [row('a', false, false, true)] }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE, expect.objectContaining({ slack: true, email: false }));
  });

  test('実在しない日付・ほかの形の期限ではメールを送らない（ON-01）', async () => {
    for (const until of ['2099-02-30T00:00:00+00:00', '2099-01-01 00:00:00', 'x']) {
      (notifyOperator as jest.Mock).mockClear();
      (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: true, email: false });
      const { db } = fakeDb([{ data: [{ key: 'a', payload: NOTICE, slack_sent: false, email_sent: false, email_until: until }] }, {}, { data: [] }]);
      await deliverOperatorNotices(db, NOW);
      expect(notifyOperator).toHaveBeenCalledWith(NOTICE, expect.objectContaining({ email: false }));
    }
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: true, email: true });
    await deliverOperatorNotices(fakeDb([{ data: [{ key: 'b', payload: NOTICE, slack_sent: false, email_sent: false, email_until: '2099-01-01T00:00:00.123+00:00' }] }, {}, { data: [] }]).db, NOW);
    expect(notifyOperator).toHaveBeenLastCalledWith(NOTICE, expect.objectContaining({ email: true }));
  });

  test('メールの期限が送信を待ち終える前に来るなら、メールは送らない（ON-01）', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: true, email: false });
    const soon = new Date(Date.now() + 100).toISOString();
    const { db } = fakeDb([{ data: [{ key: 'a', payload: NOTICE, slack_sent: false, email_sent: false, email_until: soon }] }, {}, { data: [] }]);
    await deliverOperatorNotices(db, NOW);
    expect(notifyOperator).toHaveBeenCalledWith(NOTICE, expect.objectContaining({ email: false }));
  });

  test('前に片方へ届いていれば、今回どちらも届かなくても失敗にせず、印も付けない', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
    const { db, calls } = fakeDb([{ data: [row('a', true, true)] }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(calls.some((c) => c[0] === 'update')).toBe(false);
  });

  test('送信が例外でも失敗に数えて次へ進む', async () => {
    (notifyOperator as jest.Mock).mockRejectedValueOnce(new Error('x'));
    const { db } = fakeDb([{ data: [row('a')] }, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ sent: 0, failed: 1 });
  });

  test('印の書き込みが応答しなければ打ち切って失敗に数える', async () => {
    jest.useFakeTimers();
    const { db } = fakeDb([{ data: [row("a")] }, { data: [] }]);
    const builderNever = db as unknown as { from: (t: string) => unknown };
    const origFrom = builderNever.from;
    builderNever.from = () => { const b: Record<string, unknown> = {}; b.select = () => b; b.update = () => b; b.eq = () => b; b.abortSignal = () => b; b.then = () => undefined; return b; };
    const p = deliverOperatorNotices(db, NOW, undefined, 20_000);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await p).toEqual({ recordFailures: 1, sent: 0, failed: 1, deferred: true });
    builderNever.from = origFrom;
    jest.useRealTimers();
  });
});

describe('通知DBの応答を検証する', () => {
  test.each([undefined, false, 0, ''])('正常を示すnull以外は失敗 %p', async error => {
    const raw = { error, data: [row('a')] };
    const totals = { submitted: 0, listingReport: 0, moderationReport: 0 };
    await expect(enqueueOperatorNotice(fakeDb([{ raw: { error } }]).db, 'a', NOTICE)).rejects.toThrow();
    await expect(enqueueOperatorReports(fakeDb([{ raw: { data: totals, error } }]).db, NOW, 'listing')).rejects.toThrow();
    expect(await deliverOperatorNotices(fakeDb([{ raw }]).db, NOW)).toEqual({ sent: 0, failed: 1, deferred: true });
    expect(notifyOperator).not.toHaveBeenCalled();
    expect(await deliverOperatorNotices(fakeDb([{ data: [row('a')] }, {}, { raw: { data: [] } }]).db, NOW)).toEqual({ sent: 1, failed: 1, deferred: true });
  });
  test.each([[], [null], [{ key: 'b' }], [{ key: 'a' }, { key: 'b' }], null].map(data => ({ data })))('更新結果が不正でも次を送る $data', async ({ data }) => {
    const { db, calls } = fakeDb([{ data: [row('a')] }, { raw: { error: null, data } }, { data: [row('b')] }, {}, { data: [] }]);
    expect(await deliverOperatorNotices(db, NOW)).toEqual({ recordFailures: 1, sent: 1, failed: 1 });
    expect(calls).toContainEqual(['eq', 'claimed_at', NOW.toISOString()]);
    expect(calls).toContainEqual(['select', 'key']);
    expect(notifyOperator).toHaveBeenCalledTimes(2);
  });
});
