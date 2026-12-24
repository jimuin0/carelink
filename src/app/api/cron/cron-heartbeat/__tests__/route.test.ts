/**
 * @jest-environment node
 *
 * Tests for GET /api/cron/cron-heartbeat
 */

jest.mock('@/lib/cron-auth');
jest.mock('@/lib/cron-logger', () => {
  const logCronRun = jest.fn().mockResolvedValue(undefined);
  const cronError = jest.fn(async (
    jobName: string,
    startedAt: Date,
    cause: unknown,
    opts: { message?: string; extraLog?: Record<string, unknown>; extraBody?: Record<string, unknown> } = {},
  ) => {
    const error_msg = cause instanceof Error
      ? cause.message
      : (cause && typeof cause === 'object' && 'message' in cause && typeof (cause as any).message === 'string')
        ? (cause as any).message
        : String(cause);
    await logCronRun(jobName, 'error', startedAt, { error_msg, ...opts.extraLog });
    return {
      status: 500,
      json: async () => ({ error: opts.message ?? 'Internal error', ...opts.extraBody }),
    };
  });
  return { logCronRun, cronError };
});
jest.mock('@/lib/alert', () => ({ alertWarning: jest.fn(), alertCaughtError: jest.fn() }));
jest.mock('@/lib/cron-heartbeat', () => ({ getStaleCronJobs: jest.fn() }));
jest.mock('@/lib/supabase-server', () => ({ createServiceRoleClient: jest.fn(() => ({ db: true })) }));
jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: false })) }));
jest.mock('@/lib/operator-notice-outbox', () => ({
  deliverOperatorNotices: jest.fn(async () => ({ sent: 0, failed: 0 })),
  enqueueOperatorReports: jest.fn(async () => ({ submitted: 0, listingReport: 0, moderationReport: 0 })),
  isOperatorMorningReportDue: jest.requireActual('@/lib/operator-notice-outbox').isOperatorMorningReportDue,
}));
jest.mock('@/lib/line-support-operator-notice', () => ({ enqueueStalledLineSupportNotices: jest.fn(async () => 0) }));
jest.mock('@/lib/inquiry-backlog', () => ({
  ...jest.requireActual('@/lib/inquiry-backlog'),
  reportInquiryBacklog: jest.fn(),
  claimInquiryBacklogReport: jest.fn(async () => true),
}));

import { checkCronAuth } from '@/lib/cron-auth';
import { cronError, logCronRun } from '@/lib/cron-logger';
import { createServiceRoleClient } from '@/lib/supabase-server';
import { deliverOperatorNotices } from '@/lib/operator-notice-outbox';
import { notifyOperator } from '@/lib/operator-notify';
import { alertWarning } from '@/lib/alert';
import { getStaleCronJobs } from '@/lib/cron-heartbeat';
import { reportInquiryBacklog, claimInquiryBacklogReport } from '@/lib/inquiry-backlog';
import { GET } from '../route';

function makeRequest() {
  return new Request('http://localhost/api/cron/cron-heartbeat');
}

afterEach(() => { jest.useRealTimers(); });

