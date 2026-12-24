/**
 * Tests for lib/threads.ts
 * Covers: publishThreadsText, readThreadsContainerStatus, refreshThreadsToken, buildArticlePostText
 */

type MaybeSingleResult = { data: unknown; error: unknown };

let maybeSingleResult: MaybeSingleResult = {
  data: { id: 'cred-1', access_token: 'stored-token', expires_at: '2099-01-01T00:00:00.000Z' },
  error: null,
};
let updateResult: { error: unknown } = { error: null };
let createServiceRoleClientImpl: (() => unknown) | null = null;

const mockEq = jest.fn().mockImplementation(() => Promise.resolve(updateResult));
const mockUpdate = jest.fn().mockReturnValue({ eq: mockEq });
const mockMaybeSingle = jest.fn().mockImplementation(() => Promise.resolve(maybeSingleResult));
const mockLimit = jest.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
const mockOrder = jest.fn().mockReturnValue({ limit: mockLimit });
const mockSelect = jest.fn().mockReturnValue({ order: mockOrder });
const mockFrom = jest.fn().mockReturnValue({ select: mockSelect, update: mockUpdate });

jest.mock('@/lib/supabase-server', () => ({
  createServiceRoleClient: jest.fn(() => {
    if (createServiceRoleClientImpl) return createServiceRoleClientImpl();
    return { from: mockFrom };
  }),
}));

import { publishThreadsText, readThreadsContainerStatus, refreshThreadsToken, buildArticlePostText } from '../threads';

