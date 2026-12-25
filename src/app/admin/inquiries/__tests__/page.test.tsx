/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Page from '../page';

const id = '11111111-1111-4111-8111-111111111111';
const row = {
  id, created_at: '2026-09-26T12:30:40.123456+00:00', name: '合成問い合わせ',
  email: 'synthetic@example.invalid', phone: null, inquiry_type: '施設掲載', message: '合成データです',
  ticket_status: 'open', priority: 'normal', ticket_notes: null, resolved_at: null, traffic_source: null,
};
const mockFetch = jest.fn();
function response(body: unknown = { contacts: [row], nextCursor: null }, ok = true) {
  return { ok, json: async () => body } as Response;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation((input: RequestInfo | URL) =>
    String(input).endsWith('/reply') ? response({ reply: null }) : response(),
  );
});

test('loads through the guarded API and reports only the visible-page count', async () => {
  render(<Page />);
  expect(await screen.findByText('合成問い合わせ')).toBeVisible();
  expect(screen.getByText('このページに1件の新着問い合わせ')).toBeVisible();
  expect(mockFetch).toHaveBeenCalledWith('/api/admin/inquiries?status=open', expect.objectContaining({
    cache: 'no-store',
    signal: expect.any(AbortSignal),
  }));
});

test.each([true, false])('受理照合は本文を送らずreconcileだけを実行する（成功=%s）', async (accepted) => {
  const operationId = '44444444-4444-4444-8444-444444444444';
  const providerMessageId = '55555555-5555-4555-8555-555555555555';
  let sentAt: string | null = null;
  mockFetch.mockImplementation((input: RequestInfo | URL, options?: RequestInit) => {
    if (!String(input).endsWith('/reply')) return response();
    if (options?.method === 'POST') {
      expect(JSON.parse(String(options.body))).toEqual({ action: 'reconcile', operationId, providerMessageId });
      if (accepted) sentAt = '2026-01-01T00:00:00Z';
      return response({ ok: accepted }, accepted);
    }
    return response({ reply: { operationId, body: '合成予約本文', sentAt, retryable: false, recoveryAvailable: true } });
  });
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  const input = await screen.findByLabelText('送信サービスのメールID（管理者が受理記録から取得）');
  const button = screen.getByRole('button', { name: '受理記録を照合（メールは再送しません）' });
  expect(button).toBeDisabled();
  fireEvent.change(input, { target: { value: providerMessageId } });
  fireEvent.click(button);
  expect(await screen.findByText(accepted
    ? '送信サービスの受理記録を照合しました。メールの再送はしていません。受信箱への到着は別確認です'
    : '受理記録を確定できません。未確定のまま保持し、メールは再送していません')).toBeVisible();
  expect(mockFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

test('paginates with the opaque timestamp cursor and preserves existing rows', async () => {
  const cursor = { id, createdAt: row.created_at };
  mockFetch.mockResolvedValueOnce(response({ contacts: [row], nextCursor: cursor }))
    .mockResolvedValueOnce(response({ contacts: [{ ...row, id: '22222222-2222-4222-8222-222222222222', name: '次の問い合わせ' }], nextCursor: null }));
  render(<Page />);
  expect(await screen.findByText('合成問い合わせ')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }));
  expect(await screen.findByText('次の問い合わせ')).toBeVisible();
  const [url] = mockFetch.mock.calls[1];
  expect(JSON.parse(new URL(url, 'http://localhost').searchParams.get('cursor')!)).toEqual(cursor);
  expect(screen.getByText('合成問い合わせ')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'さらに読み込む' })).not.toBeInTheDocument();
});

test.each(['http', 'shape', 'reject'])('%s failure is visible and retry can recover', async mode => {
  if (mode === 'http') mockFetch.mockResolvedValueOnce(response({}, false));
  if (mode === 'shape') mockFetch.mockResolvedValueOnce(response({}));
  if (mode === 'reject') mockFetch.mockRejectedValueOnce(new Error('network'));
  render(<Page />);
  expect(await screen.findByRole('alert')).toHaveTextContent('問い合わせの読み込みに失敗しました');
  expect(screen.queryByText('問い合わせがありません')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '再試行' }));
  expect(await screen.findByText('合成問い合わせ')).toBeVisible();
});

