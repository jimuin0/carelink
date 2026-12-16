/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
import { readRegistrationList } from '../registration-list';
import { registrationCursorFilter, registrationListInput } from '../registration-list-contract';
const id = '74000000-0000-4000-8000-000000000001';
const time = '2026-09-26T12:30:40.123456+00:00';
const row = { id, name: 'Synthetic', email: 'Synthetic@example.invalid', phone: null, source: 'register',
  status: null, created_at: time, claimed_at: null, claimed_facility_id: null, review_revision: 0, hidden_mark: null };
const chain = { select: jest.fn(), order: jest.fn(), eq: jest.fn(), is: jest.fn(), or: jest.fn(), limit: jest.fn() };
const labels = { select: jest.fn(), in: jest.fn() };
const notices = { select: jest.fn(), eq: jest.fn(), in: jest.fn() };
const deferrals = { select: jest.fn(), in: jest.fn() };
const from = jest.fn((table: string) => table === 'salon_registration_classifications' ? labels : table === 'webhook_retry_queue' ? notices
  : table === 'listing_verification_deferrals' ? deferrals : chain);
const classified = ({ hidden_mark: _mark, ...value }: typeof row) => ({ ...value, classification: null, classification_revision: 0, hidden: false, approval_notice: 'none', documents_deferred: false });
const db = { from } as unknown as Parameters<typeof readRegistrationList>[0];
beforeEach(() => {
  jest.clearAllMocks();
  for (const method of ['select', 'order', 'eq', 'is', 'or'] as const) chain[method].mockReturnValue(chain);
  chain.limit.mockResolvedValue({ data: [row], error: null });
  labels.select.mockReturnValue(labels); labels.in.mockResolvedValue({ data: [], error: null });
  notices.select.mockReturnValue(notices); notices.eq.mockReturnValue(notices); notices.in.mockResolvedValue({ data: [], error: null });
  deferrals.select.mockReturnValue(deferrals); deferrals.in.mockResolvedValue({ data: [], error: null });
});
test.each([null, { extra: true }, { field: 'receipt', query: 'not-uuid' },
  { field: 'facility', query: 'a'.repeat(201) }, { query: 'a\0b' },
  { cursor: { createdAt: '2026-01-01', id } }, { cursor: { createdAt: time, id: 'x),id.gt.0' } },
  { query: 'a'.repeat(255) }, { status: 'anything' }])('invalid input cannot reach database %#', async input => {
  expect(await readRegistrationList(db, input)).toEqual({ state: 'invalid' });
  expect(from).not.toHaveBeenCalled();
});
test('defaults, explicit projection and deterministic null-last ordering', async () => {
  expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: [classified(row)], nextCursor: null });
  expect(from).toHaveBeenCalledWith('salons');
  expect(chain.select).toHaveBeenCalledWith('id,name:facility_name,email,phone,source,status,created_at,claimed_at,claimed_facility_id,review_revision,hidden_mark:salon_registration_visibility(hidden)');
  expect(chain.order.mock.calls).toEqual([['created_at', { ascending: false, nullsFirst: false }], ['id', { ascending: false }]]);
  expect(chain.limit).toHaveBeenCalledWith(51);
  // 既定では、隠した印（hidden=true）の付いていない申込だけを DB 側で選ぶ。
  expect(chain.eq.mock.calls).toEqual([['hidden_mark.hidden', true]]);
  expect(chain.is.mock.calls).toEqual([['hidden_mark', null]]);
});
test('hidden view selects only marked rows in the database and labels them hidden', async () => {
  chain.limit.mockResolvedValue({ data: [{ ...row, hidden_mark: { hidden: true } }], error: null });
  expect(await readRegistrationList(db, { visibility: 'hidden' })).toEqual({ state: 'confirmed', salons: [{ ...classified(row), hidden: true }], nextCursor: null });
  expect(chain.select).toHaveBeenCalledWith('id,name:facility_name,email,phone,source,status,created_at,claimed_at,claimed_facility_id,review_revision,hidden_mark:salon_registration_visibility!inner(hidden)');
  expect(chain.eq.mock.calls).toEqual([['hidden_mark.hidden', true]]);
  expect(chain.is).not.toHaveBeenCalled();
});
test.each([
  ['visible', { hidden: true }], ['visible', { hidden: false }], ['hidden', null], ['hidden', { hidden: false }], ['hidden', { hidden: true, extra: 1 }],
] as const)('a row whose hidden mark contradicts the %s view fails closed %#', async (visibility, mark) => {
  chain.limit.mockResolvedValue({ data: [{ ...row, hidden_mark: mark }], error: null });
  expect(await readRegistrationList(db, { visibility })).toEqual({ state: 'unavailable' });
});
test('unknown visibility cannot reach the database', async () => {
  expect(await readRegistrationList(db, { visibility: 'all' })).toEqual({ state: 'invalid' });
  expect(from).not.toHaveBeenCalled();
});
test.each([
  ['receipt', '74000000-0000-4000-8000-0000000000AB', 'id', '74000000-0000-4000-8000-0000000000ab'],
  ['facility', '  Synthetic,or.(id.gt.0)  ', 'facility_name', 'Synthetic,or.(id.gt.0)'],
  ['email', ' Synthetic.Name+tag@GoogleMail.com ', 'email', 'Synthetic.Name+tag@GoogleMail.com'],
])('exact %s search uses eq and does not interpolate operator text', async (field, query, column, expected) => {
  expect((await readRegistrationList(db, { field, query })).state).toBe('confirmed');
  expect(chain.eq).toHaveBeenCalledWith(column, expected);
  expect(chain.or).not.toHaveBeenCalled();
});
test.each(['pending', 'approved', 'rejected'])('status %s is an explicit filter', async status => {
  await readRegistrationList(db, { status }); expect(chain.eq).toHaveBeenCalledWith('status', status);
});
test('unknown status means NULL only; legacy statuses remain displayable', async () => {
  chain.limit.mockResolvedValue({ data: [{ ...row, status: 'legacy-state', created_at: null }], error: null });
  expect((await readRegistrationList(db, { status: 'unknown', cursor: { createdAt: null, id } })).state).toBe('confirmed');
  expect(chain.is).toHaveBeenCalledWith('status', null);
  expect(chain.or).toHaveBeenCalledWith(`and(created_at.is.null,id.lt.${id})`);
});
test('timestamp cursor retains microseconds and includes the NULL tail', async () => {
  await readRegistrationList(db, { cursor: { createdAt: time, id } });
  expect(chain.or).toHaveBeenCalledWith(`created_at.lt.${time},and(created_at.eq.${time},id.lt.${id}),created_at.is.null`);
  expect(() => registrationCursorFilter({ createdAt: time, id: 'x),id.gt.0' })).toThrow();
});
test.each([time, null])('51-row lookahead uses last visible row, including NULL %#', async createdAt => {
  const rows = Array.from({ length: 51 }, (_, index) => ({ ...row,
    id: `74000000-0000-4000-8000-${String(100 - index).padStart(12, '0')}`, created_at: createdAt }));
  chain.limit.mockResolvedValue({ data: rows, error: null });
  expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: rows.slice(0, 50).map(classified),
    nextCursor: { id: rows[49].id, createdAt } });
});
test('exactly 50 and zero rows have no next page', async () => {
  for (const count of [0, 50]) {
    chain.limit.mockResolvedValue({ data: Array(count).fill(row), error: null });
    expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: Array(count).fill(classified(row)), nextCursor: null });
  }
});
test.each([null, {}, [{}], [{ ...row, email: null }], [{ ...row, created_at: 'broken' }],
  [{ ...row, secret: 'must-not-return' }], Array(52).fill(row)])('malformed DB data is not successful empty data %#', async data => {
  chain.limit.mockResolvedValue({ data, error: null });
  expect(await readRegistrationList(db, {})).toEqual({ state: 'unavailable' });
});
test('provider failure with data, missing error field and thrown private values are unavailable', async () => {
  for (const result of [{ data: [row], error: { message: 'PRIVATE' } }, { data: [row] }]) {
    chain.limit.mockResolvedValue(result);
    expect(await readRegistrationList(db, {})).toEqual({ state: 'unavailable' });
  }
  chain.limit.mockRejectedValue(new Error('PRIVATE'));
  expect(await readRegistrationList(db, {})).toEqual({ state: 'unavailable' });
});
test('blank receipt search is deliberately all receipts, not malformed UUID', () => {
  expect(registrationListInput.parse({ field: 'receipt', query: ' ' }).query).toBe('');
});

