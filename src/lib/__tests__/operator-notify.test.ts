/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { claimDailyOperatorReport, notifyOperator } from '@/lib/operator-notify';
import { postToSlack } from '@/lib/slack';
import { sendOperatorNotification } from '@/lib/email';

jest.mock('@/lib/slack', () => ({
  ...jest.requireActual('@/lib/slack'),
  postToSlack: jest.fn(),
}));
jest.mock('@/lib/email', () => ({ sendOperatorNotification: jest.fn() }));

const slack = postToSlack as jest.Mock;
const mail = sendOperatorNotification as jest.Mock;
const NOW = new Date('2026-12-12T00:07:00Z');

function db(opts: { claim?: unknown; claimError?: unknown; claimThrows?: boolean } = {}) {
  return {
    rpc: jest.fn(async () => { if (opts.claimThrows) throw new Error('x'); return { data: 'claim' in opts ? opts.claim : false, error: opts.claimError ?? null }; }),
  } as never;
}

beforeEach(() => { jest.clearAllMocks(); delete process.env.NEXT_PUBLIC_BASE_URL; slack.mockResolvedValue({ ok: true }); mail.mockResolvedValue(true); });

test('Slack は見出しと平文で送り、店舗名の「*」などを書式として解釈させない（Codex 指摘 ON-08）', async () => {
  process.env.NEXT_PUBLIC_BASE_URL = 'https://example.test/';
  expect(await notifyOperator({ title: '見出し', lines: [{ label: '店舗', value: '*本店* <@U1>' }], adminPath: '/admin/registrations' })).toEqual({ slack: true, email: true });
  const sent = slack.mock.calls[0][0];
  expect(sent.text).toBe('運営の対応が必要な出来事があります');
  expect(sent.blocks[0]).toEqual({ type: 'header', text: { type: 'plain_text', text: '見出し', emoji: true } });
  expect(sent.blocks[1]).toEqual({ type: 'section', text: { type: 'plain_text', text: '店舗：*本店* <@U1>', emoji: false } });
  expect(JSON.stringify(sent.blocks)).not.toContain('mrkdwn');
  expect(JSON.stringify(sent.blocks[2])).toContain('https://example.test/admin/registrations');
  expect(mail.mock.calls[0][0]).toEqual({ subject: '【CareLink 運営】見出し', lines: [{ label: '店舗', value: '*本店* <@U1>' }, { label: '管理画面', value: 'https://example.test/admin/registrations' }] });
});

test('管理画面が無い出来事は、ボタンを付けず確かめる場所を載せる', async () => {
  await notifyOperator({ title: 't', lines: [], whereToCheck: 'PAY.JP' });
  expect(slack.mock.calls[0][0].blocks).toEqual([
    { type: 'header', text: { type: 'plain_text', text: 't', emoji: true } },
    { type: 'section', text: { type: 'plain_text', text: '確認する場所：PAY.JP', emoji: false } },
  ]);
  expect(mail.mock.calls[0][0].lines).toEqual([{ label: '確認する場所', value: 'PAY.JP' }]);
  await notifyOperator({ title: 't', lines: [] });
  expect(slack.mock.calls[1][0].blocks).toHaveLength(1);
});

test('片方が失敗・例外でも結果だけ返す', async () => {
  slack.mockResolvedValue({ ok: false }); mail.mockRejectedValue(new Error('x'));
  expect(await notifyOperator({ title: 't', lines: [], adminPath: '/admin/x' })).toEqual({ slack: false, email: false });
  expect(JSON.stringify(slack.mock.calls[0][0])).toContain('https://carelink-jp.com/admin/x');
  slack.mockRejectedValue(new Error('x')); mail.mockResolvedValue(false);
  expect(await notifyOperator({ title: 't', lines: [], adminPath: '/admin/x' })).toEqual({ slack: false, email: false });
});

test('毎朝の報告の確保：日本時間の日付ごと・2時間の枠。許可なら true、制限中なら false、壊れていれば通知側に倒す', async () => {
  const d = db({ claim: false });
  expect(await claimDailyOperatorReport(d, 'moderation', NOW)).toBe(true);
  expect((d as unknown as { rpc: jest.Mock }).rpc).toHaveBeenCalledWith('check_rate_limit', { p_key: 'operator-report:moderation:2026-12-12', p_limit: 1, p_window_ms: 7_200_000 });
  expect(await claimDailyOperatorReport(db({ claim: true }), 'k', NOW)).toBe(false);
  expect(await claimDailyOperatorReport(db({ claim: 'x' }), 'k', NOW)).toBe(true);
  expect(await claimDailyOperatorReport(db({ claimError: { message: 'x' } }), 'k', NOW)).toBe(true);
  expect(await claimDailyOperatorReport(db({ claimThrows: true }), 'k', NOW)).toBe(true);
});