test('権限不足を通信エラーと区別し、運営管理者でのログインを案内する', async () => {
  mockFetch.mockResolvedValueOnce({ ...response({}, false), status: 403 });
  render(<Page />);
  expect(await screen.findByRole('alert')).toHaveTextContent('このアカウントでは運営宛の問い合わせを閲覧できません');
  expect(screen.getByRole('alert')).toHaveTextContent('運営管理者のアカウントでログイン');
  expect(screen.queryByText(/通信状況/)).not.toBeInTheDocument();
  expect(screen.queryByText('合成問い合わせ')).not.toBeInTheDocument();
});

test('未認証ならログイン画面を案内する', async () => {
  mockFetch.mockResolvedValueOnce({ ...response({}, false), status: 401 });
  render(<Page />);
  expect(await screen.findByRole('alert')).toHaveTextContent('ログインが必要です');
  expect(screen.getByRole('link', { name: 'ログイン画面へ' })).toHaveAttribute('href', '/auth/login?redirect=%2Fadmin%2Finquiries');
});

test('追加取得時に権限を失った場合は表示済みの問い合わせを隠す', async () => {
  mockFetch.mockResolvedValueOnce(response({ contacts: [row], nextCursor: { id, createdAt: row.created_at } }))
    .mockResolvedValueOnce({ ...response({}, false), status: 403 });
  render(<Page />);
  expect(await screen.findByText('合成問い合わせ')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('このアカウントでは運営宛の問い合わせを閲覧できません');
  expect(screen.queryByText('合成問い合わせ')).not.toBeInTheDocument();
});

test('status filter refetches without stale results; failed pagination keeps retry control', async () => {
  render(<Page />);
  expect(await screen.findByText('合成問い合わせ')).toBeVisible();
  mockFetch.mockResolvedValueOnce(response({ contacts: [row], nextCursor: { id, createdAt: row.created_at } }))
    .mockRejectedValueOnce(new Error('network'));
  fireEvent.click(screen.getByRole('button', { name: 'すべて' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  expect(mockFetch.mock.calls[1][0]).toBe('/api/admin/inquiries?status=all');
  expect(await screen.findByRole('button', { name: 'さらに読み込む' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }));
  expect(await screen.findByText('続きの読み込みに失敗しました。再試行してください')).toBeVisible();
  expect(screen.getByText('合成問い合わせ')).toBeVisible();
  expect(screen.getByRole('button', { name: 'さらに読み込む' })).toBeEnabled();
});

test('ignores an older pagination response after a newer filter request completes', async () => {
  const openCursor = { id, createdAt: row.created_at };
  const filteredCursor = { id: '22222222-2222-4222-8222-222222222222', createdAt: row.created_at };
  const oldPage = deferred<Response>();
  const filteredPage = deferred<Response>();
  const finalPage = deferred<Response>();
  mockFetch.mockResolvedValueOnce(response({ contacts: [row], nextCursor: openCursor }));
  mockFetch.mockReturnValueOnce(oldPage.promise);
  mockFetch.mockReturnValueOnce(filteredPage.promise);
  mockFetch.mockReturnValueOnce(finalPage.promise);

  render(<Page />);
  expect(await screen.findByText('合成問い合わせ')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  const oldPageSignal = mockFetch.mock.calls[1][1].signal as AbortSignal;

  fireEvent.click(screen.getByRole('button', { name: 'すべて' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
  expect(oldPageSignal.aborted).toBe(true);
  filteredPage.resolve(response({
    contacts: [{ ...row, id: filteredCursor.id, name: '新しいフィルター結果', ticket_status: 'closed' }],
    nextCursor: filteredCursor,
  }));
  expect(await screen.findByText('新しいフィルター結果')).toBeVisible();

  oldPage.resolve(response({
    contacts: [{ ...row, id: '33333333-3333-4333-8333-333333333333', name: '古いページ結果' }],
    nextCursor: { id: '33333333-3333-4333-8333-333333333333', createdAt: row.created_at },
  }));
  await waitFor(() => expect(screen.queryByText('古いページ結果')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(4));
  const [nextUrl] = mockFetch.mock.calls[3];
  expect(JSON.parse(new URL(nextUrl, 'http://localhost').searchParams.get('cursor')!)).toEqual(filteredCursor);
  await act(async () => {
    finalPage.resolve(response({ contacts: [], nextCursor: null }));
    await finalPage.promise;
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'さらに読み込む' })).not.toBeInTheDocument());
});

test('a ticket mutation refreshes the latest filter instead of its stale captured filter', async () => {
  const closedRow = { ...row, id: '22222222-2222-4222-8222-222222222222', name: 'クローズ済み問い合わせ', ticket_status: 'closed' };
  const pendingPatch = deferred<Response>();
  const firstClosedList = deferred<Response>();
  let closedListCalls = 0;
  mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/reply')) return Promise.resolve(response({ reply: null }));
    if (init?.method === 'PATCH') return pendingPatch.promise;
    if (url.includes('status=closed')) {
      closedListCalls += 1;
      return closedListCalls === 1
        ? firstClosedList.promise
        : Promise.resolve(response({ contacts: [closedRow], nextCursor: null }));
    }
    return Promise.resolve(response({ contacts: [row], nextCursor: null }));
  });

  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  fireEvent.click(within(screen.getByRole('group', { name: '対応状況' })).getByRole('button', { name: '解決済み' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'クローズ' })[0]); // 上の絞り込みタブ（下の対応状況にも同名のボタンがある）
  await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(
    '/api/admin/inquiries?status=closed', expect.any(Object),
  ));

  // The mutation callback began before the filter changed. Its completion
  // must not issue a request with the old `open` filter.
  await act(async () => {
    pendingPatch.resolve(response({ ok: true }));
    await pendingPatch.promise;
  });
  // 監査 A339 以降、更新成功後に一覧を読み直さない。古いフィルタでの読み直しも当然起きない。
  const listUrls = mockFetch.mock.calls.filter(([, init]) => init?.method !== 'PATCH').map(([url]) => url);
  expect(listUrls.filter((url) => url === '/api/admin/inquiries?status=open')).toHaveLength(1);
  expect(listUrls.filter((url) => url === '/api/admin/inquiries?status=closed')).toHaveLength(1);

  await act(async () => {
    firstClosedList.resolve(response({ contacts: [closedRow], nextCursor: null }));
    await firstClosedList.promise;
  });
  await waitFor(() => expect(screen.getByText('クローズ済み問い合わせ')).toBeVisible());
  expect(closedListCalls).toBe(1);
});

test('a ticket mutation completing after unmount does not start a new PII list request', async () => {
  const pendingPatch = deferred<Response>();
  mockFetch.mockImplementation((_input: RequestInfo | URL, init?: RequestInit) =>
    String(_input).endsWith('/reply')
      ? Promise.resolve(response({ reply: null }))
      : init?.method === 'PATCH' ? pendingPatch.promise : Promise.resolve(response()),
  );

  const view = render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  fireEvent.click(within(screen.getByRole('group', { name: '対応状況' })).getByRole('button', { name: '解決済み' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
  view.unmount();

  await act(async () => {
    pendingPatch.resolve(response({ ok: true }));
    await pendingPatch.promise;
  });
  expect(mockFetch).toHaveBeenCalledTimes(3);
});

test('reload後に未確定の返信を復元し、同じoperation IDで再試行する', async () => {
  const pending = {
    operationId: '44444444-4444-4444-4444-444444444444',
    body: '保存済みの合成返信',
    sentAt: null,
    retryable: true,
  };
  let sent = false;
  mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/reply') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      expect(payload).toEqual({ body: pending.body, operationId: pending.operationId });
      sent = true;
      return Promise.resolve(response({ ok: true, alreadySent: false, warning: null }));
    }
    if (url.endsWith('/reply')) return Promise.resolve(response({
      reply: sent ? { ...pending, sentAt: '2026-09-27T00:00:00.000Z', retryable: false } : pending,
    }));
    return Promise.resolve(response());
  });

  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  const textarea = await screen.findByLabelText('合成問い合わせ 様に返信');
  await waitFor(() => expect(textarea).toHaveValue(pending.body));
  expect(textarea).toBeDisabled();
  const send = screen.getByRole('button', { name: '返信を送信' });
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(await screen.findByText('前回の返信（送信記録あり）')).toBeVisible();
  expect(mockFetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
});

test('返信状態取得に失敗した場合は送信操作を無効にする', async () => {
  mockFetch.mockImplementation((input: RequestInfo | URL) =>
    String(input).endsWith('/reply') ? response({ error: 'unknown' }, false) : response(),
  );
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  expect(await screen.findByRole('alert')).toHaveTextContent('送信状況を確認できません');
  expect(screen.getByRole('button', { name: '返信を送信' })).toBeDisabled();
});

test('予約前の失敗後に空の状態を再確認したら下書き編集ロックを解除する', async () => {
  jest.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('44444444-4444-4444-8444-444444444444');
  mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/reply') && init?.method === 'POST') {
      return Promise.resolve(response({ error: 'rate limited' }, false));
    }
    return Promise.resolve(String(input).endsWith('/reply') ? response({ reply: null }) : response());
  });

  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  const textarea = await screen.findByLabelText('合成問い合わせ 様に返信');
  fireEvent.change(textarea, { target: { value: '送信前の下書き' } });
  fireEvent.click(screen.getByRole('button', { name: '返信を送信' }));

  await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(
    `/api/admin/inquiries/${id}/reply`,
    expect.objectContaining({ method: 'POST' }),
  ));
  await waitFor(() => expect(textarea).toBeEnabled());
  expect(textarea).toHaveValue('送信前の下書き');
});

test.each([
  ['成功', true, null],
  ['拒否', false, '送信サービスの冪等保持期間（24時間）が過ぎるまで未送信として確定できません'],
  ['拒否（本文なし）', false, undefined],
] as const)('未送信の確定は確認チェック後だけ abandon を送り、本文を送らない（%s）', async (_label, accepted, error) => {
  const operationId = '44444444-4444-4444-8444-444444444444';
  let abandoned = false;
  mockFetch.mockImplementation((input: RequestInfo | URL, options?: RequestInit) => {
    if (!String(input).endsWith('/reply')) return response();
    if (options?.method === 'POST') {
      expect(JSON.parse(String(options.body))).toEqual({ action: 'abandon', operationId, confirmNotDelivered: true });
      if (accepted) abandoned = true;
      return response(accepted ? { ok: true, alreadyAbandoned: false } : (error === undefined ? null : { error }), accepted);
    }
    return response({ reply: abandoned ? null : {
      operationId, body: '合成予約本文', sentAt: null, retryable: false, recoveryAvailable: true, abandonable: true,
    } });
  });
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  const button = await screen.findByRole('button', { name: '未送信として確定（メールは送りません）' });
  expect(screen.getByText(operationId)).toBeVisible();
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByLabelText('送信サービスのログに該当メールが無いことを確認しました'));
  fireEvent.click(button);
  expect(await screen.findByText(accepted
    ? '未送信として確定しました。メールは送っていません。必要なら新しい返信として送信してください'
    : error ?? '未送信として確定できませんでした。送信状況を再読み込みしてください')).toBeVisible();
  expect(mockFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
  if (accepted) {
    await waitFor(() => expect(screen.queryByText('送信結果が未確定の返信があります')).not.toBeInTheDocument());
    expect(screen.getByLabelText('合成問い合わせ 様に返信')).toBeEnabled();
  } else {
    expect(screen.getByLabelText('送信サービスのログに該当メールが無いことを確認しました')).not.toBeChecked();
  }
});

test('24時間前の未確定返信には確定操作を出さない', async () => {
  mockFetch.mockImplementation((input: RequestInfo | URL) => String(input).endsWith('/reply')
    ? response({ reply: { operationId: '44444444-4444-4444-8444-444444444444', body: '合成予約本文', sentAt: null,
      retryable: true, recoveryAvailable: true, abandonable: false } })
    : response());
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  expect(await screen.findByText('送信結果が未確定の返信があります')).toBeVisible();
  expect(screen.queryByRole('button', { name: '未送信として確定（メールは送りません）' })).not.toBeInTheDocument();
});

test('確定要求の通信例外は結果不明として扱い、送信もしない', async () => {
  const operationId = '44444444-4444-4444-8444-444444444444';
  mockFetch.mockImplementation((input: RequestInfo | URL, options?: RequestInit) => {
    if (!String(input).endsWith('/reply')) return response();
    if (options?.method === 'POST') return Promise.reject(new Error('network'));
    return response({ reply: { operationId, body: '合成予約本文', sentAt: null, retryable: false, abandonable: true } });
  });
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  fireEvent.click(await screen.findByLabelText('送信サービスのログに該当メールが無いことを確認しました'));
  fireEvent.click(screen.getByRole('button', { name: '未送信として確定（メールは送りません）' }));
  expect(await screen.findByText('確定結果を確認できません。送信状況を再読み込みしてください')).toBeVisible();
});

// 監査 A339: 更新成功後に1ページ目から読み直さない（追加読み込み・展開中の行を消さない）。
test('a successful ticket update keeps the loaded rows and updates only that row', async () => {
  mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/reply')) return Promise.resolve(response({ reply: null }));
    if (init?.method === 'PATCH') return Promise.resolve(response({ ok: true }));
    return Promise.resolve(response({ contacts: [row], nextCursor: null }));
  });
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  fireEvent.click(within(screen.getByRole('group', { name: '対応状況' })).getByRole('button', { name: '解決済み' }));
  await screen.findByText('更新しました');
  const listCalls = mockFetch.mock.calls.filter(([url, init]) => !String(url).endsWith('/reply') && init?.method !== 'PATCH');
  expect(listCalls).toHaveLength(1);
  expect(screen.getByText('合成問い合わせ')).toBeVisible();
  expect(within(screen.getByRole('group', { name: '対応状況' })).getByRole('button', { name: '✓ 解決済み' })).toHaveAttribute('aria-pressed', 'true');
});

