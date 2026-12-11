/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { claimOperatorNotice, notifyOperator } from '@/lib/operator-notify';
import { postToSlack } from '@/lib/slack';
import { sendOperatorNotification } from '@/lib/email';
import { notifyListingEvidenceSubmitted } from '@/lib/listing-evidence-notice';

jest.mock('@/lib/slack', () => ({
  postToSlack: jest.fn(),
  sectionBlock: (text: string, fields?: string[]) => ({ type: 'section', text, fields }),
  actionsBlock: (elements: unknown[]) => ({ type: 'actions', elements }),
  linkButtonElement: (text: string, url: string) => ({ text, url }),
}));
jest.mock('@/lib/email', () => ({ sendOperatorNotification: jest.fn() }));

const slack = postToSlack as jest.Mock;
const mail = sendOperatorNotification as jest.Mock;
const facility = '22222222-2222-4222-8222-222222222222';
const doc = '33333333-3333-4333-8333-333333333333';

function db(opts: { claim?: unknown; claimError?: unknown; claimThrows?: boolean; name?: unknown; facilityThrows?: boolean } = {}) {
  return {
    rpc: jest.fn(async () => { if (opts.claimThrows) throw new Error('x'); return { data: 'claim' in opts ? opts.claim : false, error: opts.claimError ?? null }; }),
    from: jest.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { if (opts.facilityThrows) throw new Error('x'); return { data: opts.name === undefined ? null : { name: opts.name } }; } }) }) })),
  } as never;
}

beforeEach(() => { jest.clearAllMocks(); delete process.env.NEXT_PUBLIC_BASE_URL; slack.mockResolvedValue({ ok: true }); mail.mockResolvedValue(true); });

test('Slack とメールの両方へ、書式を無害にして管理画面の場所を付けて送る', async () => {
  process.env.NEXT_PUBLIC_BASE_URL = 'https://example.test/';
  expect(await notifyOperator({ title: 'A<b>', lines: [{ label: 'L&', value: '<@U1>' }], adminPath: '/admin/registrations' })).toEqual({ slack: true, email: true });
  const sent = JSON.stringify(slack.mock.calls[0][0]);
  expect(sent).toContain('A&lt;b&gt;'); expect(sent).toContain('&lt;@U1&gt;'); expect(sent).toContain('https://example.test/admin/registrations');
  expect(mail.mock.calls[0][0].lines).toContainEqual({ label: '管理画面', value: 'https://example.test/admin/registrations' });
});

test('項目が無くても送れる。片方が失敗・例外でも結果だけ返す', async () => {
  slack.mockResolvedValue({ ok: false }); mail.mockRejectedValue(new Error('x'));
  expect(await notifyOperator({ title: 't', lines: [], adminPath: '/admin/x' })).toEqual({ slack: false, email: false });
  expect(JSON.stringify(slack.mock.calls[0][0])).toContain('https://carelink-jp.com/admin/x');
  slack.mockRejectedValue(new Error('x')); mail.mockResolvedValue(false);
  expect(await notifyOperator({ title: 't', lines: [], adminPath: '/admin/x' })).toEqual({ slack: false, email: false });
});

test('確保：許可なら true、制限中なら false、壊れていれば通知側に倒す', async () => {
  expect(await claimOperatorNotice(db({ claim: false }), 'k', 1)).toBe(true);
  expect(await claimOperatorNotice(db({ claim: true }), 'k', 1)).toBe(false);
  expect(await claimOperatorNotice(db({ claim: 'x' }), 'k', 1)).toBe(true);
  expect(await claimOperatorNotice(db({ claimError: { message: 'x' } }), 'k', 1)).toBe(true);
  expect(await claimOperatorNotice(db({ claimThrows: true }), 'k', 1)).toBe(true);
});

test('書類の提出：店舗名と書類の種類を載せ、同じ書類では2回目を送らない', async () => {
  await notifyListingEvidenceSubmitted(db({ name: ' SOY-KUFU 高田馬場店 ' }), { facilityId: facility, documentId: doc, documentType: 'lease' });
  expect(mail.mock.calls[0][0].lines).toEqual(expect.arrayContaining([
    { label: '店舗', value: 'SOY-KUFU 高田馬場店' }, { label: '書類の種類', value: '店舗の賃貸借契約書・使用契約書' }, { label: '店舗ID', value: facility }]));
  jest.clearAllMocks();
  await notifyListingEvidenceSubmitted(db({ claim: true, name: 'x' }), { facilityId: facility, documentId: doc, documentType: 'lease' });
  expect(slack).not.toHaveBeenCalled();
});

test('書類の提出：店舗名が取れない・種類が不明・両方届かない・例外でも止まらない', async () => {
  const err = jest.spyOn(console, 'error').mockImplementation(() => {});
  slack.mockResolvedValue({ ok: false }); mail.mockResolvedValue(false);
  await notifyListingEvidenceSubmitted(db({ name: '  ' }), { facilityId: facility, documentId: doc, documentType: 'zzz' });
  expect(mail.mock.calls[0][0].lines).toEqual(expect.arrayContaining([{ label: '店舗', value: '（店舗名を取得できませんでした）' }, { label: '書類の種類', value: 'その他の書類' }]));
  await notifyListingEvidenceSubmitted(db({ name: 1 }), { facilityId: facility, documentId: doc, documentType: 'lease' });
  slack.mockResolvedValue({ ok: true });
  await notifyListingEvidenceSubmitted(db(), { facilityId: facility, documentId: doc, documentType: 'lease' });
  await notifyListingEvidenceSubmitted(db({ facilityThrows: true }), { facilityId: facility, documentId: doc, documentType: 'lease' });
  expect(err).toHaveBeenCalledTimes(3);
  err.mockRestore();
});
