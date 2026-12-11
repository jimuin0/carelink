/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { loadPendingListingEvidence, reportListingEvidence } from '@/lib/listing-evidence-backlog';
import { notifyOperator, claimDailyOperatorReport } from '@/lib/operator-notify';

jest.mock('@/lib/operator-notify', () => ({ notifyOperator: jest.fn(async () => ({ slack: true, email: true })), claimDailyOperatorReport: jest.fn(async () => true) }));

const NOW = new Date('2026-12-12T00:07:00Z');
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const doc = (n: number, facility: string, createdAt = '2026-11-01T00:00:00Z') => ({ id: id(n), facility_id: facility, object_path: `${facility}/${id(n)}.pdf`, created_at: createdAt, mime_type: 'application/pdf', byte_size: 10 });
const profile = (fid: string, name: string | null) => ({ id: fid, name, prefecture: '東京都', city: '豊島区', address: '高田3-16-9' });
const stored = (path: string, createdAt: string) => ({ data: { name: path, bucketId: 'listing-verification', size: 10, contentType: 'application/pdf', createdAt }, error: null });
const MISSING = { data: null, error: { name: 'StorageApiError', message: 'Object not found', status: 404, statusCode: '404' } };

type Opts = {
  docs?: unknown[]; docsError?: unknown; profiles?: unknown[]; profilesError?: unknown; approvals?: unknown[];
  info?: (path: string) => unknown; uploadedAt?: string; lastScan?: unknown; logsError?: unknown;
};
function fakeDb(o: Opts) {
  const calls: unknown[][] = [];
  const chain = (table: string, result: (state: { or?: string }) => unknown) => {
    const state: { or?: string } = {};
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'order', 'in', 'eq', 'limit']) b[m] = (...a: unknown[]) => { calls.push([table, m, ...a]); return b; };
    b.or = (filter: string) => { state.or = filter; calls.push([table, 'or', filter]); return b; };
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(result(state)).then(res);
    return b;
  };
  const docs = (o.docs ?? []) as { id: string }[];
  return {
    calls,
    db: {
      from: (table: string) => table === 'listing_verification_documents'
        ? chain(table, (s) => o.docsError ? { data: null, error: o.docsError } : { data: s.or ? docs.slice(200) .slice(0, 200) : docs.slice(0, 200), error: null })
        : table === 'facility_profiles' ? chain(table, () => ({ data: o.profiles ?? [], error: o.profilesError ?? null }))
        : table === 'cron_logs' ? chain(table, () => o.logsError ? { data: null, error: o.logsError } : { data: o.lastScan === undefined ? [] : [{ started_at: o.lastScan }], error: null })
        : chain(table, () => ({ data: o.approvals ?? [], error: null })),
      storage: { from: () => ({ info: async (path: string) => (o.info ? o.info(path) : stored(path, o.uploadedAt ?? '2026-12-10T00:00:00Z')) }) },
    } as never,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('loadPendingListingEvidence', () => {
  test('実物があり確認されていない書類を返し、確認済み・実物なしは除く。保存時刻は保存先の記録を使う（ON-04）', async () => {
    const { db } = fakeDb({
      docs: [doc(1, F1), doc(2, F2), doc(3, F2)],
      profiles: [profile(F1, ' SOY-KUFU 高田馬場店 '), profile(F2, null)],
      approvals: [{ facility_id: F2, document_ids: [id(2)], facility_identity: { name: null, prefecture: '東京都', city: '豊島区', address: '高田3-16-9' } }],
      info: (path) => path.includes(id(3)) ? MISSING : stored(path, '2026-12-11T23:00:00Z'),
    });
    expect(await loadPendingListingEvidence(db)).toEqual([{ documentId: id(1), facilityId: F1, facilityName: 'SOY-KUFU 高田馬場店', uploadedAt: new Date('2026-12-11T23:00:00Z') }]);
  });

  test('承認後に店舗名・所在地が変わった店舗は確認待ちに戻す。名前が空なら（店舗名なし）', async () => {
    const { db } = fakeDb({
      docs: [doc(1, F2)], profiles: [profile(F2, '  ')],
      approvals: [{ facility_id: F2, document_ids: [id(1)], facility_identity: { name: '旧名', prefecture: '東京都', city: '豊島区', address: '高田3-16-9' } }],
    });
    expect((await loadPendingListingEvidence(db))[0].facilityName).toBe('（店舗名なし）');
  });

  test('先頭の件数で打ち切らず、全件を続けて読む（ON-04）', async () => {
    const docs = Array.from({ length: 201 }, (_, i) => doc(i + 1, F1));
    const { db, calls } = fakeDb({ docs, profiles: [profile(F1, 'A')], info: (path) => path.includes(id(201)) ? stored(path, '2026-12-11T00:00:00Z') : MISSING });
    expect((await loadPendingListingEvidence(db)).map((p) => p.documentId)).toEqual([id(201)]);
    expect(calls).toContainEqual(['listing_verification_documents', 'or', `created_at.gt.2026-11-01T00:00:00Z,and(created_at.eq.2026-11-01T00:00:00Z,id.gt.${id(200)})`]);
  });

  test('件数が多すぎるときは黙って打ち切らず例外にする', async () => {
    const docs = Array.from({ length: 200 }, (_, i) => doc(i + 1, F1));
    const many = { docs, profiles: [profile(F1, 'A')] };
    const { db } = fakeDb(many);
    // 毎ページ200件返し続ける模擬
    (db as unknown as { from: (t: string) => unknown }).from = ((orig) => (t: string) => {
      const b = orig(t) as Record<string, unknown>;
      if (t === 'listing_verification_documents') b.or = () => b;
      return b;
    })((db as unknown as { from: (t: string) => unknown }).from.bind(db));
    await expect(loadPendingListingEvidence(db)).rejects.toThrow('documents_too_many');
  });

  test('書類が無ければ他を読まずに空', async () => {
    const { db, calls } = fakeDb({});
    expect(await loadPendingListingEvidence(db)).toEqual([]);
    expect(calls.some((c) => c[0] === 'facility_profiles')).toBe(false);
  });

  test.each([
    ['書類が読めない', { docsError: { message: 'x' } }],
    ['書類の形が違う', { docs: [{ id: 'x' }] }],
    ['店舗が読めない', { docs: [doc(1, F1)], profilesError: { message: 'x' } }],
    ['店舗が無い（ON-07）', { docs: [doc(1, F1)], profiles: [] }],
    ['保存先が読めない', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => ({ data: null, error: { message: 'down', status: 500 } }) }],
    ['保存先の応答が空（ON-07）', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => ({ data: null, error: null }) }],
    ['保存先の場所が違う（ON-07）', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => stored('other.pdf', '2026-12-10T00:00:00Z') }],
    ['保存先の種類が違う（ON-07）', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => ({ data: { ...stored(p, '2026-12-10T00:00:00Z').data, contentType: 'image/png' }, error: null }) }],
    ['保存先の大きさが違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => ({ data: { ...stored(p, '2026-12-10T00:00:00Z').data, size: 11 }, error: null }) }],
    ['保存先の置き場が違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => ({ data: { ...stored(p, '2026-12-10T00:00:00Z').data, bucketId: 'x' }, error: null }) }],
    ['保存時刻の形が違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => stored(p, 'yesterday') }],
  ])('%s ときは例外にする', async (_l, opts) => {
    await expect(loadPendingListingEvidence(fakeDb(opts as Opts).db)).rejects.toThrow();
  });
});

