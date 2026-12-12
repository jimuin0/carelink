/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { notifyOperator } from '@/lib/operator-notify';
import { postToSlack } from '@/lib/slack';
import { sendOperatorNotification } from '@/lib/email';

jest.mock('@/lib/slack', () => ({
  ...jest.requireActual('@/lib/slack'),
  postToSlack: jest.fn(),
}));
jest.mock('@/lib/email', () => ({ sendOperatorNotification: jest.fn() }));

const slack = postToSlack as jest.Mock;
const mail = sendOperatorNotification as jest.Mock;

beforeEach(() => { jest.clearAllMocks(); delete process.env.NEXT_PUBLIC_BASE_URL; slack.mockResolvedValue({ ok: true, ts: '1700000000.000100' }); mail.mockResolvedValue(true); });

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

test.each([
  ['ok が文字列', { ok: 'false', ts: '1.2' }],
  ['ts が無い', { ok: true }],
  ['ts が空', { ok: true, ts: '' }],
  ['ts が空白', { ok: true, ts: ' ' }],
  ['ts が時刻の形でない', { ok: true, ts: 'abc' }],
])('Slack の受付の印が無い（%s）ときは届いていない扱い（Codex 指摘 ON-15）', async (_l, result) => {
  slack.mockResolvedValue(result);
  expect((await notifyOperator({ title: 't', lines: [] })).slack).toBe(false);
});

test('冪等キーをメールへ渡す（渡さなければ付けない）', async () => {
  await notifyOperator({ title: 't', lines: [] }, { idempotencyKey: 'operator-notice/k' });
  expect(mail).toHaveBeenLastCalledWith(expect.objectContaining({ idempotencyKey: 'operator-notice/k' }));
  await notifyOperator({ title: 't', lines: [] });
  expect(mail.mock.calls.at(-1)[0]).not.toHaveProperty('idempotencyKey');
});

test('送らない経路は呼ばず、経路ごとの上限で片方が遅くてももう片方の結果を返す（ON-01）', async () => {
  jest.useFakeTimers();
  mail.mockImplementationOnce(() => new Promise(() => {}));
  const p = notifyOperator({ title: 't', lines: [] }, { timeoutMs: 1000 });
  await jest.advanceTimersByTimeAsync(1000);
  expect(await p).toEqual({ slack: true, email: false });
  jest.useRealTimers();
  slack.mockClear(); mail.mockClear();
  expect(await notifyOperator({ title: 't', lines: [] }, { slack: false, email: false })).toEqual({ slack: false, email: false });
  expect(slack).not.toHaveBeenCalled();
  expect(mail).not.toHaveBeenCalled();
});

test('Slack が応答しなくても slackTimeoutMs で打ち切り、メールの結果は失わない（ON-18）', async () => {
  jest.useFakeTimers();
  slack.mockImplementationOnce(() => new Promise(() => {}));
  const p = notifyOperator({ title: 'x', lines: [] }, { slackTimeoutMs: 1_000 });
  await jest.advanceTimersByTimeAsync(2_000);
  expect(await p).toEqual({ slack: false, email: true });
  jest.useRealTimers();
});
