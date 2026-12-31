/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 *
 * Tests for src/lib/slack.ts (Phase 7a)
 * - chat.postMessage を Bearer token 付きで叩く
 * - SLACK_BOT_TOKEN / SLACK_DEFAULT_CHANNEL 未設定時の安全な失敗
 * - thread_ts / blocks / username / icon_emoji の透過
 * - Block Kit ヘルパー（section / button / actions / header）
 * - 失敗時 throw しない（fire-and-forget 安全）
 */

// Phase 7c: postToSlackWithThreadGrouping は supabase RPC を呼ぶ
// テストでは RPC 戻り値を差し替えて挙動を検証する
const mockRpc = jest.fn();
jest.mock('@/lib/supabase-server', () => ({
  createServiceRoleClient: () => ({ rpc: mockRpc }),
}));

import {
  postToSlack,
  postToSlackWithThreadGrouping,
  projectThreadTs,
  SLACK_PROJECT_THREAD_TS_DEFAULT,
  sectionBlock,
  headerBlock,
  plainTextBlock,
  buttonElement,
  linkButtonElement,
  actionsBlock,
  contextBlock,
} from '../slack';

describe('postToSlack', () => {
  let originalFetch: typeof fetch;
  let mockFetch: jest.Mock;
  const ORIGINAL_TOKEN = process.env.SLACK_BOT_TOKEN;
  const ORIGINAL_CHANNEL = process.env.SLACK_DEFAULT_CHANNEL;

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, ts: '1234.5678', channel: 'C0TESTCHAN' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = mockFetch as unknown as typeof fetch;
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-token';
    process.env.SLACK_DEFAULT_CHANNEL = 'C0TESTCHAN';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (ORIGINAL_TOKEN === undefined) delete process.env.SLACK_BOT_TOKEN;
    else process.env.SLACK_BOT_TOKEN = ORIGINAL_TOKEN;
    if (ORIGINAL_CHANNEL === undefined) delete process.env.SLACK_DEFAULT_CHANNEL;
    else process.env.SLACK_DEFAULT_CHANNEL = ORIGINAL_CHANNEL;
  });

  test('テキスト投稿が chat.postMessage を呼ぶ', async () => {
    const res = await postToSlack({ text: 'hello' });
    expect(res.ok).toBe(true);
    expect(res.ts).toBe('1234.5678');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://slack.com/api/chat.postMessage',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer xoxb-test-token',
          'Content-Type': 'application/json; charset=utf-8',
        }),
      })
    );
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.channel).toBe('C0TESTCHAN');
    expect(body.text).toBe('hello');
  });

  test('明示したリンクと画像のプレビュー設定を Slack に渡す', async () => {
    await postToSlack({ text: 'https://example.invalid', unfurl_links: false, unfurl_media: false });
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.unfurl_links).toBe(false);
    expect(body.unfurl_media).toBe(false);
  });

  test.each([
    ['公開閲覧専用の Preview（service role なし）は送らない', 'preview', undefined, false],
    ['service role を持つ Preview は送る', 'preview', 'isolated-preview-key', true],
    ['本番は送る', 'production', undefined, true],
  ])('%s', async (_label, environment, serviceRole, sends) => {
    const originalEnv = process.env.VERCEL_ENV;
    const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.VERCEL_ENV = environment;
    if (serviceRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRole;
    try {
      const res = await postToSlack({ text: 'x' });
      expect(res.ok).toBe(sends);
      if (sends) expect(mockFetch).toHaveBeenCalledTimes(1);
      else {
        expect(res.error).toBe('preview_read_only');
        expect(mockFetch).not.toHaveBeenCalled();
      }
    } finally {
      if (originalEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = originalEnv;
      if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
    }
  });

  test('SLACK_BOT_TOKEN 未設定 → ok:false, error: not_configured', async () => {
    delete process.env.SLACK_BOT_TOKEN;
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('not_configured');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('SLACK_DEFAULT_CHANNEL 未設定 + channel 引数なし → ok:false, error: no_channel', async () => {
    delete process.env.SLACK_DEFAULT_CHANNEL;
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no_channel');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('channel 引数で env を上書きできる', async () => {
    await postToSlack({ text: 'hi', channel: 'C0OVERRIDE' });
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.channel).toBe('C0OVERRIDE');
  });

  test('text/blocks 両方未指定 → ok:false, error: empty_payload', async () => {
    const res = await postToSlack({});
    expect(res.ok).toBe(false);
    expect(res.error).toBe('empty_payload');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('blocks を渡すと body に含まれる', async () => {
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: 'b' } }];
    await postToSlack({ text: 'fallback', blocks });
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.blocks).toEqual(blocks);
    expect(body.text).toBe('fallback');
  });

  test('thread_ts / reply_broadcast / username / icon_emoji を透過', async () => {
    await postToSlack({
      text: 'reply',
      thread_ts: '999.111',
      reply_broadcast: true,
      username: 'Alert Bot',
      icon_emoji: ':warning:',
    });
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.thread_ts).toBe('999.111');
    expect(body.reply_broadcast).toBe(true);
    expect(body.username).toBe('Alert Bot');
    expect(body.icon_emoji).toBe(':warning:');
  });

  test('Slack API が ok:false 応答 → result.error にコードを格納', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('channel_not_found');
  });

  test.each([['文字列の false', 'false'], ['文字列の true', 'true'], ['数値の 1', 1]])('ok が真偽値でない（%s）応答は失敗にする', async (_l, ok) => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok, ts: '1.2' }), { headers: { 'Content-Type': 'application/json' } }));
    expect((await postToSlack({ text: 'x' })).ok).toBe(false);
  });

  test('HTTP エラーレスポンス → result.error に http_<status>', async () => {
    mockFetch.mockResolvedValueOnce(new Response('', { status: 500 }));
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('http_500');
  });

  test.each([
    ['3', { ok: false, error: 'http_429', retryAfterSec: 3 }],
    [null, { ok: false, error: 'http_429' }],
    ['abc', { ok: false, error: 'http_429' }],
    ['0', { ok: false, error: 'http_429' }],
  ])('HTTP 429（Retry-After=%s）→ 待ち秒数が読めるときだけ retryAfterSec を返す', async (retryAfter, expected) => {
    mockFetch.mockResolvedValueOnce(new Response('', { status: 429, headers: retryAfter === null ? {} : { 'Retry-After': retryAfter } }));
    expect(await postToSlack({ text: 'x' })).toEqual(expected);
  });

  test('fetch 自体が throw → result.ok:false で吸収（throw しない）', async () => {
    mockFetch.mockRejectedValueOnce(new Error('network down'));
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('fetch_failed');
  });

  test.each(['synthetic-private-provider-body', { message: 'synthetic-private-provider-body' }])(
    '未知のSlack応答本文を返却しない: %p', async error => {
      mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error })));
      expect(await postToSlack({ text: 'x' })).toEqual({ ok: false, error: 'unknown' });
    },
  );
});