test('classification labels are read for the current page and missing labels remain unconfirmed', async () => {
  labels.in.mockResolvedValue({ data: [{ salon_id: id, classification: 'test', revision: 2 }], error: null });
  expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: [{ ...classified(row), classification: 'test', classification_revision: 2 }], nextCursor: null });
  expect(labels.in).toHaveBeenCalledWith('salon_id', [id]);
});
test.each([{ data: null, error: null }, { data: [], error: { message: 'private' } }, { data: [{ salon_id: id, classification: 'unsupported', revision: 1 }], error: null }, { data: [{ salon_id: id, classification: 'test', revision: 1 }, { salon_id: id, classification: 'real', revision: 2 }], error: null }])('classification lookup failures fail closed %#', async result => {
  labels.in.mockResolvedValue(result); expect(await readRegistrationList(db, {})).toEqual({ state: 'unavailable' });
});

// 承認のお知らせメールの送信状況を、通知の待ち行列から読む（推測で「送った」と書かない）。
// cancelled は、送り始める前に承認が取り消されて止めたもの（送っていない）。
const notice = (status: string, started: string | null = null, kind = 'approval') =>
  ({ registration_id: id, notification_kind: kind, status, delivery_started_at: started });
test.each([
  ['success', null, 'sent'], ['pending', null, 'queued'], ['processing', null, 'queued'],
  ['processing', time, 'uncertain'], ['failed', null, 'failed'], ['cancelled', null, 'none'],
] as const)('approval notice %s (started %s) is shown as %s', async (status, started, shown) => {
  // 受付のジョブ（receipt・internal）は承認メールの表示に影響しない。
  notices.in.mockResolvedValue({ data: [notice(status, started), notice('failed', null, 'receipt'), notice('success', null, 'internal')], error: null });
  expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: [{ ...classified(row), approval_notice: shown }], nextCursor: null });
  expect(notices.select).toHaveBeenCalledWith('registration_id,notification_kind,status,delivery_started_at');
  expect(notices.eq).toHaveBeenCalledWith('template_version', 1);
  expect(notices.in).toHaveBeenCalledWith('registration_id', [id]);
});
// Slack の「送信しました」（approval_sent）は、メールが送信できた後にだけ積まれる。メールのジョブを
// 成功に更新できずに残っていても送信済みと出す（Slack と一覧を食い違わせない）。
test.each(['processing', 'failed', 'pending'])('a queued sent-report means sent even if the email job shows %s', async status => {
  notices.in.mockResolvedValue({ data: [notice(status, time), notice('pending', null, 'approval_sent')], error: null });
  expect((await readRegistrationList(db, {})) as { salons: { approval_notice: string }[] }).toMatchObject({ salons: [{ approval_notice: 'sent' }] });
});
test.each([
  { data: null, error: null }, { data: [], error: { message: 'private' } },
  { data: [notice('unknown')], error: null },
  { data: [notice('success', null, 'other')], error: null },
  { data: [{ registration_id: id, notification_kind: 'approval', status: 'success' }], error: null },
  { data: [notice('success'), notice('failed')], error: null },
])('approval notice lookup failures fail closed %#', async result => {
  notices.in.mockResolvedValue(result); expect(await readRegistrationList(db, {})).toEqual({ state: 'unavailable' });
});
test('an empty page does not look up approval notices', async () => {
  chain.limit.mockResolvedValue({ data: [], error: null });
  expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: [], nextCursor: null });
  expect(notices.in).not.toHaveBeenCalled();
});