function mockFetchSequence(responses: Array<Partial<Response> & { ok: boolean }>) {
  const fn = jest.fn();
  for (const r of responses) {
    fn.mockImplementationOnce(async () => r as Response);
  }
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

function jsonResponse(ok: boolean, status: number, body: unknown): Partial<Response> & { ok: boolean } {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

beforeEach(() => {
  process.env.THREADS_USER_ID = 'user-123';
  maybeSingleResult = {
    data: { id: 'cred-1', access_token: 'stored-token', expires_at: '2099-01-01T00:00:00.000Z' },
    error: null,
  };
  updateResult = { error: null };
  createServiceRoleClientImpl = null;
  mockFrom.mockClear();
  mockSelect.mockClear();
  mockOrder.mockClear();
  mockLimit.mockClear();
  mockMaybeSingle.mockClear();
  mockUpdate.mockClear();
  mockEq.mockClear();
});

afterEach(() => {
  delete process.env.THREADS_USER_ID;
  jest.restoreAllMocks();


});

describe('publishThreadsText', () => {
  test('skipped when THREADS_USER_ID is not set', async () => {
    delete process.env.THREADS_USER_ID;
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('skipped');
  });

  test('skipped when THREADS_USER_ID is an empty string', async () => {
    process.env.THREADS_USER_ID = '   ';
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('skipped');
  });

  test('skipped when threads_credentials has no row', async () => {
    maybeSingleResult = { data: null, error: null };
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('skipped');
  });

  test('transient (not skipped) when threads_credentials query errors', async () => {
    maybeSingleResult = { data: null, error: { message: 'boom' } };
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('transient');
  });

  test('transient when threads_credentials query throws', async () => {
    mockMaybeSingle.mockImplementationOnce(() => Promise.reject(new Error('network')));
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('transient');
  });

  test('container status read and token refresh do not proceed when credentials are unreadable', async () => {
    maybeSingleResult = { data: null, error: { message: 'boom' } };
    global.fetch = jest.fn() as unknown as typeof fetch;
    expect(await readThreadsContainerStatus('123')).toBeNull();
    expect(await refreshThreadsToken()).toEqual({ ok: false, reason: 'threads_credentials read unavailable' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('skipped when createServiceRoleClient throws (e.g. env missing)', async () => {
    createServiceRoleClientImpl = () => {
      throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
    };
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('skipped');
  });

  test('published: happy path returns postId', async () => {
    mockFetchSequence([
      jsonResponse(true, 200, { id: '123' }),
      jsonResponse(true, 200, { id: '456' }),
    ]);
    const result = await publishThreadsText('hello world');
    expect(result.outcome).toBe('published');
    expect(result.postId).toBe('456');
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const [containerUrl] = (global.fetch as jest.Mock).mock.calls[0];
    expect(String(containerUrl)).toContain('/user-123/threads?');
    expect(String(containerUrl)).toContain('media_type=TEXT');
    const [publishUrl] = (global.fetch as jest.Mock).mock.calls[1];
    expect(String(publishUrl)).toContain('/user-123/threads_publish?');
    expect(String(publishUrl)).toContain('creation_id=123');
  });

  test('permanent: container creation returns 4xx (not 429)', async () => {
    mockFetchSequence([jsonResponse(false, 401, { error: 'invalid token' })]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('permanent');
  });

  test('transient: container creation returns 429', async () => {
    mockFetchSequence([jsonResponse(false, 429, { error: 'rate limited' })]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('transient');
  });

  test('transient: container creation returns 5xx', async () => {
    mockFetchSequence([jsonResponse(false, 503, { error: 'unavailable' })]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('transient');
  });

  test('permanent: container creation ok but response has no id', async () => {
    mockFetchSequence([jsonResponse(true, 200, {})]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('permanent');
  });

  test('permanent: container creation returns 4xx and body text() itself rejects', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => {
        throw new Error('body read failed');
      },
    } as unknown as Response);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('permanent');
  });

  test('transient: container creation fetch throws', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down'));
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('transient');
  });

  test('unknown: publish step returns 4xx', async () => {
    mockFetchSequence([
      jsonResponse(true, 200, { id: '123' }),
      jsonResponse(false, 400, { error: 'bad creation_id' }),
    ]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('unknown');
  });

  test('unknown: publish step returns 5xx', async () => {
    mockFetchSequence([
      jsonResponse(true, 200, { id: '123' }),
      jsonResponse(false, 500, { error: 'oops' }),
    ]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('unknown');
  });

  test('unknown: publish step returns 4xx and body text() itself rejects', async () => {
    const fn = jest.fn();
    fn.mockImplementationOnce(async () => jsonResponse(true, 200, { id: '123' }) as Response);
    fn.mockImplementationOnce(async () => ({
      ok: false,
      status: 400,
      text: async () => {
        throw new Error('body read failed');
      },
    } as unknown as Response));
    global.fetch = fn as unknown as typeof fetch;
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('unknown');
  });

  test('unknown: publish ok but response has no id', async () => {
    mockFetchSequence([jsonResponse(true, 200, { id: '123' }), jsonResponse(true, 200, {})]);
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('unknown');
  });

  test('unknown: publish step fetch throws', async () => {
    const fn = jest.fn();
    fn.mockImplementationOnce(async () => jsonResponse(true, 200, { id: '123' }) as Response);
    fn.mockImplementationOnce(async () => {
      throw new Error('network down');
    });
    global.fetch = fn as unknown as typeof fetch;
    const result = await publishThreadsText('hello');
    expect(result.outcome).toBe('unknown');
  });
});

describe('refreshThreadsToken', () => {
  test('ok:false when threads_credentials has no row', async () => {
    maybeSingleResult = { data: null, error: null };
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
  });

  test('ok:false and does not call fetch when token already expired', async () => {
    maybeSingleResult = {
      data: { id: 'cred-1', access_token: 'old-token', expires_at: '2000-01-01T00:00:00.000Z' },
      error: null,
    };
    global.fetch = jest.fn();
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/expired/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('ok:true on success, updates DB and returns expiresAt', async () => {
    mockFetchSequence([jsonResponse(true, 200, { access_token: 'new-token', expires_in: 5184000 })]);
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(true);
    expect(result.expiresAt).toBeTruthy();
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ access_token: 'new-token' })
    );
    expect(mockEq).toHaveBeenCalledWith('id', 'cred-1');
  });

  test('ok:false when refresh endpoint returns non-ok', async () => {
    mockFetchSequence([jsonResponse(false, 401, { error: 'expired' })]);
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
  });

  test('ok:false when refresh endpoint returns non-ok and body text() itself rejects', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => {
        throw new Error('body read failed');
      },
    } as unknown as Response);
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
  });

  test('ok:false when refresh response missing access_token/expires_in', async () => {
    mockFetchSequence([jsonResponse(true, 200, {})]);
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
  });

  test('ok:false when DB update fails', async () => {
    updateResult = { error: { message: 'db down' } };
    mockFetchSequence([jsonResponse(true, 200, { access_token: 'new-token', expires_in: 5184000 })]);
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/db update failed/);
  });

  test('ok:false when fetch throws', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down'));
    const result = await refreshThreadsToken();
    expect(result.ok).toBe(false);
  });
});

// 中 A48：reason は Slack と cron_logs に載るので、上流の応答本文・例外文字列・DB のメッセージを入れない。
describe('refreshThreadsToken reason does not carry provider/DB/exception text', () => {
  test('HTTP failure keeps only the status', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400, text: async () => '{"error":"SECRET_TOKEN_DETAIL"}' } as unknown as Response);
    const result = await refreshThreadsToken();
    expect(result.reason).toBe('refresh failed: HTTP 400');
  });
  test.each([
    ['code and subcode', '{"error":{"message":"SECRET","code":190,"error_subcode":460}}', ' code=190 subcode=460'],
    ['code only', '{"error":{"message":"SECRET","code":10}}', ' code=10'],
    ['subcode only', '{"error":{"error_subcode":463}}', ' subcode=463'],
    ['string codes', '{"error":{"code":"SECRET","error_subcode":"SECRET"}}', ''],
    ['non-integer and negative codes', '{"error":{"code":1.5,"error_subcode":-1}}', ''],
    ['oversized code', '{"error":{"code":123456789012}}', ''],
    ['null error', '{"error":null}', ''],
    ['null body', 'null', ''],
    ['non-JSON body', '<html>SECRET</html>', ''],
  ])('HTTP failure adds only numeric provider codes: %s', async (_name, body, suffix) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400, text: async () => body } as unknown as Response);
    expect((await refreshThreadsToken()).reason).toBe(`refresh failed: HTTP 400${suffix}`);
  });
  test('unreadable error body keeps only the status', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400, text: async () => { throw new Error('SECRET'); } } as unknown as Response);
    expect((await refreshThreadsToken()).reason).toBe('refresh failed: HTTP 400');
  });
  test('DB failure keeps only a safe code', async () => {
    updateResult = { error: { code: '08006', message: 'PRIVATE_DB_DETAIL' } };
    mockFetchSequence([jsonResponse(true, 200, { access_token: 'new-token', expires_in: 5184000 })]);
    expect((await refreshThreadsToken()).reason).toBe('db update failed: 08006');
    updateResult = { error: { code: 'not a code; PRIVATE', message: 'PRIVATE_DB_DETAIL' } };
    mockFetchSequence([jsonResponse(true, 200, { access_token: 'new-token', expires_in: 5184000 })]);
    expect((await refreshThreadsToken()).reason).toBe('db update failed: unknown');
  });
  test('exception keeps only the error kind', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('fetch failed https://graph.threads.net/?access_token=SECRET'));
    expect((await refreshThreadsToken()).reason).toBe('refresh error: TypeError');
    global.fetch = jest.fn().mockRejectedValue('SECRET_STRING');
    expect((await refreshThreadsToken()).reason).toBe('refresh error: unknown');
  });
});