describe('postToSlackWithThreadGrouping (Phase 7c)', () => {
  let originalFetch: typeof fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, ts: '999.111', channel: 'C0TESTCHAN' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = mockFetch as unknown as typeof fetch;
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-token';
    process.env.SLACK_DEFAULT_CHANNEL = 'C0TESTCHAN';
    mockRpc.mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('既存スレッド無し → 親メッセージとして post + record_incident_thread を呼ぶ', async () => {
    // get_incident_thread → 空（既存なし）
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    // record_incident_thread → 成功
    mockRpc.mockResolvedValueOnce({ data: null, error: null });

    const res = await postToSlackWithThreadGrouping({
      thread_key: 'alert:error:route=/api/profile:commit=abc1234',
      text: 'first 500',
    });

    expect(res.ok).toBe(true);
    expect(res.ts).toBe('999.111');

    // 1 回目: get_incident_thread
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'get_incident_thread', {
      p_key: 'alert:error:route=/api/profile:commit=abc1234',
    });
    // 2 回目: record_incident_thread
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'record_incident_thread', {
      p_key: 'alert:error:route=/api/profile:commit=abc1234',
      p_channel: 'C0TESTCHAN',
      p_thread_ts: '999.111',
    });

    // 親 post なので thread_ts は付かない
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.thread_ts).toBeUndefined();
  });

  test('既存スレッド有り → reply (thread_ts 付与)、record は呼ばない', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ channel: 'C0TESTCHAN', thread_ts: '555.222' }],
      error: null,
    });

    const res = await postToSlackWithThreadGrouping({
      thread_key: 'alert:error:route=/api/profile:commit=abc1234',
      text: 'second 500',
    });

    expect(res.ok).toBe(true);
    // RPC は get_incident_thread のみ（record は呼ばれない）
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('get_incident_thread', {
      p_key: 'alert:error:route=/api/profile:commit=abc1234',
    });

    // thread_ts 付き reply
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.thread_ts).toBe('555.222');
  });

  test('RPC 失敗 → 通常投稿にフォールバック', async () => {
    mockRpc.mockRejectedValueOnce(new Error('RPC down'));
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

    const res = await postToSlackWithThreadGrouping({
      thread_key: 'alert:error',
      text: 'fallback test',
    });

    expect(res.ok).toBe(true);
    expect(consoleSpy.mock.calls).toEqual([['[slack-thread] get_incident_thread failed:', 'dependency_failure']]);
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.thread_ts).toBeUndefined();
    consoleSpy.mockRestore();
  });

  test('Supabase 522 でスレッド集約不能でも、同一インスタンスの同一通知は1時間再投稿しない', async () => {
    const thread_key = 'alert:error:route=/api/cron/webhook-retry:commit=outage-dedup';
    const outage = { message: '<!DOCTYPE html><title>supabase.co | 522: Connection timed out</title>' };
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation();
    mockRpc.mockResolvedValueOnce({ data: null, error: outage });

    const first = await postToSlackWithThreadGrouping({ thread_key, text: 'first outage' });

    mockRpc.mockResolvedValueOnce({ data: null, error: outage });
    const second = await postToSlackWithThreadGrouping({ thread_key, text: 'same outage' });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    const logged = consoleSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logged).toContain('Supabase 接続障害（Cloudflare 522）');
    expect(logged).not.toContain('<!DOCTYPE html>');
    consoleSpy.mockRestore();
  });

  test('例外で返るSupabase 522も同じ抑制対象にする', async () => {
    const thread_key = 'alert:error:route=/api/cron/webhook-retry:commit=outage-throw-dedup';
    const outage = new Error('<!DOCTYPE html><title>supabase.co | 522: Connection timed out</title>');
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation();
    mockRpc.mockRejectedValue(outage);

    await postToSlackWithThreadGrouping({ thread_key, text: 'first outage' });
    await postToSlackWithThreadGrouping({ thread_key, text: 'same outage' });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    consoleSpy.mockRestore();
  });

  test('抑制期限を過ぎた通知は再び投稿する', async () => {
    jest.useFakeTimers();
    try {
      const thread_key = 'alert:error:route=/api/cron/webhook-retry:commit=outage-expired';
      const outage = { message: '<!DOCTYPE html><title>supabase.co | 522: Connection timed out</title>' };
      mockRpc.mockResolvedValue({ data: null, error: outage });

      await postToSlackWithThreadGrouping({ thread_key, text: 'first outage' });
      jest.advanceTimersByTime(60 * 60 * 1000 + 1);
      await postToSlackWithThreadGrouping({ thread_key, text: 'after expiry' });

      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test('チャンネル env 未設定 → no_channel', async () => {
    delete process.env.SLACK_DEFAULT_CHANNEL;
    const res = await postToSlackWithThreadGrouping({
      thread_key: 'x',
      text: 'no channel',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no_channel');
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('Block Kit ヘルパー', () => {
  test('headerBlock は見出し部品で出し、150 文字を超える分は切る（サロゲートペアを壊さない）', () => {
    expect(headerBlock('未完了のお問い合わせ')).toEqual({ type: 'header', text: { type: 'plain_text', text: '未完了のお問い合わせ', emoji: true } });
    const long = '😀'.repeat(151);
    const text = (headerBlock(long).text as { text: string }).text;
    expect(Array.from(text)).toHaveLength(150);
    expect(text.endsWith('…')).toBe(true);
    expect((headerBlock('あ'.repeat(150)).text as { text: string }).text).toBe('あ'.repeat(150));
  });

  test('plainTextBlock は書式を解釈させない', () => {
    expect(plainTextBlock('*a* <!channel>')).toEqual({ type: 'section', text: { type: 'plain_text', text: '*a* <!channel>', emoji: false } });
  });

  test('sectionBlock(text)', () => {
    expect(sectionBlock('hi')).toEqual({
      type: 'section',
      text: { type: 'mrkdwn', text: 'hi' },
    });
  });

  test('sectionBlock(text, fields)', () => {
    const b = sectionBlock('hi', ['*a*', '*b*']);
    expect(b.fields).toEqual([
      { type: 'mrkdwn', text: '*a*' },
      { type: 'mrkdwn', text: '*b*' },
    ]);
  });

  test('buttonElement: minimal', () => {
    expect(buttonElement('Click', 'do_thing')).toEqual({
      type: 'button',
      text: { type: 'plain_text', text: 'Click', emoji: true },
      action_id: 'do_thing',
    });
  });

  test('buttonElement: with value and style', () => {
    const b = buttonElement('Yes', 'confirm', 'payload-1', 'primary') as Record<string, unknown>;
    expect(b.value).toBe('payload-1');
    expect(b.style).toBe('primary');
  });

  test('linkButtonElement', () => {
    const b = linkButtonElement('Open', 'https://example.com') as Record<string, unknown>;
    expect(b.url).toBe('https://example.com');
    expect((b.text as { text: string }).text).toBe('Open');
  });

  test('actionsBlock', () => {
    const els = [buttonElement('A', 'a'), buttonElement('B', 'b')];
    expect(actionsBlock(els)).toEqual({ type: 'actions', elements: els });
  });

  test('contextBlock', () => {
    expect(contextBlock(['a', 'b'])).toEqual({
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: 'a' },
        { type: 'mrkdwn', text: 'b' },
      ],
    });
  });

  test('sectionBlock with empty fields array → no fields property', () => {
    const b = sectionBlock('hi', []);
    expect(b.fields).toBeUndefined();
  });
});

describe('postToSlack 追加分岐', () => {
  let originalFetch: typeof fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = jest.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-token';
    process.env.SLACK_DEFAULT_CHANNEL = 'C0TESTCHAN';
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('json.ok=false で error フィールド無し → "unknown"', async () => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: false }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('unknown');
  });

  test.each([['"false"'], ['1'], ['{}']])('json.ok が真偽値の true でなければ（%s）失敗として扱う（Codex 指摘 SLACK-06）', async (raw) => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: JSON.parse(raw), ts: '1.2' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('unknown');
  });

  test('fetch が非Errorをthrow → "fetch_failed"', async () => {
    mockFetch.mockRejectedValue('string-error');
    const res = await postToSlack({ text: 'x' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('fetch_failed');
  });
});

describe('postToSlackWithThreadGrouping 追加分岐', () => {
  let originalFetch: typeof fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, ts: '111.222', channel: 'C0RES' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = mockFetch as unknown as typeof fetch;
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-token';
    process.env.SLACK_DEFAULT_CHANNEL = 'C0TESTCHAN';
    mockRpc.mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('get_incident_thread が error 返す → フォールバックで新規 post', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'pg error' } });
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k1', text: 'msg' });
    expect(res.ok).toBe(true);
    // thread_ts つけずに新規 post される（existingTs null）
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.thread_ts).toBeUndefined();
  });

  test('get_incident_thread が 非配列を返す → 新規 post 扱い', async () => {
    mockRpc.mockResolvedValueOnce({ data: { not: 'array' }, error: null });
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k2', text: 'msg' });
    expect(res.ok).toBe(true);
  });

  test('RPC が非Errorをthrowしても本文をログへ転記しない', async () => {
    mockRpc.mockImplementationOnce(() => {
      throw 'plain-string-error';
    });
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k3', text: 'msg' });
    expect(res.ok).toBe(true);
    expect(consoleSpy.mock.calls).toEqual([['[slack-thread] get_incident_thread failed:', 'dependency_failure']]);
    consoleSpy.mockRestore();
  });

  test('postToSlack が ok:false → record_incident_thread を呼ばない', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: 'rate_limited' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k4', text: 'msg' });
    expect(res.ok).toBe(false);
    // get_incident_thread のみ、record は呼ばれない
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  test('postToSlack 成功時 channel undefined → 引数 channel をフォールバック', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, ts: '999.888' /* channel 無し */ }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k5', text: 'msg' });
    expect(res.ok).toBe(true);
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'record_incident_thread', {
      p_key: 'k5',
      p_channel: 'C0TESTCHAN', // fallback to env channel
      p_thread_ts: '999.888',
    });
  });

  test('record_incident_thread が throw しても致命ではない', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    mockRpc.mockRejectedValueOnce(new Error('record failed'));
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k6', text: 'msg' });
    expect(res.ok).toBe(true);
    expect(consoleSpy.mock.calls).toEqual([['[slack-thread] record_incident_thread failed:', 'dependency_failure']]);
    consoleSpy.mockRestore();
  });

  test('record_incident_thread がerrorを返す場合も本文を出さず失敗を記録する', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'synthetic-private-record-body' } });
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await postToSlackWithThreadGrouping({ thread_key: 'record-error-result', text: 'msg' });
      expect(result.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(log.mock.calls).toEqual([['[slack-thread] record_incident_thread failed:', 'dependency_failure']]);
    } finally { log.mockRestore(); }
  });

  test('record_incident_thread が 非Error throw でも吸収', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    mockRpc.mockImplementationOnce(() => {
      throw 'plain-record-error';
    });
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await postToSlackWithThreadGrouping({ thread_key: 'k7', text: 'msg' });
    expect(res.ok).toBe(true);
    consoleSpy.mockRestore();
  });
});

