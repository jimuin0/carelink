/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { findStaleListingEvidence, reportStaleListingEvidence } from '@/lib/listing-evidence-backlog';
import { notifyOperator, claimOperatorNotice } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: true })), claimOperatorNotice: jest.fn(async () => true) }));

const NOW = new Date('2026-12-12T00:07:00Z');
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const D1 = '33333333-3333-4333-8333-333333333331';
const D2 = '33333333-3333-4333-8333-333333333332';
const D3 = '33333333-3333-4333-8333-333333333333';
const doc = (id: string, facility: string) => ({ id, facility_id: facility, object_path: `${facility}/${id}.pdf`, created_at: '2026-12-10T00:00:00Z', mime_type: 'application/pdf', byte_size: 10 });
const profile = (id: string, name: string | null) => ({ id, name, prefecture: '東京都', city: '豊島区', address: '高田3-16-9' });

type Opts = { docs?: unknown[]; docsError?: unknown; profiles?: unknown[]; profilesError?: unknown; approvals?: unknown[]; info?: (path: string) => unknown };
function fakeDb(o: Opts) {
  const calls: unknown[][] = [];
  const chain = (result: unknown) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'lte', 'gte', 'order', 'in']) b[m] = (...a: unknown[]) => { calls.push([m, ...a]); return b; };
    b.limit = async () => result;
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
    return b;
  };
  return {
    calls,
    db: {
      from: (table: string) => table === 'listing_verification_documents' ? chain({ data: o.docs ?? [], error: o.docsError ?? null })
        : table === 'facility_profiles' ? chain({ data: o.profiles ?? [], error: o.profilesError ?? null })
        : chain({ data: o.approvals ?? [], error: null }),
      storage: { from: () => ({ info: async (path: string) => (o.info ? o.info(path) : { data: { name: path }, error: null }) }) },
    } as never,
  };
}

beforeEach(() => jest.clearAllMocks());

test('24時間より前・30日以内の提出だけを、古い順に読む', async () => {
  const { db, calls } = fakeDb({});
  expect(await findStaleListingEvidence(db, NOW)).toEqual({ facilities: [], truncated: false });
  expect(calls).toEqual(expect.arrayContaining([['lte', 'created_at', '2026-12-11T00:07:00.000Z'], ['gte', 'created_at', '2026-11-12T00:07:00.000Z'], ['order', 'created_at', { ascending: true }]]));
});

test('実物があり確認されていないものを店舗ごとに1回数え、確認済み・実物なし・店舗なしは数えない', async () => {
  const { db } = fakeDb({
    docs: [doc(D1, F1), doc(D2, F1), doc(D3, F2), doc('33333333-3333-4333-8333-333333333334', '44444444-4444-4444-8444-444444444444'), doc('33333333-3333-4333-8333-333333333335', F2)],
    profiles: [profile(F1, ' SOY-KUFU 高田馬場店 '), profile(F2, null)],
    approvals: [{ facility_id: F2, document_ids: [D3], facility_identity: { name: null, prefecture: '東京都', city: '豊島区', address: '高田3-16-9' } }],
    info: (path) => path.includes('333333333335') ? { data: null, error: { name: 'StorageApiError', message: 'Object not found', status: 404, statusCode: '404' } } : { data: {}, error: null },
  });
  expect(await findStaleListingEvidence(db, NOW)).toEqual({ facilities: ['SOY-KUFU 高田馬場店'], truncated: false });
});

test('承認後に店舗名・所在地が変わった店舗は確認待ちに戻す。名前が空なら店舗IDで示す', async () => {
  const { db } = fakeDb({
    docs: [doc(D3, F2)], profiles: [profile(F2, '  ')],
    approvals: [{ facility_id: F2, document_ids: [D3], facility_identity: { name: '旧名', prefecture: '東京都', city: '豊島区', address: '高田3-16-9' } }],
  });
  expect((await findStaleListingEvidence(db, NOW)).facilities).toEqual([`店舗ID ${F2}`]);
});

test('件数が上限を超えたら truncated', async () => {
  const docs = Array.from({ length: 101 }, (_, i) => doc(`33333333-3333-4333-8333-${String(i).padStart(12, '0')}`, F1));
  const { db } = fakeDb({ docs, profiles: [profile(F1, 'A')] });
  expect(await findStaleListingEvidence(db, NOW)).toEqual({ facilities: ['A'], truncated: true });
});

test.each([
  ['書類が読めない', { docsError: { message: 'x' } }],
  ['店舗が読めない', { docs: [doc(D1, F1)], profilesError: { message: 'x' } }],
  ['保存先が読めない', { docs: [doc(D1, F1)], profiles: [profile(F1, 'A')], info: () => ({ data: null, error: { statusCode: '500', message: 'down' } }) }],
])('%s なら 0件と取り違えず例外にする', async (_n, o) => {
  await expect(findStaleListingEvidence(fakeDb(o as Opts).db, NOW)).rejects.toThrow();
});

describe('reportStaleListingEvidence', () => {
  test('対象が無ければ知らせない', async () => {
    expect(await reportStaleListingEvidence(fakeDb({}).db, NOW)).toBe('none');
    expect(notifyOperator).not.toHaveBeenCalled();
  });

  test('対象があれば日本時間の日付で1日1回だけ、件数と店舗名を知らせる', async () => {
    const { db } = fakeDb({ docs: [doc(D1, F1)], profiles: [profile(F1, 'A')] });
    expect(await reportStaleListingEvidence(db, NOW)).toBe(1);
    expect(claimOperatorNotice).toHaveBeenCalledWith(db, 'listing-evidence-backlog:2026-12-12', 26 * 3600_000);
    expect(notifyOperator).toHaveBeenCalledWith({ title: '店舗確認の書類が24時間以上確認されていません（1件）', lines: [{ label: '店舗', value: 'A' }], adminPath: '/admin/registrations' });
    (claimOperatorNotice as jest.Mock).mockResolvedValueOnce(false);
    expect(await reportStaleListingEvidence(db, NOW)).toBe('already');
  });

  test('11店以上は10店まで並べ、残りの数と「以上」を示す', async () => {
    const facilities = Array.from({ length: 12 }, (_, i) => `55555555-5555-4555-8555-${String(i).padStart(12, '0')}`);
    const docs = [...facilities.map((f, i) => doc(`33333333-3333-4333-8333-${String(i).padStart(12, '0')}`, f)),
      ...Array.from({ length: 90 }, (_, i) => doc(`66666666-6666-4666-8666-${String(i).padStart(12, '0')}`, facilities[0]))];
    const { db } = fakeDb({ docs, profiles: facilities.map((f, i) => profile(f, `店${i}`)) });
    expect(await reportStaleListingEvidence(db, NOW)).toBe(12);
    const call = (notifyOperator as jest.Mock).mock.calls[0][0];
    expect(call.title).toBe('店舗確認の書類が24時間以上確認されていません（12件以上）');
    expect(call.lines[0].value).toBe('店0、店1、店2、店3、店4、店5、店6、店7、店8、店9 ほか2件');
  });
});