beforeEach(() => {
  jest.clearAllMocks();
  // 既定は問い合わせ確認の時刻外（日本時間 12:07）
  jest.useFakeTimers({ now: new Date('2026-11-26T03:07:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  (checkCronAuth as jest.Mock).mockReturnValue(null);
  (logCronRun as jest.Mock).mockResolvedValue(undefined);
});

test('CRON_SECRET 不正 → 認証エラーを返し判定しない', async () => {
  (checkCronAuth as jest.Mock).mockReturnValue(new Response('unauthorized', { status: 401 }));
  const res = await GET(makeRequest());
  expect(res.status).toBe(401);
  expect(getStaleCronJobs).not.toHaveBeenCalled();
});

test('停止疑いなし・判定失敗なし → 200・アラート無し・success ログ', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
  const res = await GET(makeRequest());
  const json = await res.json();
  expect(res.status).toBe(200);
  expect(json.stale).toEqual([]);
  expect(alertWarning).not.toHaveBeenCalled();
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'success', expect.any(Date), expect.objectContaining({ processed: 0 }));
  // 自身を除外して判定していること
  expect(getStaleCronJobs).toHaveBeenCalledWith(expect.any(Number), { excludeName: 'cron-heartbeat' });
});

test('stale 0 だが queryErrors あり（DB障害）→ error の実行記録が知らせ、警告は重ねない（ON-26）', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: ['daily-summary: boom', 'flag-reviews: boom'] });
  const res = await GET(makeRequest());
  expect(res.status).toBe(503);
  expect(alertWarning).not.toHaveBeenCalled();
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date), expect.objectContaining({ meta: expect.objectContaining({ queryErrors: ['daily-summary: boom', 'flag-reviews: boom'] }) }));
});

test('停止疑いあり（queryErrors あり）→ 集約アラート1本・query_errors 同梱', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({
    stale: [
      { name: 'webhook-retry', label: 'Webhook再送', lastRunAt: '2026-07-02T00:00:00Z', ageMinutes: 200, thresholdMinutes: 60 },
      { name: 'flag-reviews', label: 'レビューフラグ', lastRunAt: '2026-07-01T00:00:00Z', ageMinutes: 300, thresholdMinutes: 150 },
    ],
    queryErrors: ['daily-summary: boom'],
  });
  const res = await GET(makeRequest());
  const json = await res.json();
  expect(res.status).toBe(503);
  expect(json.stale).toEqual(['webhook-retry', 'flag-reviews']);
  expect(alertWarning).toHaveBeenCalledTimes(1);
  const [msg, opts] = (alertWarning as jest.Mock).mock.calls[0];
  expect(msg).toContain('2件');
  expect(opts.route).toBe('/api/cron/cron-heartbeat');
  expect(opts.extra.stale_jobs).toEqual(['webhook-retry', 'flag-reviews']);
  expect(opts.extra.query_errors).toEqual(['daily-summary: boom']);
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date), expect.objectContaining({ processed: 2 }));
});

test('停止疑いあり（queryErrors 無し）→ extra に query_errors を含めない', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({
    stale: [{ name: 'weekly-report', label: '週次レポート', lastRunAt: '2026-06-01T00:00:00Z', ageMinutes: 99999, thresholdMinutes: 20190 }],
    queryErrors: [],
  });
  const res = await GET(makeRequest());
  expect(res.status).toBe(200);
  const [, opts] = (alertWarning as jest.Mock).mock.calls[0];
  expect(opts.extra).not.toHaveProperty('query_errors');
});

test('死活判定が例外でも送信待ちは送り、判定失敗として 503・error で記録する（ON-18）', async () => {
  (getStaleCronJobs as jest.Mock).mockRejectedValue(new Error('db down'));
  const res = await GET(makeRequest());
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ stale: [], missing: [], queryErrors: ['cron 実行履歴: 読めませんでした'] });
  expect(deliverOperatorNotices).toHaveBeenCalled();
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date), expect.objectContaining({ error_msg: 'cron 実行履歴を取得できず死活を判定できませんでした' }));
});

test('想定外の例外は実行記録（保存の前に通知する）だけで知らせ、500 を返す（ON-26）', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], missing: [], queryErrors: [] });
  (createServiceRoleClient as jest.Mock).mockImplementationOnce(() => { throw new Error('boom'); });
  const res = await GET(makeRequest());
  expect(res.status).toBe(500);
  expect(cronError).toHaveBeenCalledWith('cron-heartbeat', expect.any(Date), expect.any(Error), { waitMs: expect.any(Number) });
});

