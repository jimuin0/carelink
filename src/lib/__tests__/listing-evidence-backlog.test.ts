/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { enqueueListingEvidenceNotices, jstDay, loadUploadedListingEvidence } from '@/lib/listing-evidence-backlog';
import { enqueueOperatorNotice } from '@/lib/operator-notice-outbox';

jest.mock('@/lib/operator-notice-outbox', () => ({ enqueueOperatorNotice: jest.fn(async () => undefined) }));

const NOW = new Date('2026-12-12T00:07:00Z');
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const doc = (n: number, facility: string, createdAt = '2026-11-01T00:00:00Z') => ({ id: id(n), facility_id: facility, object_path: `${facility}/${id(n)}.pdf`, created_at: createdAt, mime_type: 'application/pdf', byte_size: 10 });
const identity = { prefecture: '東京都', city: '豊島区', address: '高田3-16-9' };
const profile = (fid: string, name: string | null) => ({ id: fid, name, ...identity });
const approval = (fid: string, docs: string[], name: string | null) => ({ facility_id: fid, document_ids: docs, facility_identity: { name, ...identity } });
const stored = (path: string, createdAt: string) => ({ data: { name: path, bucketId: 'listing-verification', size: 10, contentType: 'application/pdf', createdAt }, error: null });
const MISSING = { data: null, error: { name: 'StorageApiError', message: 'Object not found', status: 404, statusCode: '404' } };