test('対応状況は見出し付きのボタンの列で、今の状態が分かり、押すとその状態で保存する', async () => {
  mockFetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url.endsWith('/reply')) return Promise.resolve(response({ reply: null }));
    if (init?.method === 'PATCH') return Promise.resolve(response({ ok: true }));
    return Promise.resolve(response({ contacts: [row], nextCursor: null }));
  });
  render(<Page />);
  fireEvent.click(await screen.findByText('合成問い合わせ'));
  const group = screen.getByRole('group', { name: '対応状況' });
  const current = within(group).getByRole('button', { pressed: true });
  expect(current).toHaveTextContent('✓ 新着');
  expect(current).toBeDisabled();
  // 今の状態は主色の塗りつぶしで、ほかのボタン（白地）と見分けられる
  expect(current.className).toContain('bg-[var(--primary)]');
  expect(current.className).toContain('text-white');
  expect(within(group).getByRole('button', { name: '対応中' }).className).toContain('bg-white');
  expect(screen.getByText(/やり取りが終わったら「解決済み」を押してください/)).toBeVisible();
  fireEvent.click(within(group).getByRole('button', { name: '対応中' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(
    expect.stringMatching(/\/api\/admin\/inquiries\/[^/]+$/),
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ ticket_status: 'in_progress' }) }),
  ));
  await screen.findByText('更新しました');
  fireEvent.change(screen.getByRole('combobox', { name: '優先度' }), { target: { value: 'high' } });
  await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(
    expect.stringMatching(/\/api\/admin\/inquiries\/[^/]+$/),
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ priority: 'high' }) }),
  ));
});