test('実行履歴なしのみでも警告・応答・監査ログへ残す', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({
    stale: [], missing: [{ name: 'booking-reminder', label: '予約リマインド' }], queryErrors: [],
  });
  const res = await GET(makeRequest());
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ stale: [], missing: ['booking-reminder'], queryErrors: [] });
  expect(alertWarning).toHaveBeenCalledTimes(1);
  expect(alertWarning).toHaveBeenCalledWith('cron 死活監視: 実行履歴なし 1件', {
    route: '/api/cron/cron-heartbeat', extra: { stale_jobs: [], missing_jobs: ['booking-reminder'] },
  });
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'success', expect.any(Date), {
    processed: 1, meta: { stale: [], missing: ['booking-reminder'], queryErrors: [], inquiryBacklog: 'skipped', lineSupportStalled: 0, operatorReports: { submitted: 0, listingReport: 0, moderationReport: 0 }, operatorListingReports: { submitted: 0, listingReport: 0, moderationReport: 0 }, operatorModerationReports: { submitted: 0, listingReport: 0, moderationReport: 0 }, operatorNotices: { sent: 0, failed: 0 } },
  });
});

test('停止・実行履歴なし・判定失敗を1本の警告へ集約する', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({
    stale: [{ name: 'daily-summary', label: '日次', lastRunAt: '2026-01-01', ageMinutes: 9999, thresholdMinutes: 2910 }],
    missing: [{ name: 'booking-reminder', label: '予約リマインド' }], queryErrors: ['flag-reviews: unavailable'],
  });
  const res = await GET(makeRequest());
  expect(await res.json()).toEqual({ stale: ['daily-summary'], missing: ['booking-reminder'], queryErrors: ['flag-reviews: unavailable'] });
  expect(alertWarning).toHaveBeenCalledTimes(1);
  expect((alertWarning as jest.Mock).mock.calls[0][0]).toBe('cron 死活監視: 停止疑い 1件 / 実行履歴なし 1件 / 判定失敗 1件');
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date), expect.objectContaining({ processed: 2 }));
});

test('非 Error 例外の死活判定失敗も判定失敗として扱う', async () => {
  (getStaleCronJobs as jest.Mock).mockRejectedValue('plain-string');
  const res = await GET(makeRequest());
  expect(res.status).toBe(503);
});

describe('運営宛お問い合わせの対応漏れ確認（日本時間 9:07 の回だけ）', () => {
  beforeEach(() => { (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] }); });

  test('9:07 の回は確認し、件数を run の meta に残して success で記録する', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 4 });
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(reportInquiryBacklog).toHaveBeenCalledWith({ db: true }, expect.any(Date), { claim: expect.any(Function) });
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ inquiryBacklog: { unreplied: 0, repliedOpen: 4 } }) }));
  });

  test('9:37 の回とそれ以外の時刻は確認しない', async () => {
    for (const iso of ['2026-11-26T00:37:00Z', '2026-11-26T03:07:00Z', '2026-11-25T23:37:00Z']) {
      jest.setSystemTime(new Date(iso));
      await GET(makeRequest());
    }
    expect(reportInquiryBacklog).not.toHaveBeenCalled();
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ inquiryBacklog: 'skipped' }) }));
  });

  test('同じ日にすでに通知していれば 2 通目は出さない', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:08:00Z'));
    (reportInquiryBacklog as jest.Mock).mockImplementation(async (_db, _now, opts) => ((await opts.claim()) ? { unreplied: 1, repliedOpen: 0 } : 'already'));
    (claimInquiryBacklogReport as jest.Mock).mockResolvedValueOnce(false);
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(claimInquiryBacklogReport).toHaveBeenCalledWith({ db: true }, expect.any(Date));
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ inquiryBacklog: 'already' }) }));
  });

  test('確認に失敗したら run を error で記録して黙らない（死活判定の結果は返す）', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    (reportInquiryBacklog as jest.Mock).mockRejectedValue(new Error('db down'));
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ error_msg: '運営宛お問い合わせの対応漏れを確認できませんでした', meta: expect.objectContaining({ inquiryBacklog: 'failed' }) }));
  });
});

