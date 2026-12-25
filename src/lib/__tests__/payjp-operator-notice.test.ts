/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { payjpOperatorNotice } from '@/lib/payjp-operator-notice';

const FACILITY = '22222222-2222-4222-8222-222222222222';
const ev = (type: string, data: Record<string, unknown> = {}, id = 'evnt_1') => ({ id, type, created: 1, data });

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
    { label: '対象', value: '有料オプション（種類を読めませんでした）' }, { label: '契約ID', value: '（不明）' }, { label: 'イベントID', value: 'evnt_1' },
  ]);
  // option_key が文字列でなければ、振り分けと同じく広告枠（ON-09）
  expect(payjpOperatorNotice(ev('subscription.deleted', { metadata: { option_key: 1 } }))!.lines[0].value).toBe('広告枠');
  expect(payjpOperatorNotice(ev('subscription.canceled', { metadata: 'x' }))!.lines[0].value).toBe('広告枠');
});

test.each(['subscription.renewed', 'charge.succeeded', 'charge.refunded'])('%s は知らせない', (type) => {
  expect(payjpOperatorNotice(ev(type))).toBeNull();
});

test('支払いIDは形の正しい候補を順に探す（無効な charge があっても charge_id を使う）', () => {
  expect(payjpOperatorNotice(ev('dispute.created', { charge: 'bad', charge_id: 'ch_2' }))!.lines[0].value).toBe('ch_2');
  expect(payjpOperatorNotice(ev('dispute.created', { charge: { id: 'ch_3' } }))!.lines[0].value).toBe('ch_3');
});

test('継承したプロパティ名のイベントは対象外', () => {
  expect(payjpOperatorNotice(ev('constructor'))).toBeNull();
  expect(payjpOperatorNotice(ev('toString'))).toBeNull();
});