type Opts = {
  docs?: unknown[]; docsPages?: unknown[][]; docsError?: unknown; docsCount?: number | null;
  profiles?: unknown[]; profilesError?: unknown; approvals?: unknown[]; approvalsCount?: number; approvalsError?: unknown;
  info?: (path: string) => unknown; uploadedAt?: string;
};
function fakeDb(o: Opts) {
  const calls: unknown[][] = [];
  let page = 0;
  // ページ送りの模擬：or（次のページ）が無い問い合わせだけ先頭ページを返す
  const chain = (table: string, result: (state: { or: boolean }) => unknown) => {
    const state = { or: false };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'order', 'in', 'eq', 'limit', 'or', 'gte']) b[m] = (...a: unknown[]) => { if (m === 'or') state.or = true; calls.push([table, m, ...a]); return b; };
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(result(state)).then(res);
    return b;
  };
  return {
    calls,
    db: {
      from: (table: string) => table === 'listing_verification_documents'
        ? chain(table, (st) => o.docsError ? { data: null, error: o.docsError } : { data: o.docsPages ? o.docsPages[page++] ?? [] : (st.or ? [] : o.docs ?? []), error: null, count: o.docsCount !== undefined ? o.docsCount : (o.docsPages ? o.docsPages.flat().length : (o.docs ?? []).length) })
        : table === 'facility_profiles' ? chain(table, () => ({ data: o.profiles ?? [], error: o.profilesError ?? null, count: (o.profiles ?? []).length }))
        : chain(table, () => ({ data: o.approvals ?? [], error: o.approvalsError ?? null, count: o.approvalsCount ?? (o.approvals ?? []).length })),
      storage: { from: () => ({ info: async (path: string) => (o.info ? o.info(path) : stored(path, o.uploadedAt ?? '2026-12-11T23:00:00Z')) }) },
    } as never,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('loadUploadedListingEvidence', () => {
  test('実物のある書類を、承認の有無と承認後の店舗情報の変更つきで返す。保存時刻は保存先の記録', async () => {
    const { db } = fakeDb({
      docs: [doc(1, F1), doc(2, F2), doc(3, F2), doc(4, F2)],
      profiles: [profile(F1, ' SOY-KUFU 高田馬場店 '), profile(F2, '新名')],
      approvals: [approval(F2, [id(2), id(4)], '旧名')],
      info: (path) => path.includes(id(3)) ? MISSING : stored(path, '2026-12-11T23:00:00Z'),
    });
    const at = new Date('2026-12-11T23:00:00Z');
    expect((await loadUploadedListingEvidence(db)).uploaded).toEqual([
      { documentId: id(1), facilityId: F1, facilityName: 'SOY-KUFU 高田馬場店', uploadedAt: at, approved: false, identityChanged: false },
      { documentId: id(2), facilityId: F2, facilityName: '新名', uploadedAt: at, approved: true, identityChanged: true },
      { documentId: id(4), facilityId: F2, facilityName: '新名', uploadedAt: at, approved: true, identityChanged: true },
    ]);
  });

  test('承認どおりの店舗情報なら変更なし。名前が空なら（店舗名なし）', async () => {
    const { db } = fakeDb({ docs: [doc(1, F2)], profiles: [profile(F2, '  ')], approvals: [approval(F2, [id(1)], '  ')] });
    expect((await loadUploadedListingEvidence(db)).uploaded).toEqual([expect.objectContaining({ facilityName: '（店舗名なし）', approved: true, identityChanged: false })]);
    expect((await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F2)], profiles: [profile(F2, null)] }).db)).uploaded).toEqual([expect.objectContaining({ facilityName: '（店舗名なし）' })]);
  });

  test('書類が無ければ店舗を読まない', async () => {
    const { db, calls } = fakeDb({});
    expect(await loadUploadedListingEvidence(db)).toEqual({ uploaded: [], anomalies: [] });
    expect(calls.some((c) => c[0] === 'facility_profiles')).toBe(false);
  });

  test('先頭の件数で打ち切らず、全件を続けて読む', async () => {
    const first = Array.from({ length: 200 }, (_, i) => doc(i + 1, F1));
    const { db, calls } = fakeDb({ docsPages: [first, [doc(201, F1)]], profiles: [profile(F1, 'A')], info: (path) => path.includes(id(201)) ? stored(path, '2026-12-11T00:00:00Z') : MISSING });
    expect((await loadUploadedListingEvidence(db)).uploaded.map((p) => p.documentId)).toEqual([id(201)]);
    expect(calls).toContainEqual(['listing_verification_documents', 'or', `created_at.gt.2026-11-01T00:00:00Z,and(created_at.eq.2026-11-01T00:00:00Z,id.gt.${id(200)})`]);
  });

  test('店舗・承認は100件ずつ読み、応答の欠け・余分を見逃さない（ON-04）', async () => {
    const facilities = Array.from({ length: 101 }, (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`);
    const docs = facilities.map((f, i) => doc(i + 1, f));
    const { db, calls } = fakeDb({ docs, profiles: [], info: () => MISSING });
    // 店舗の応答が何も返らない → 書類ごとに店舗の欠けを数える（ON-07）
    expect((await loadUploadedListingEvidence(db)).anomalies).toHaveLength(101);
    expect(calls.filter((c) => c[0] === 'facility_profiles' && c[1] === 'in').map((c) => (c[3] as string[]).length)).toEqual([100, 1]);
    // 頼んでいない店舗が返る
    expect((await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1)], profiles: [profile(F2, 'B')] }).db)).anomalies).toEqual(['facilities_unavailable']);
    // 同じ店舗が2回返る
    expect((await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1)], profiles: [profile(F1, 'A'), profile(F1, 'A')] }).db)).anomalies).toEqual(['facilities_unavailable']);
    // 承認の応答が件数より少ない（切れた応答・ON-04）→ 承認は分からない扱い
    const cut = await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1)], profiles: [profile(F1, 'A')], approvals: [], approvalsCount: 1 }).db);
    expect(cut).toEqual({ uploaded: [expect.objectContaining({ approved: null, facilityName: 'A' })], anomalies: ['approvals_unavailable'] });
  });

  test.each([
    ['書類を読めない', { docsError: { message: 'x' } }, 'documents_unavailable'],
    ['件数が分からない', { docs: [doc(1, F1)], docsCount: null }, 'documents_count_unavailable'],
    ['件数より行が少ない（切れた応答・ON-16）', { docs: [doc(1, F1)], docsCount: 2 }, 'documents_truncated'],
  ])('%s ときは例外', async (_l, opts, message) => {
    await expect(loadUploadedListingEvidence(fakeDb(opts as Opts).db)).rejects.toThrow(message);
  });

  test.each([
    ['保存先が読めない', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => ({ data: null, error: { message: 'boom', status: 500 } }) }, 'storage_unavailable'],
    ['保存先の応答の形が違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => ({ data: {}, error: null }) }, 'storage_mismatch'],
    ['保存先の日時が実在しない（13月・ON-07）', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], uploadedAt: '2026-13-01T00:00:00Z' }, 'storage_mismatch'],
    ['保存先の場所が違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => stored(`${p}x`, '2026-12-11T00:00:00Z') }, 'storage_mismatch'],
    ['置き場が違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => ({ data: { ...stored(p, '2026-12-11T00:00:00Z').data, bucketId: 'x' }, error: null }) }, 'storage_mismatch'],
    ['大きさが違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => ({ data: { ...stored(p, '2026-12-11T00:00:00Z').data, size: 9 }, error: null }) }, 'storage_mismatch'],
    ['種類が違う', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: (p: string) => ({ data: { ...stored(p, '2026-12-11T00:00:00Z').data, contentType: 'image/png' }, error: null }) }, 'storage_mismatch'],
    ['保存先の読み取りが例外', { docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => { throw new Error('x'); } }, 'storage_unavailable'],
  ])('%s ときは書類ごとの異常に数え、ほかの書類は止めない', async (_l, opts, anomaly) => {
    expect(await loadUploadedListingEvidence(fakeDb(opts as Opts).db)).toEqual({ uploaded: [], anomalies: [anomaly] });
  });

  test('形の合わない書類だけを異常に数え、同じページの正常な書類は使う（ON-02）', async () => {
    const bad = [{ ...doc(2, F1), created_at: '2026-11-31T00:00:00Z' }, { ...doc(3, F1), object_path: null }];
    const result = await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1), ...bad], profiles: [profile(F1, 'A')] }).db);
    expect(result.uploaded.map((u) => u.documentId)).toEqual([id(1)]);
    expect(result.anomalies).toEqual(['document_invalid', 'document_invalid']);
  });

  test('店舗が欠け、実物が無い登録枠でも、店舗の欠けを異常に数える（ON-07）', async () => {
    expect(await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1)], profiles: [], info: () => MISSING }).db)).toEqual({ uploaded: [], anomalies: ['facility_missing'] });
  });

  test('応答の来ない読み取りは打ち切って異常に数える', async () => {
    jest.useFakeTimers();
    const pending = loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1)], profiles: [profile(F1, 'A')], info: () => new Promise(() => {}) }).db);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({ uploaded: [], anomalies: ['storage_unavailable'] });
    jest.useRealTimers();
  });

  test.each([
    ['店舗を読めない', { profilesError: { message: 'x' } }, '（店舗名を読めませんでした）', 'facilities_unavailable', false],
    ['店舗が無い', { profiles: [] }, '（店舗が見つかりません）', 'facility_missing', false],
    ['承認を読めない', { profiles: [profile(F1, 'A')], approvalsError: { message: 'x' } }, 'A', 'approvals_unavailable', null],
    ['承認の形が違う', { profiles: [profile(F1, 'A')], approvals: [{ facility_id: F1 }] }, 'A', 'approvals_unavailable', null],
  ])('%s ときも実物のある書類は返し、異常に数える（ON-02）', async (_l, opts, name, anomaly, approved) => {
    const result = await loadUploadedListingEvidence(fakeDb({ docs: [doc(1, F1)], ...(opts as Opts) }).db);
    expect(result).toEqual({ uploaded: [expect.objectContaining({ facilityName: name, approved, identityChanged: false })], anomalies: [anomaly] });
  });
});

describe('enqueueListingEvidenceNotices', () => {
  test('48時間以内に保存された書類は、確認済みでも書類ごとに提出の知らせを積む（ON-02）', async () => {
    const { db } = fakeDb({
      docs: [doc(1, F1), doc(2, F2), doc(3, F2)],
      profiles: [profile(F1, 'A'), profile(F2, 'B')],
      approvals: [approval(F2, [id(2)], 'B')],
      info: (p) => stored(p, p.includes(id(3)) ? '2026-12-09T00:00:00Z' : '2026-12-11T00:07:00Z'),
    });
    expect(await enqueueListingEvidenceNotices(db, NOW, { dailyReport: false })).toEqual({ submitted: 2, stale: 'skipped' });
    expect(enqueueOperatorNotice).toHaveBeenCalledTimes(2);
    expect(enqueueOperatorNotice).toHaveBeenCalledWith(db, `listing-evidence:${id(1)}`, {
      title: '店舗確認の書類が提出されました',
      lines: [{ label: '店舗', value: `A（店舗ID ${F1}）` }],
      adminPath: '/admin/registrations',
    });
    expect(enqueueOperatorNotice).toHaveBeenCalledWith(db, `listing-evidence:${id(2)}`, expect.anything());
  });

  test('朝の回は、24時間以上未確認の書類と承認後に店舗情報が変わった店舗を1日1件で積む（ON-11）', async () => {
    const { db } = fakeDb({
      docs: [doc(1, F1), doc(2, F2), doc(3, F1)],
      profiles: [profile(F1, 'A'), profile(F2, '新名')],
      approvals: [approval(F2, [id(2)], '旧名')],
      info: (p) => stored(p, p.includes(id(1)) || p.includes(id(3)) ? '2026-12-10T00:00:00Z' : '2026-12-11T20:00:00Z'),
    });
    expect(await enqueueListingEvidenceNotices(db, NOW, { dailyReport: true })).toEqual({ submitted: 1, stale: 2 });
    expect(enqueueOperatorNotice).toHaveBeenLastCalledWith(db, 'daily:listing-evidence:2026-12-12', {
      title: expect.stringContaining('2店舗'),
      lines: [{ label: '店舗', value: `A（店舗ID ${F1}）\n新名（店舗ID ${F2}）` }],
      adminPath: '/admin/registrations',
    });
  });

  test('ちょうど24時間で確認待ちに入り、24時間未満は入らない', async () => {
    const run = async (at: string) => {
      jest.clearAllMocks();
      return enqueueListingEvidenceNotices(fakeDb({ docs: [doc(1, F1)], profiles: [profile(F1, 'A')], uploadedAt: at }).db, NOW, { dailyReport: true });
    };
    expect((await run('2026-12-11T00:07:00Z')).stale).toBe(1);
    expect((await run('2026-12-11T00:07:01Z')).stale).toBe(0);
  });

  test('確認待ちが11店舗以上なら10店舗まで並べて残りの数を書く', async () => {
    const facilities = Array.from({ length: 12 }, (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`);
    const { db } = fakeDb({ docs: facilities.map((f, i) => doc(i + 1, f)), profiles: facilities.map((f, i) => profile(f, `店${i}`)), uploadedAt: '2026-12-01T00:00:00Z' });
    expect((await enqueueListingEvidenceNotices(db, NOW, { dailyReport: true })).stale).toBe(12);
    const notice = (enqueueOperatorNotice as jest.Mock).mock.calls.at(-1)![2];
    expect(notice.lines[0].value.split('\n')).toHaveLength(11);
    expect(notice.lines[0].value).toMatch(/ほか2店舗$/);
  });

  test('提出の知らせは直近の書類だけを読み、異常な書類があっても正常な書類は積んでから失敗にする（ON-02）', async () => {
    const { db, calls } = fakeDb({
      docs: [doc(1, F1), doc(2, F1)], profiles: [profile(F1, 'A')],
      info: (p) => p.includes(id(1)) ? ({ data: { ...stored(p, '2026-12-11T00:00:00Z').data, size: 9 }, error: null }) : stored(p, '2026-12-11T00:00:00Z'),
    });
    await expect(enqueueListingEvidenceNotices(db, NOW, { dailyReport: false })).rejects.toThrow('evidence_anomalies:storage_mismatch');
    expect(enqueueOperatorNotice).toHaveBeenCalledWith(db, `listing-evidence:${id(2)}`, expect.anything());
    expect(calls.some((c) => c[1] === 'gte')).toBe(false);
  });

  test('登録枠が古くても、保存先の保存時刻が48時間以内なら知らせる。承認を読めなくても提出は知らせる（ON-02）', async () => {
    const { db } = fakeDb({ docs: [doc(1, F1, '2026-11-01T00:00:00Z')], profiles: [profile(F1, 'A')], approvalsError: { message: 'x' }, uploadedAt: '2026-12-12T00:05:00Z' });
    await expect(enqueueListingEvidenceNotices(db, NOW, { dailyReport: true })).rejects.toThrow('evidence_anomalies:approvals_unavailable');
    expect(enqueueOperatorNotice).toHaveBeenCalledWith(db, `listing-evidence:${id(1)}`, expect.anything());
    // 一部を読めない朝は、確認待ちの報告を積まない（欠けた報告でその日の鍵を埋めない・ON-16）
    expect(enqueueOperatorNotice).toHaveBeenCalledTimes(1);
  });

  test('長い店舗名は40字で切り、10店舗並べても項目の上限に収まる（ON-13）', async () => {
    const long = 'あ'.repeat(160);
    const facilities = Array.from({ length: 10 }, (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`);
    const { db } = fakeDb({ docs: facilities.map((f, i) => doc(i + 1, f)), profiles: facilities.map((f) => profile(f, long)), uploadedAt: '2026-12-01T00:00:00Z' });
    await enqueueListingEvidenceNotices(db, NOW, { dailyReport: true });
    const value = (enqueueOperatorNotice as jest.Mock).mock.calls.at(-1)![2].lines[0].value as string;
    expect(value.length).toBeLessThanOrEqual(2000);
    expect(value).toContain(`${'あ'.repeat(40)}…（店舗ID`);
  });

  test('1件を積めなくても、残りの書類と朝の報告は積んでから失敗にする（ON-02）', async () => {
    (enqueueOperatorNotice as jest.Mock).mockRejectedValueOnce(new Error('x'));
    const { db } = fakeDb({ docs: [doc(1, F1), doc(2, F2), doc(3, F2)], profiles: [profile(F1, 'A'), profile(F2, 'B')],
      info: (p) => stored(p, p.includes(id(3)) ? '2026-12-01T00:00:00Z' : '2026-12-11T23:00:00Z') });
    await expect(enqueueListingEvidenceNotices(db, NOW, { dailyReport: true })).rejects.toThrow('evidence_anomalies:enqueue_failed');
    expect((enqueueOperatorNotice as jest.Mock).mock.calls.map((c) => c[1])).toEqual([`listing-evidence:${id(1)}`, `listing-evidence:${id(2)}`, 'daily:listing-evidence:2026-12-12']);
  });

  test('朝の報告を積めなければ失敗にする', async () => {
    (enqueueOperatorNotice as jest.Mock).mockRejectedValueOnce(new Error('x'));
    const { db } = fakeDb({ docs: [doc(1, F1)], profiles: [profile(F1, 'A')], uploadedAt: '2026-12-01T00:00:00Z' });
    await expect(enqueueListingEvidenceNotices(db, NOW, { dailyReport: true })).rejects.toThrow('evidence_anomalies:enqueue_failed');
  });

  test('読めない・積めないときは例外（黙って0件にしない）', async () => {
    await expect(enqueueListingEvidenceNotices(fakeDb({ docsError: { message: 'x' } }).db, NOW, { dailyReport: true })).rejects.toThrow();
    (enqueueOperatorNotice as jest.Mock).mockRejectedValueOnce(new Error('operator_notice_enqueue_failed'));
    await expect(enqueueListingEvidenceNotices(fakeDb({ docs: [doc(1, F1)], profiles: [profile(F1, 'A')] }).db, NOW, { dailyReport: false })).rejects.toThrow();
  });
});

test('jstDay は日本時間の日付', () => {
  expect(jstDay(new Date('2026-12-11T15:00:00Z'))).toBe('2026-12-12');
  expect(jstDay(new Date('2026-12-11T14:59:59Z'))).toBe('2026-12-11');
});