describe('reportListingEvidence', () => {
  const base = { docs: [doc(1, F1), doc(2, F2), doc(3, F1)], profiles: [profile(F1, '本店'), profile(F2, '本店')] };

  test('前回の確認より後に保存された書類を「提出」として、店舗IDごとに知らせる（同名でも別店舗・ON-05）', async () => {
    const { db, calls } = fakeDb({ ...base, uploadedAt: '2026-12-12T00:00:00Z', lastScan: '2026-12-11T23:37:00Z' });
    expect(await reportListingEvidence(db, NOW, { job: 'cron-heartbeat', dailyReport: false })).toEqual({ submitted: 2, stale: 'skipped' });
    expect(calls).toContainEqual(['cron_logs', 'eq', 'meta->>evidenceScan', 'ok']);
    expect(notifyOperator).toHaveBeenCalledWith({
      title: '店舗確認の書類が提出されました（2店舗）',
      lines: [{ label: '店舗', value: `本店（店舗ID ${F1}）\n本店（店舗ID ${F2}）` }],
      adminPath: '/admin/registrations',
    });
  });

  test('前回の確認より前の保存は知らせない。初回は35分さかのぼる', async () => {
    expect(await reportListingEvidence(fakeDb({ ...base, uploadedAt: '2026-12-11T23:00:00Z', lastScan: '2026-12-11T23:37:00Z' }).db, NOW, { job: 'j', dailyReport: false })).toEqual({ submitted: 0, stale: 'skipped' });
    expect(await reportListingEvidence(fakeDb({ ...base, uploadedAt: '2026-12-11T23:40:00Z' }).db, NOW, { job: 'j', dailyReport: false })).toEqual({ submitted: 2, stale: 'skipped' });
    expect(await reportListingEvidence(fakeDb({ ...base, uploadedAt: '2026-12-11T23:30:00Z' }).db, NOW, { job: 'j', dailyReport: false })).toEqual({ submitted: 0, stale: 'skipped' });
    expect(notifyOperator).toHaveBeenCalledTimes(1);
  });

  test('どちらにも届かなければ例外にし、次の回でもう一度拾う', async () => {
    (notifyOperator as jest.Mock).mockResolvedValueOnce({ slack: false, email: false });
    await expect(reportListingEvidence(fakeDb({ ...base, uploadedAt: '2026-12-12T00:00:00Z', lastScan: '2026-12-11T23:37:00Z' }).db, NOW, { job: 'j', dailyReport: false })).rejects.toThrow('notify_failed');
  });

  test('前回の記録が読めない・形が違うときは例外', async () => {
    await expect(reportListingEvidence(fakeDb({ ...base, logsError: { message: 'x' } }).db, NOW, { job: 'j', dailyReport: false })).rejects.toThrow();
    await expect(reportListingEvidence(fakeDb({ ...base, lastScan: 5 }).db, NOW, { job: 'j', dailyReport: false })).rejects.toThrow();
  });

  test('朝の回は、保存から24時間以上確認されていない書類を1日1回知らせる', async () => {
    const many = Array.from({ length: 12 }, (_, i) => doc(i + 1, `${String(i + 10).padStart(8, '0')}-1111-4111-8111-111111111111`));
    const { db } = fakeDb({ docs: many, profiles: many.map((d, i) => profile(d.facility_id, `店${i}`)), uploadedAt: '2026-12-10T00:00:00Z', lastScan: '2026-12-11T23:37:00Z' });
    expect(await reportListingEvidence(db, NOW, { job: 'j', dailyReport: true })).toEqual({ submitted: 0, stale: 12 });
    expect(claimDailyOperatorReport).toHaveBeenCalledWith(db, 'listing-evidence', NOW);
    const sent = (notifyOperator as jest.Mock).mock.calls[0][0];
    expect(sent.title).toBe('店舗確認の書類が24時間以上確認されていません（12店舗）');
    expect(sent.lines[0].value.split('\n')).toHaveLength(11);
    expect(sent.lines[0].value).toMatch(/ほか2店舗$/);
    (claimDailyOperatorReport as jest.Mock).mockResolvedValueOnce(false);
    expect(await reportListingEvidence(db, NOW, { job: 'j', dailyReport: true })).toEqual({ submitted: 0, stale: 'already' });
    expect(await reportListingEvidence(fakeDb({ ...base, uploadedAt: '2026-12-11T12:00:00Z', lastScan: '2026-12-11T23:37:00Z' }).db, NOW, { job: 'j', dailyReport: true })).toEqual({ submitted: 0, stale: 0 });
  });
});