// 「書類は後から」の印（2026-11-03）。外した印（deferred=false）は付いていない扱い。
test.each([[true, true], [false, false]] as const)('document deferral %s is shown as %s', async (deferred, shown) => {
  deferrals.in.mockResolvedValue({ data: [{ salon_id: id, deferred }], error: null });
  expect(await readRegistrationList(db, {})).toEqual({ state: 'confirmed', salons: [{ ...classified(row), documents_deferred: shown }], nextCursor: null });
  expect(deferrals.select).toHaveBeenCalledWith('salon_id,deferred');
  expect(deferrals.in).toHaveBeenCalledWith('salon_id', [id]);
});
test.each([
  { data: null, error: null }, { data: [], error: { message: 'private' } }, { data: [{ salon_id: id, deferred: 'yes' }], error: null },
])('document deferral lookup failures fail closed %#', async result => {
  deferrals.in.mockResolvedValue(result); expect(await readRegistrationList(db, {})).toEqual({ state: 'unavailable' });
});

test.each(['ok','none','missing','bad','readError','approvalError','invalidApproval'])('公開状態と書類確認記録を照合 %s', async mode => {
  chain.limit.mockResolvedValue({ data: [{ ...row, claimed_facility_id: id, status: 'pending' }], error: null });
  const read = (data: unknown, fail: boolean) => ({ select: () => ({ in: async () => ({ data, error: fail ? {} : null }) }) });
  const fake = { from: (table: string) => {
    if (table === 'facility_profiles') return read(mode === 'missing' ? [] : [{ id, status: mode === 'bad' ? '?' : 'published' }], mode === 'readError');
    if (table === 'listing_verification_approvals') return read(mode === 'none' ? [] : [{ facility_id: mode === 'invalidApproval' ? '?' : id }], mode === 'approvalError');
    return from(table);
  } } as unknown as typeof db;
  const result = await readRegistrationList(fake, {});
  if (mode === 'ok' || mode === 'none') {
    expect(result).toMatchObject({ state: 'confirmed', salons: [{ status: 'pending', listing: { status: 'published', reviewed: mode === 'ok' } }] });
  } else expect(result).toEqual({ state: 'unavailable' });
});