describe('Slack テスト通知', () => {
  const slackCalls = () => mockFetch.mock.calls.filter(([url]) => String(url) === '/api/admin/inquiries/slack-test');
  function withSlack(result: () => Promise<Response>) {
    mockFetch.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/admin/inquiries/slack-test') return result();
      return Promise.resolve(url.endsWith('/reply') ? response({ reply: null }) : response());
    });
  }

  test('押すと POST で送り、成功を知らせる（送信中は二重に送らない）', async () => {
    const pending = deferred<Response>();
    withSlack(() => pending.promise);
    render(<Page />);
    await screen.findByText('合成問い合わせ');
    const button = screen.getByRole('button', { name: 'Slackにテスト通知' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(slackCalls()).toHaveLength(1);
    expect(slackCalls()[0][1]).toEqual({ method: 'POST', cache: 'no-store' });
    await act(async () => { pending.resolve({ ok: true, status: 200 } as Response); });
    expect(await screen.findByText(/テスト通知を送りました/)).toBeVisible();
  });

  test.each([
    [429, /10分に3回まで/],
    [502, /テスト通知を送れませんでした$/],
  ])('HTTP %i は失敗を知らせる', async (status, message) => {
    withSlack(async () => ({ ok: false, status }) as Response);
    render(<Page />);
    await screen.findByText('合成問い合わせ');
    fireEvent.click(screen.getByRole('button', { name: 'Slackにテスト通知' }));
    expect(await screen.findByText(message)).toBeVisible();
  });

  test('通信エラーも知らせる', async () => {
    withSlack(async () => { throw new Error('offline'); });
    render(<Page />);
    await screen.findByText('合成問い合わせ');
    fireEvent.click(screen.getByRole('button', { name: 'Slackにテスト通知' }));
    expect(await screen.findByText(/通信状況を確認してください/)).toBeVisible();
  });

  test('結果が届く前に画面を離れたら何もしない', async () => {
    const pending = deferred<Response>();
    withSlack(() => pending.promise);
    const { unmount } = render(<Page />);
    await screen.findByText('合成問い合わせ');
    fireEvent.click(screen.getByRole('button', { name: 'Slackにテスト通知' }));
    unmount();
    await act(async () => { pending.resolve({ ok: true, status: 200 } as Response); });
    expect(slackCalls()).toHaveLength(1);
  });

  test('通信エラーが画面を離れた後に届いても何もしない', async () => {
    const pending = deferred<Response>();
    withSlack(() => pending.promise.then(() => { throw new Error('offline'); }));
    const { unmount } = render(<Page />);
    await screen.findByText('合成問い合わせ');
    fireEvent.click(screen.getByRole('button', { name: 'Slackにテスト通知' }));
    unmount();
    await act(async () => { pending.resolve({ ok: true, status: 200 } as Response); });
    expect(slackCalls()).toHaveLength(1);
  });
});