describe('運営に知らせる出来事（書類の提出は毎回、確認待ち・審査待ちは朝の回）', () => {
  const { enqueueOperatorReports, deliverOperatorNotices } = jest.requireMock('@/lib/operator-notice-outbox') as { enqueueOperatorReports: jest.Mock; deliverOperatorNotices: jest.Mock };
  beforeEach(() => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 0 });
  });

  test('毎回提出を積み、日本時間9時以降は朝の2種類も別の呼び出しで積む。結果を meta に残す', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    enqueueOperatorReports.mockClear();
    enqueueOperatorReports.mockResolvedValueOnce({ submitted: 1, listingReport: 0, moderationReport: 0 })
      .mockResolvedValueOnce({ submitted: 0, listingReport: 1, moderationReport: 0 })
      .mockResolvedValueOnce({ submitted: 0, listingReport: 0, moderationReport: 1 });
    await GET(makeRequest());
    expect(enqueueOperatorReports.mock.calls.map((c) => c[2])).toEqual(['submitted', 'listing', 'moderation']);
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({
        operatorReports: { submitted: 1, listingReport: 0, moderationReport: 0 },
        operatorListingReports: { submitted: 0, listingReport: 1, moderationReport: 0 },
        operatorModerationReports: { submitted: 0, listingReport: 0, moderationReport: 1 } }) }));
    jest.setSystemTime(new Date('2026-11-25T22:07:00Z'));
    enqueueOperatorReports.mockClear();
    await GET(makeRequest());
    expect(enqueueOperatorReports.mock.calls.map((c) => c[2])).toEqual(['submitted']);
  });

  test.each([0, 1, 2])('%i 番目の種類を積めなくても他の種類と送信は行い、run を error で記録する', async (failAt) => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    enqueueOperatorReports.mockReset();
    for (let i = 0; i < 3; i++) {
      if (i === failAt) enqueueOperatorReports.mockImplementationOnce(() => Promise.reject(new Error('db down')));
      else enqueueOperatorReports.mockImplementationOnce(async () => ({ submitted: 0, listingReport: 0, moderationReport: 0 }));
    }
    deliverOperatorNotices.mockClear();
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(enqueueOperatorReports).toHaveBeenCalledTimes(3);
    expect(deliverOperatorNotices).toHaveBeenCalled();
    const vals = [{ submitted: 0, listingReport: 0, moderationReport: 0 }, { submitted: 0, listingReport: 0, moderationReport: 0 }, { submitted: 0, listingReport: 0, moderationReport: 0 }] as unknown[]; vals[failAt] = 'failed';
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ error_msg: '運営に知らせる出来事（書類の提出・確認待ち・審査待ち）を確認できませんでした',
        meta: expect.objectContaining({ operatorReports: vals[0], operatorListingReports: vals[1], operatorModerationReports: vals[2] }) }));
    enqueueOperatorReports.mockReset();
    enqueueOperatorReports.mockResolvedValue({ submitted: 0, listingReport: 0, moderationReport: 0 });
  });
});

