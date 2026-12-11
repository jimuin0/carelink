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
jest.mock('@/lib/alert', () => ({ alertWarning: jest.fn() }));
jest.mock('@/lib/cron-heartbeat', () => ({ getStaleCronJobs: jest.fn() }));
jest.mock('@/lib/supabase-server', () => ({ createServiceRoleClient: jest.fn(() => ({ db: true })) }));
jest.mock('@/lib/moderation-backlog', () => ({ enqueueModerationBacklog: jest.fn(async () => 0) }));
jest.mock('@/lib/listing-evidence-backlog', () => ({ enqueueListingEvidenceNotices: jest.fn(async () => ({ submitted: 0, stale: 'skipped' })) }));
jest.mock('@/lib/operator-notice-outbox', () => ({ deliverOperatorNotices: jest.fn(async () => ({ sent: 0, failed: 0 })) }));
jest.mock('@/lib/inquiry-backlog', () => ({
  ...jest.requireActual('@/lib/inquiry-backlog'),
  reportInquiryBacklog: jest.fn(),
  claimInquiryBacklogReport: jest.fn(async () => true),
}));

import { checkCronAuth } from '@/lib/cron-auth';
import { logCronRun } from '@/lib/cron-logger';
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

test('stale 0 だが queryErrors あり（DB障害）→ 判定失敗を通報（無音化しない）', async () => {
  (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: ['daily-summary: boom', 'flag-reviews: boom'] });
  const res = await GET(makeRequest());
  expect(res.status).toBe(503);
  expect(alertWarning).toHaveBeenCalledTimes(1);
  const [msg, opts] = (alertWarning as jest.Mock).mock.calls[0];
  expect(msg).toContain('判定失敗 2件');
  expect(opts.extra.query_errors).toEqual(['daily-summary: boom', 'flag-reviews: boom']);
  expect(opts.extra).not.toHaveProperty('detail'); // stale 無しなので detail は付けない
  expect(opts.extra.stale_jobs).toEqual([]);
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

test('判定処理が例外 → 500・error ログ', async () => {
  (getStaleCronJobs as jest.Mock).mockRejectedValue(new Error('db down'));
  const res = await GET(makeRequest());
  expect(res.status).toBe(500);
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date), expect.objectContaining({ error_msg: 'db down' }));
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
    processed: 1, meta: { stale: [], missing: ['booking-reminder'], queryErrors: [], inquiryBacklog: 'skipped', evidence: { submitted: 0, stale: 'skipped' }, moderationBacklog: 'skipped', operatorNotices: { sent: 0, failed: 0 } },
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

test('非 Error 例外でも 500（String 化）', async () => {
  (getStaleCronJobs as jest.Mock).mockRejectedValue('plain-string');
  const res = await GET(makeRequest());
  expect(res.status).toBe(500);
  expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date), expect.objectContaining({ error_msg: 'plain-string' }));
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

describe('店舗確認の書類（毎回確認し、朝の回は確認待ちも）', () => {
  const { enqueueListingEvidenceNotices } = require('@/lib/listing-evidence-backlog') as { enqueueListingEvidenceNotices: jest.Mock };
  beforeEach(() => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 0 });
  });

  test('毎回確認し、9:07 の回だけ朝の報告を求める。積んだ数を meta に残す', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    enqueueListingEvidenceNotices.mockResolvedValueOnce({ submitted: 1, stale: 2 });
    await GET(makeRequest());
    expect(enqueueListingEvidenceNotices).toHaveBeenCalledWith({ db: true }, expect.any(Date), { dailyReport: true });
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ evidence: { submitted: 1, stale: 2 } }) }));
    jest.setSystemTime(new Date('2026-11-26T03:37:00Z'));
    await GET(makeRequest());
    expect(enqueueListingEvidenceNotices).toHaveBeenLastCalledWith({ db: true }, expect.any(Date), { dailyReport: false });
  });

  test('確認できなければ run を error で記録する', async () => {
    jest.setSystemTime(new Date('2026-11-26T03:37:00Z'));
    enqueueListingEvidenceNotices.mockRejectedValueOnce(new Error('db down'));
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ error_msg: '店舗確認の書類を確認できませんでした', meta: expect.objectContaining({ evidence: 'failed' }) }));
  });
});

describe('審査待ちの投稿（日本時間 9:07 の回だけ）', () => {
  const { enqueueModerationBacklog } = jest.requireMock('@/lib/moderation-backlog') as { enqueueModerationBacklog: jest.Mock };
  beforeEach(() => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 0 });
  });

  test('9:07 の回は件数を meta に残す', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    enqueueModerationBacklog.mockResolvedValueOnce(3);
    await GET(makeRequest());
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ moderationBacklog: 3 }) }));
  });

  test('数えられなければ run を error で記録する', async () => {
    jest.setSystemTime(new Date('2026-11-26T00:07:00Z'));
    enqueueModerationBacklog.mockRejectedValueOnce(new Error('db down'));
    await GET(makeRequest());
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ error_msg: '審査待ちの投稿を数えられませんでした', meta: expect.objectContaining({ moderationBacklog: 'failed' }) }));
  });
});

describe('運営への通知の送信待ち（毎回送り直す）', () => {
  const { deliverOperatorNotices } = jest.requireMock('@/lib/operator-notice-outbox') as { deliverOperatorNotices: jest.Mock };
  beforeEach(() => {
    (getStaleCronJobs as jest.Mock).mockResolvedValue({ stale: [], queryErrors: [] });
    (reportInquiryBacklog as jest.Mock).mockResolvedValue({ unreplied: 0, repliedOpen: 0 });
    jest.setSystemTime(new Date('2026-11-26T03:37:00Z'));
  });

  test('毎回、届いていない通知を送り、結果を meta に残す', async () => {
    deliverOperatorNotices.mockResolvedValueOnce({ sent: 2, failed: 0 });
    await GET(makeRequest());
    expect(deliverOperatorNotices).toHaveBeenCalledWith({ db: true }, expect.any(Date));
    expect(logCronRun).toHaveBeenLastCalledWith('cron-heartbeat', 'success', expect.any(Date),
      expect.objectContaining({ meta: expect.objectContaining({ operatorNotices: { sent: 2, failed: 0 } }) }));
  });

  test.each([
    ['届かなかった通知がある（ON-12）', () => deliverOperatorNotices.mockResolvedValueOnce({ sent: 0, failed: 1 })],
    ['送信待ちを読めない', () => deliverOperatorNotices.mockRejectedValueOnce(new Error('db down'))],
  ])('%s ときは run を error で記録する', async (_l, arrange) => {
    arrange();
    await GET(makeRequest());
    expect(logCronRun).toHaveBeenCalledWith('cron-heartbeat', 'error', expect.any(Date),
      expect.objectContaining({ error_msg: '運営への通知を送れませんでした（送信待ちに残っています）' }));
  });
});