describe('受付番号のリンク（?id=）で開いたとき', () => {
  beforeEach(() => { window.history.replaceState(null, '', `/admin/inquiries?id=${id}`); });
  afterEach(() => { window.history.replaceState(null, '', '/'); });

  test('その1件だけを読み、手で開いたときと同じく返信履歴も1回だけ読む（Codex 指摘 SLACK-12）', async () => {
    render(<Page />);
    expect(await screen.findByText('合成問い合わせ')).toBeVisible();
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(`/api/admin/inquiries/${id}/reply`, expect.anything()));
    expect(mockFetch).toHaveBeenCalledWith(`/api/admin/inquiries?status=all&id=${id}`, expect.anything());
    expect(mockFetch.mock.calls.filter(([url]) => String(url).endsWith('/reply'))).toHaveLength(1);
  });

  test('「すべての問い合わせを表示」で、未対応だけでなく全件の一覧に戻る（Codex 指摘 SLACK-16）', async () => {
    render(<Page />);
    expect(await screen.findByText('合成問い合わせ')).toBeVisible();
    mockFetch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'すべての問い合わせを表示' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/api/admin/inquiries?status=all', expect.anything()));
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes('status=open'))).toBe(false);
    expect(window.location.search).toBe('');
    expect(screen.getByRole('button', { name: 'すべて' })).toHaveClass('bg-sky-500');
  });

  test('「すべて」を選んだ後で受付番号を外しても、全件を読み直す', async () => {
    render(<Page />);
    expect(await screen.findByText('合成問い合わせ')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'すべて' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith(`/api/admin/inquiries?status=all&id=${id}`, expect.anything()));
    mockFetch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'すべての問い合わせを表示' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/api/admin/inquiries?status=all', expect.anything()));
  });

  test('セッション切れのとき、ログイン後にその1件へ戻れる（Codex 指摘 SLACK-13）', async () => {
    mockFetch.mockImplementation((input: RequestInfo | URL) =>
      String(input).endsWith('/reply') ? response({ reply: null }) : Promise.resolve({ ...response({}, false), status: 401 }));
    render(<Page />);
    expect(await screen.findByRole('alert')).toHaveTextContent('ログインが必要です');
    expect(screen.getByRole('link', { name: 'ログイン画面へ' })).toHaveAttribute('href', `/auth/login?redirect=${encodeURIComponent(`/admin/inquiries?id=${id}`)}`);
  });
});
