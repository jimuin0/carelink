/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { notifyPayjpEvent, payjpOperatorNotice } from '@/lib/payjp-operator-notice';
import { claimOperatorNotice, notifyOperator } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: true })), claimOperatorNotice: jest.fn(async () => true) }));

const FACILITY = '22222222-2222-4222-8222-222222222222';
const ev = (type: string, data: Record<string, unknown> = {}) => ({ id: 'evnt_1', type, created: 1, data });

beforeEach(() => jest.clearAllMocks());

test('チャージバックは支払いIDを載せ、取り出せなくても知らせる', () => {
  expect(payjpOperatorNotice(ev('dispute.created', { charge: 'ch_abc' }))).toMatchObject({ lines: [{ label: '支払いID', value: 'ch_abc' }, { label: 'イベントID', value: 'evnt_1' }], adminPath: '/admin/payments' });
  expect(payjpOperatorNotice(ev('dispute.created'))!.lines[0].value).toBe('（イベントから取り出せませんでした）');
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
    adminPath: '/admin/payments',
  });
  expect(payjpOperatorNotice(ev('subscription.deleted', { id: '<@U1>', metadata: { option_key: 'Bad Key', facility_id: 'x' } }))).toEqual({
    title: expect.any(String),
    lines: [{ label: '対象', value: '広告枠' }, { label: '契約ID', value: '（不明）' }, { label: 'イベントID', value: 'evnt_1' }],
    adminPath: '/admin/featured-ads',
  });
  expect(payjpOperatorNotice(ev('subscription.canceled', { metadata: 'x' }))!.lines[0].value).toBe('広告枠');
});

test.each(['subscription.renewed', 'charge.succeeded', 'charge.refunded'])('%s は知らせない', (type) => {
  expect(payjpOperatorNotice(ev(type))).toBeNull();
});

describe('notifyPayjpEvent', () => {
  const db = {} as never;
  test('対象なら同じイベントにつき1回だけ送る', async () => {
    await notifyPayjpEvent(db, ev('dispute.created', { charge: 'ch_1' }));
    expect(claimOperatorNotice).toHaveBeenCalledWith(db, 'payjp:evnt_1', 30 * 24 * 60 * 60 * 1000);
    expect(notifyOperator).toHaveBeenCalledTimes(1);
    (claimOperatorNotice as jest.Mock).mockResolvedValueOnce(false);
    await notifyPayjpEvent(db, ev('dispute.created'));
    expect(notifyOperator).toHaveBeenCalledTimes(1);
  });

  test('対象外は確保もしない。届かない・例外でも throw しない', async () => {
    await notifyPayjpEvent(db, ev('charge.succeeded'));
    expect(claimOperatorNotice).not.toHaveBeenCalled();
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
    await notifyPayjpEvent(db, ev('subscription.paused'));
    (claimOperatorNotice as jest.Mock).mockRejectedValueOnce(new Error('x'));
    await expect(notifyPayjpEvent(db, ev('subscription.paused'))).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });
});