// Branch coverage: line 66 — opts.text が falsy の場合 body.text を設定しない（false 分岐）
describe('postToSlack blocks-only (text なし)', () => {
  let originalFetch: typeof fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, ts: '1.1' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = mockFetch as unknown as typeof fetch;
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-token';
    process.env.SLACK_DEFAULT_CHANNEL = 'C0TESTCHAN';
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('blocks のみ渡すと body.text が含まれない（line 66 false 分岐）', async () => {
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: 'block-only' } }];
    const res = await postToSlack({ blocks });
    expect(res.ok).toBe(true);
    const body = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.text).toBeUndefined();
    expect(body.blocks).toEqual(blocks);
  });
});

// 2026-12-13 本人決定：通知専用チャンネル C0A8QP9QA9F ではプロジェクトの親投稿のスレッドへ入れる。
describe('postToSlack projectThread（親投稿のスレッド）', () => {
  let originalFetch: typeof fetch;
  let mockFetch: jest.Mock;
  const ORIGINAL = { token: process.env.SLACK_BOT_TOKEN, channel: process.env.SLACK_DEFAULT_CHANNEL, ts: process.env.SLACK_THREAD_TS };
  const ok = () => new Response(JSON.stringify({ ok: true, ts: '1.000001', channel: 'C0A8QP9QA9F' }));
  const fail = (error: string) => new Response(JSON.stringify({ ok: false, error }));
  const bodyOf = (i: number) => JSON.parse((mockFetch.mock.calls[i]![1] as RequestInit).body as string);

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = jest.fn().mockImplementation(async () => ok());
    global.fetch = mockFetch as unknown as typeof fetch;
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-token';
    process.env.SLACK_DEFAULT_CHANNEL = 'C0A8QP9QA9F';
    delete process.env.SLACK_THREAD_TS;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    for (const [key, value] of [['SLACK_BOT_TOKEN', ORIGINAL.token], ['SLACK_DEFAULT_CHANNEL', ORIGINAL.channel], ['SLACK_THREAD_TS', ORIGINAL.ts]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  test('障害通知は固定親へ1件だけ返信する', async () => {
    await postToSlackWithThreadGrouping({ thread_key: 'fixed-alert', text: 'x' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).thread_ts).toBe('1797150589.437229');
    expect(bodyOf(0).reply_broadcast).not.toBe(true);
  });
  test.each(['', '1700000000.123456'])('障害の親設定不一致では送信しない %s', async value => {
    process.env.SLACK_THREAD_TS = value;
    const result = await postToSlackWithThreadGrouping({ thread_key: 'fixed-invalid', text: 'x' });
    expect(result.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  test('障害通知の固定親が消えても直下へ再送しない', async () => {
    mockFetch.mockImplementation(async () => fail('thread_not_found'));
    const result = await postToSlackWithThreadGrouping({ thread_key: 'fixed-missing', text: 'x' });
    expect(result.ok).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).thread_ts).toBe('1797150589.437229');
  });

  test('既定の親投稿 ts は notify-hub の parents.tsv の carelink の値', () => {
    expect(SLACK_PROJECT_THREAD_TS_DEFAULT).toBe('1797150589.437229');
  });

  test('C0A8QP9QA9F 宛て＋projectThread なら既定の thread_ts を付ける', async () => {
    const res = await postToSlack({ text: 'x', projectThread: true });
    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).thread_ts).toBe('1797150589.437229');
  });

  test('projectThread が無い通知（本人対応・ボタン付き）は thread_ts を付けない', async () => {
    await postToSlack({ text: 'x' });
    expect(bodyOf(0).thread_ts).toBeUndefined();
  });

  test('別チャンネル宛ては SLACK_THREAD_TS が無ければ付けない', async () => {
    await postToSlack({ channel: 'C0OTHER', text: 'x', projectThread: true });
    expect(bodyOf(0).thread_ts).toBeUndefined();
  });

  test('SLACK_THREAD_TS を設定するとその値を使い、空文字なら直下', async () => {
    process.env.SLACK_THREAD_TS = ' 1700000000.123456 ';
    await postToSlack({ channel: 'C0OTHER', text: 'x', projectThread: true });
    expect(bodyOf(0).thread_ts).toBe('1700000000.123456');
    process.env.SLACK_THREAD_TS = '';
    await postToSlack({ text: 'x', projectThread: true });
    expect(bodyOf(1).thread_ts).toBeUndefined();
    process.env.SLACK_THREAD_TS = 'not-a-ts';
    expect(projectThreadTs('C0A8QP9QA9F')).toBeUndefined();
  });

  test('明示した thread_ts は projectThread より優先し、失敗しても送り直さない', async () => {
    mockFetch.mockImplementation(async () => fail('thread_not_found'));
    const res = await postToSlack({ text: 'x', thread_ts: '1.000002', projectThread: true });
    expect(res).toEqual({ ok: false, error: 'thread_not_found' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).thread_ts).toBe('1.000002');
  });

  test.each(['thread_not_found', 'invalid_thread_ts'])('親投稿が無い（%s）ときは 1 回だけ直下へ送り直す', async (error) => {
    mockFetch.mockImplementationOnce(async () => fail(error));
    const res = await postToSlack({ text: 'x', projectThread: true });
    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(bodyOf(0).thread_ts).toBe('1797150589.437229');
    expect(bodyOf(1).thread_ts).toBeUndefined();
  });

  test('送り直しは 1 回だけ（2 回目も失敗ならその結果を返す）', async () => {
    mockFetch.mockImplementation(async () => fail('thread_not_found'));
    const res = await postToSlack({ text: 'x', projectThread: true });
    expect(res).toEqual({ ok: false, error: 'thread_not_found' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test('スレッド以外の失敗では送り直さない', async () => {
    mockFetch.mockImplementation(async () => fail('channel_not_found'));
    const res = await postToSlack({ text: 'x', projectThread: true });
    expect(res).toEqual({ ok: false, error: 'channel_not_found' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