describe('途中で止まっているLINE相談', () => {
  const { enqueueStalledLineSupportNotices } = jest.requireMock('@/lib/line-support-operator-notice') as { enqueueStalledLineSupportNotices: jest.Mock };
  const outbox = jest.requireMock('@/lib/operator-notice-outbox') as { deliverOperatorNotices: jest.Mock };
  beforeEach(() => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
    jest.setSystemTime(new Date('2026-11-25T22:07:00Z'));
    outbox.deliverOperatorNotices.mockClear();
  });

  test('毎回、送信の前に積み、件数を meta に残す', async () => {
    enqueueStalledLineSupportNotices.mockClear();
    enqueueStalledLineSupportNotices.mockImplementationOnce(async () => { expect(outbox.deliverOperatorNotices).not.toHaveBeenCalled(); return 2; });
    await GET(makeRequest());
    expect(enqueueStalledLineSupportNotices).toHaveBeenCalledWith({ db: true }, new Date('2026-11-25T22:07:00Z'), expect.any(Number));
    expect(outbox.deliverOperatorNotices).toHaveBeenCalledTimes(1);
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ lineSupportStalled: 2 }) }));
  });

  test('確認できなければ、ほかの通知は送ったうえで run を error で記録する', async () => {
    enqueueStalledLineSupportNotices.mockRejectedValueOnce(new Error('db down'));
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(outbox.deliverOperatorNotices).toHaveBeenCalledTimes(1);
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ error_msg: '途中で止まっているLINE相談を確認できませんでした', meta: expect.objectContaining({ lineSupportStalled: 'failed' }) }));
  });
});

describe('応答が来ない処理を打ち切る（ON-18）', () => {
  const { deliverOperatorNotices } = jest.requireMock('@/lib/operator-notice-outbox') as { deliverOperatorNotices: jest.Mock };
  beforeEach(() => {
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 0 });
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
  });
  const never = () => new Promise(() => {});
  const run = async () => { const p = GET(makeRequest()); for (let i = 0; i < 10; i++) { await jest.advanceTimersByTimeAsync(15_000); } return p; };

  test('死活判定が応答しなければ判定失敗として扱い、通知と記録は続ける', async () => {
    (getStaleCronJobs as jest.Mock).mockImplementationOnce(never);
    deliverOperatorNotices.mockClear();
    const res = await run();
    expect(res.status).toBe(503);
    expect(deliverOperatorNotices).toHaveBeenCalled();
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ queryErrors: ['cron 実行履歴: 応答がありませんでした'] }) }));
  });

  test('朝の問い合わせ確認が応答しなければ failed にして続ける', async () => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], missing: [], queryErrors: [] });
    (reportInquiryBacklog as jest.Mock).mockImplementationOnce(never);
    deliverOperatorNotices.mockClear();
    await run();
    expect(deliverOperatorNotices).toHaveBeenCalled();
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ inquiryBacklog: 'failed' }) }));
  });

  test('実行記録が応答しなくても応答を返す', async () => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], missing: [], queryErrors: [] });
    (logCronRun as jest.Mock).mockImplementationOnce(never);
    const res = await run();
    expect(res.status).toBe(200);
  });
});

