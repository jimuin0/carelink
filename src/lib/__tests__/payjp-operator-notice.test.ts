/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { notifyPayjpEvent, payjpOperatorNotice } from '@/lib/payjp-operator-notice';
import { notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: true })) }));

const FACILITY = '22222222-2222-4222-8222-222222222222';
const ev = (type: string, data: Record<string, unknown> = {}, id = 'evnt_1') => ({ id, type, created: 1, data });

beforeEach(() => jest.clearAllMocks());

test('チャージバックは形の正しい支払いIDだけを載せ、確かめる場所は PAY.JP（管理画面のリンクは付けない）', () => {
  expect(payjpOperatorNotice(ev('dispute.created', { charge: 'ch_abc' }))).toEqual({
    title: expect.stringContaining('チャージバック'),
    lines: [{ label: '支払いID', value: 'ch_abc' }, { label: 'イベントID', value: 'evnt_1' }],
    whereToCheck: expect.stringContaining('PAY.JP'),
  });
  expect(payjpOperatorNotice(ev('dispute.created'))!.lines[0].value).toBe('（イベントから取り出せませんでした）');
  expect(payjpOperatorNotice(ev('dispute.created', { charge: 'ch_abc <@U1>' }))!.lines[0].value).toBe('（イベントから取り出せませんでした）');
  expect(payjpOperatorNotice(ev('dispute.created', {}, 'bad id'))!.lines[1].value).toBe('（不明）');
});

test.each([
  ['subscription.paused', '月額の支払いができず'],
  ['subscription.deleted', '契約が終了し'],
  ['subscription.canceled', '解約されました'],
])('%s は運営に知らせる', (type, title) => {
  expect(payjpOperatorNotice(ev(type, { id: 'sub_1' }))!.title).toContain(title);
});

test('有料オプションと広告枠を分け、形の確かな ID だけを載せる', () => {
  expect(payjpOperatorNotice(ev('subscription.paused', { id: 'sub_1', metadata: { option_key: 'reminder_line', facility_id: FACILITY } }))).toEqual({
    title: expect.any(String),
    lines: [{ label: '対象', value: '有料オプション（reminder_line）' }, { label: '店舗ID', value: FACILITY }, { label: '契約ID', value: 'sub_1' }, { label: 'イベントID', value: 'evnt_1' }],
    whereToCheck: expect.any(String),
  });
  expect(payjpOperatorNotice(ev('subscription.deleted', { id: 'sub_<@U1>', metadata: { option_key: 'Bad Key', facility_id: 'x' } }))!.lines).toEqual([
    { label: '対象', value: '広告枠' }, { label: '契約ID', value: '（不明）' }, { label: 'イベントID', value: 'evnt_1' },
  ]);
  expect(payjpOperatorNotice(ev('subscription.canceled', { metadata: 'x' }))!.lines[0].value).toBe('広告枠');
});

test.each(['subscription.renewed', 'charge.succeeded', 'charge.refunded'])('%s は知らせない', (type) => {
  expect(payjpOperatorNotice(ev(type))).toBeNull();
});

test('対象なら送り、対象外は送らない。届かない・例外でも throw しない', async () => {
  await notifyPayjpEvent(ev('dispute.created', { charge: 'ch_1' }));
  expect(notifyOperator).toHaveBeenCalledTimes(1);
  await notifyPayjpEvent(ev('charge.succeeded'));
  expect(notifyOperator).toHaveBeenCalledTimes(1);
  const err = jest.spyOn(console, 'error').mockImplementation(() => {});
  (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
  await notifyPayjpEvent(ev('subscription.paused'));
  (notifyOperator as jest.Mock).mockRejectedValueOnce(new Error('x'));
  await expect(notifyPayjpEvent(ev('subscription.paused'))).resolves.toBeUndefined();
  expect(err).toHaveBeenCalledTimes(2);
  err.mockRestore();
});