describe('buildArticlePostText', () => {
  // Threads の重み付け（BMP=1 / BMP外=UTF-8バイト数）で数え直すヘルパー。
  // 公式ドキュメントの "emojis count as UTF-8 bytes" に合わせる。
  const threadsWeight = (text: string) => {
    let total = 0;
    for (const ch of text) {
      const cp = ch.codePointAt(0) as number;
      total += cp > 0xffff ? Buffer.byteLength(ch, 'utf8') : 1;
    }
    return total;
  };

  it('絵文字だらけのタイトルでも Threads の数え方で500を超えない', () => {
    // 🔴 .length（UTF-16 コード単位）で数えると絵文字は2だが、Threads は UTF-8
    //   バイト（4）で課金する。.length のままだと過小評価して上限を超える。
    const title = '😀'.repeat(400);
    const url = 'https://carelink-jp.com/blog/a';
    const text = buildArticlePostText(title, url);
    expect(threadsWeight(text)).toBeLessThanOrEqual(500);
    expect(text.endsWith(url)).toBe(true);
  });

  it('切り詰めてもサロゲートペアを分断しない（文字化けを公開投稿に出さない）', () => {
    // 実測: '記事タイトル😀です'.slice(0, 7) === '記事タイトル\ud83d'（孤立サロゲート）
    const url = 'https://carelink-jp.com/blog/b';
    for (let n = 1; n <= 200; n++) {
      const text = buildArticlePostText('あ😀'.repeat(n), url);
      // 孤立した上位／下位サロゲートが1つも残っていないこと
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text)).toBe(false);
      expect(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)).toBe(false);
      expect(threadsWeight(text)).toBeLessThanOrEqual(500);
    }
  });

  const URL = 'https://carelink-jp.com/blog/example-article';

  test('short title fits without truncation', () => {
    const text = buildArticlePostText('短いタイトル', URL);
    expect(text).toBe(`短いタイトル\n\n${URL}`);
    expect(text.length).toBeLessThanOrEqual(500);
  });

  test('long title is truncated with ellipsis and URL is preserved in full', () => {
    const longTitle = 'あ'.repeat(600);
    const text = buildArticlePostText(longTitle, URL);
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text.endsWith(URL)).toBe(true);
    expect(text).toContain('…');
  });

  test('result never exceeds 500 characters for a wide range of title lengths', () => {
    for (const len of [0, 1, 10, 50, 100, 400, 499, 500, 501, 600, 2000]) {
      const title = 'あ'.repeat(len);
      const text = buildArticlePostText(title, URL);
      expect(text.length).toBeLessThanOrEqual(500);
      expect(text.endsWith(URL)).toBe(true);
    }
  });

  test('extremely long URL alone (no room for title/separator) returns URL only', () => {
    const hugeUrl = 'https://carelink-jp.com/' + 'a'.repeat(500);
    const text = buildArticlePostText('タイトル', hugeUrl);
    expect(text).toBe(hugeUrl);
  });

  test('URL fills exactly up to the point where only the separator has no room', () => {
    // budgetForTitleAndSeparator > 0 だが budgetForTitle <= 0 になる境界を作る。
    const url = 'x'.repeat(499); // budgetForTitleAndSeparator = 1, budgetForTitle = 1-2 = -1
    const text = buildArticlePostText('タイトル', url);
    expect(text).toBe(url);
  });

  test('empty title returns separator + URL when it fits', () => {
    const text = buildArticlePostText('', URL);
    expect(text).toBe(`\n\n${URL}`);
  });
});