describe('運営への通知の送信待ち（毎回送り直す）', () => {
  const { deliverOperatorNotices } = jest.requireMock('@/lib/operator-notice-outbox') as { deliverOperatorNotices: jest.Mock };
  beforeEach(() => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 0 });
    jest.setSystemTime(new Date('2026-11-26T03:37:00Z'));
  });

  test.each([
    ['開始時の例外', () => { throw new Error('update unavailable'); }, false],
    ['応答なし', async () => null, false],
    ['応答にerrorがない', async () => ({}), false],
    ['非同期の拒否', async () => { throw new Error('update rejected'); }, false],
    ['時間切れ', () => new Promise(() => {}), false],
    ['送信済みの行を閉じる際の例外', () => { throw new Error('close unavailable'); }, true],
  ] as const)('1件目の更新失敗（%s）でも2件目を送り、内訳を記録する（ON-12）', async (_label, fail, delivered) => {
    const row = (key: string, slack: boolean) => ({
      key, payload: { title: key, lines: [] }, slack_sent: slack, email_sent: false, email_until: null,
    });
    const queue = [row('first', delivered), row('second', false)];
    const db = {
      rpc: () => ({ abortSignal: async () => ({ data: queue.splice(0, 1), error: null }) }),
      from: () => ({
        update: () => ({
          eq: (_column: string, key: string) => ({
            eq: () => ({ select: () => ({ abortSignal: () => key === 'first' ? fail() : Promise.resolve({ error: null, data: [{ key }] }) }) }),
          }),
        }),
      }),
    };
    (createServiceRoleClient as jest.Mock).mockReturnValueOnce(db);
    deliverOperatorNotices.mockImplementationOnce(jest.requireActual('@/lib/operator-notice-outbox').deliverOperatorNotices);
    const response = GET(makeRequest());
    await jest.advanceTimersByTimeAsync(50_000);
    await response;
    expect(notifyOperator).toHaveBeenCalledTimes(delivered ? 1 : 2);
    expect(notifyOperator).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'second' }), expect.anything());
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', delivered ? 'success' : 'error', expect.any(Date),
      expect.objectContaining({
        meta: expect.objectContaining({ operatorNotices: delivered ? { recordFailures: 1, sent: 2, failed: 0 } : { recordFailures: 1, sent: 1, failed: 1 } }),
      }));
  });

  test('毎回、届いていない通知を送り、結果を meta に残す', async () => {
    deliverOperatorNotices.mockResolvedValueOnce({ sent: 2, failed: 0 });
    await GET(makeRequest());
    expect(deliverOperatorNotices).toHaveBeenCalledWith({ db: true }, expect.any(Date), undefined, expect.any(Number));
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ operatorNotices: { sent: 2, failed: 0 } }) }));
  });

  test.each([
    ['届かなかった通知がある（ON-12）', () => deliverOperatorNotices.mockResolvedValueOnce({ sent: 0, failed: 1 }), { sent: 0, failed: 1 }],
    ['取り出し失敗・送り残しがある（ON-29）', () => deliverOperatorNotices.mockResolvedValueOnce({ sent: 0, failed: 1, deferred: true }), { sent: 0, failed: 1, deferred: true }],
    ['送り残しがある（ON-12）', () => deliverOperatorNotices.mockResolvedValueOnce({ sent: 1, failed: 0, deferred: true }), { sent: 1, failed: 0, deferred: true }],
    ['送信待ちを読めない', () => deliverOperatorNotices.mockRejectedValueOnce(new Error('db down')), 'failed'],
  ])('%s ときは run を error で記録し meta に内訳を残す', async (_l, arrange, expectedNotices) => {
    arrange();
    await GET(makeRequest());
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({
        error_msg: '運営への通知を送れませんでした（送信待ちに残っています）',
        meta: expect.objectContaining({ operatorNotices: expectedNotices }),
      }));
  });

  test.each([
    ['DBエラー', () => ({ abortSignal: async () => ({ data: null, error: { message: 'db down' } }) })],
    ['呼び出し時の例外', () => { throw new Error('rpc unavailable'); }],
    ['応答の欠落', () => ({ abortSignal: async () => null })],
    ['時間切れ', () => ({ abortSignal: () => new Promise(() => {}) })],
  ] as const)('1件目の取り出し失敗（%s）でも error 記録の meta に内訳が残る（ON-29）', async (_label, rpc) => {
    const actualDeliver = jest.requireActual('@/lib/operator-notice-outbox').deliverOperatorNotices;
    const failingDb = { rpc };
    (createServiceRoleClient as jest.Mock).mockReturnValueOnce(failingDb);
    deliverOperatorNotices.mockImplementationOnce(actualDeliver);
    const response = GET(makeRequest());
    await jest.advanceTimersByTimeAsync(50_000);
    await response;
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({
        error_msg: '運営への通知を送れませんでした（送信待ちに残っています）',
        meta: expect.objectContaining({ operatorNotices: { sent: 0, failed: 1, deferred: true } }),
      }));
  });
});

test('実行記録の保存が例外で終わったときは、ここで警告する', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], missing: [], queryErrors: [] });
  (logCronRun as jest.Mock).mockRejectedValueOnce(new Error('log down'));
  expect((await GET(makeRequest())).status).toBe(200);
  expect(alertWarning).toHaveBeenCalledWith('cron 死活監視: 実行記録を書けませんでした', expect.anything());
});