describe('durable publication boundary and read-only reconciliation',()=>{
  test('durable start callback must settle successfully before public POST', async () => {
    mockFetchSequence([jsonResponse(true,200,{id:'123'}),jsonResponse(true,200,{id:'456'})]);
    const beforePublish=jest.fn(async()=>{expect(global.fetch).toHaveBeenCalledTimes(1);});
    expect((await publishThreadsText('hello',{beforePublish})).postId).toBe('456');
    expect(beforePublish).toHaveBeenCalledWith('123');
    expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain('auto_publish=false');
  });
  test('start marker uncertainty prevents public POST', async () => {
    mockFetchSequence([jsonResponse(true,200,{id:'123'})]);
    const result=await publishThreadsText('hello',{beforePublish:async()=>{throw new Error('lost DB reply');}});
    expect(result.outcome).toBe('transient');expect(global.fetch).toHaveBeenCalledTimes(1);
  });
  test.each(['FINISHED','PUBLISHED','IN_PROGRESS','ERROR','EXPIRED'])('container reconciliation reads %s without POST',async status=>{
    mockFetchSequence([jsonResponse(true,200,{id:'123',status})]);
    expect(await readThreadsContainerStatus('123')).toBe(status);
    expect((global.fetch as jest.Mock).mock.calls[0][1].method).toBe('GET');expect(global.fetch).toHaveBeenCalledTimes(1);
  });
  test('mismatched container/read failure remains unknown',async()=>{
    mockFetchSequence([jsonResponse(true,200,{id:'999',status:'PUBLISHED'})]);expect(await readThreadsContainerStatus('123')).toBeNull();
    global.fetch=jest.fn().mockRejectedValue(new Error('private token'));expect(await readThreadsContainerStatus('123')).toBeNull();
  });
});


describe('read-only reconciliation refuses unavailable evidence', () => {
  test('invalid creation ID performs no credential/provider request', async () => {
    global.fetch = jest.fn(); expect(await readThreadsContainerStatus('not-an-id')).toBeNull();
    expect(mockFrom).not.toHaveBeenCalled(); expect(global.fetch).not.toHaveBeenCalled();
  });
  test('absent credential never attempts a provider GET or a new POST', async () => {
    maybeSingleResult = { data: null, error: null }; global.fetch = jest.fn();
    expect(await readThreadsContainerStatus('123')).toBeNull(); expect(global.fetch).not.toHaveBeenCalled();
  });
  test('provider HTTP failure remains unconfirmed without another publication', async () => {
    const fetch = mockFetchSequence([jsonResponse(false, 503, { id:'123', status:'PUBLISHED' })]);
    expect(await readThreadsContainerStatus('123')).toBeNull(); expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].method).toBe('GET'); expect(mockUpdate).not.toHaveBeenCalled();
  });
});
