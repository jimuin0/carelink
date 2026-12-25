/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
import type Anthropic from '@anthropic-ai/sdk';

type Lib = typeof import('../claude-model');
let lib: Lib;
const list = jest.fn();
const create = jest.fn();
const client = { models: { list }, messages: { create } } as unknown as Anthropic;
const request = { max_tokens: 10, messages: [{ role: 'user' as const, content: '合成' }] };
const model = (id: string, created_at: string, extra: object = {}) => ({ id, created_at, type: 'model', ...extra });
const rejected = (status: unknown) => Object.assign(new Error('synthetic private text'), { status });
let warn: jest.SpyInstance;

beforeEach(async () => {
  jest.resetAllMocks(); jest.resetModules();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  lib = await import('../claude-model');
  create.mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] });
});
afterEach(() => { warn.mockRestore(); jest.useRealTimers(); });

test('公開日が最新の正式版 Sonnet を選び、試験版・派生版・他系列・現役でないもの・日付の無いものは選ばない', async () => {
  list.mockResolvedValue({ data: [
    model('claude-sonnet-5-6', '2026-11-20T00:00:00Z'),
    model('claude-sonnet-6', '2027-02-01T00:00:00Z', { lifecycle: 'active' }),
    model('claude-sonnet-5-7-20270101', '2027-01-01T00:00:00Z'),
    model('claude-sonnet-7-preview', '2027-05-01T00:00:00Z'),
    model('claude-sonnet-7-fast', '2027-05-01T00:00:00Z'),
    model('claude-opus-7', '2027-05-01T00:00:00Z'),
    model('claude-sonnet-8', '2027-06-01T00:00:00Z', { lifecycle: 'deprecated' }),
    model('claude-sonnet-9', 'unknown'),
  ] });
  await expect(lib.newestSonnet(client)).resolves.toBe('claude-sonnet-6');
  expect(list).toHaveBeenCalledWith({ limit: 1000 }, expect.objectContaining({ timeout: 2000, maxRetries: 0 }));
});

test('一覧は1時間だけ保持し、過ぎたら読み直す', async () => {
  jest.useFakeTimers();
  list.mockResolvedValueOnce({ data: [model('claude-sonnet-6', '2027-02-01T00:00:00Z')] })
    .mockResolvedValueOnce({ data: [model('claude-sonnet-6-1', '2027-03-01T00:00:00Z')] });
  await lib.newestSonnet(client);
  jest.setSystemTime(Date.now() + 59 * 60_000);
  await expect(lib.newestSonnet(client)).resolves.toBe('claude-sonnet-6');
  expect(list).toHaveBeenCalledTimes(1);
  jest.setSystemTime(Date.now() + 60_000);
  await expect(lib.newestSonnet(client)).resolves.toBe('claude-sonnet-6-1');
});

test('一覧を読めないときは予備で続け、1分間は読み直さず、選んだ後の失敗では最後のモデルを使う', async () => {
  jest.useFakeTimers();
  list.mockRejectedValueOnce(new Error('synthetic outage'))
    .mockResolvedValueOnce({ data: [model('claude-sonnet-6', '2027-02-01T00:00:00Z')] })
    .mockRejectedValueOnce(new Error('synthetic outage'));
  await expect(lib.newestSonnet(client)).resolves.toBe(lib.FALLBACK_CLAUDE_MODEL);
  await lib.newestSonnet(client);
  expect(list).toHaveBeenCalledTimes(1);
  jest.setSystemTime(Date.now() + 60_000);
  await expect(lib.newestSonnet(client)).resolves.toBe('claude-sonnet-6');
  jest.setSystemTime(Date.now() + 60 * 60_000);
  await expect(lib.newestSonnet(client)).resolves.toBe('claude-sonnet-6');
  expect(list).toHaveBeenCalledTimes(3);
});

test('正式版の Sonnet が一覧に無ければ予備を使う', async () => {
  list.mockResolvedValue({ data: [] });
  await expect(lib.newestSonnet(client)).resolves.toBe(lib.FALLBACK_CLAUDE_MODEL);
});

test.each([400, 403, 404])('新しいモデルが %i で受け付けないときは予備で1回だけ送り直し、以後は予備を使う', async status => {
  list.mockResolvedValue({ data: [model('claude-sonnet-6', '2027-02-01T00:00:00Z')] });
  create.mockRejectedValueOnce(rejected(status));
  await expect(lib.createClaudeMessage(client, request)).resolves.toMatchObject({ model: lib.FALLBACK_CLAUDE_MODEL });
  await lib.createClaudeMessage(client, request);
  expect(create.mock.calls.map(call => call[0].model)).toEqual(['claude-sonnet-6', lib.FALLBACK_CLAUDE_MODEL, lib.FALLBACK_CLAUDE_MODEL]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private');
});

test('予備でも受け付けられない（入力が原因の）400 では、選んだモデルを変えない', async () => {
  list.mockResolvedValue({ data: [model('claude-sonnet-6', '2027-02-01T00:00:00Z')] });
  create.mockRejectedValue(rejected(400));
  await expect(lib.createClaudeMessage(client, request)).rejects.toThrow('synthetic');
  expect(create).toHaveBeenCalledTimes(2);
  await expect(lib.newestSonnet(client)).resolves.toBe('claude-sonnet-6');
});

test.each([429, 500, undefined])('受け付け済みかもしれない失敗（%s）は送り直さない', async status => {
  list.mockResolvedValue({ data: [model('claude-sonnet-6', '2027-02-01T00:00:00Z')] });
  create.mockRejectedValue(rejected(status));
  await expect(lib.createClaudeMessage(client, request)).rejects.toThrow('synthetic');
  expect(create).toHaveBeenCalledTimes(1);
});

test('原因が空の失敗も、そのまま失敗として返す', async () => {
  list.mockResolvedValue({ data: [model('claude-sonnet-6', '2027-02-01T00:00:00Z')] });
  create.mockRejectedValue(null);
  await expect(lib.createClaudeMessage(client, request)).rejects.toBeNull();
});

test('予備のモデル自身が受け付けないときは送り直さない', async () => {
  list.mockRejectedValue(new Error('synthetic outage'));
  create.mockRejectedValue(rejected(400));
  await expect(lib.createClaudeMessage(client, request)).rejects.toThrow('synthetic');
  expect(create).toHaveBeenCalledTimes(1);
});

test('固定したモデルは一覧を読まずに使い、廃止されていれば予備に切り替える', async () => {
  const signal = new AbortController().signal;
  await expect(lib.createClaudeMessage(client, request, { pinned: 'claude-sonnet-5-5', signal })).resolves.toMatchObject({ model: 'claude-sonnet-5-5' });
  expect(create).toHaveBeenCalledWith({ ...request, model: 'claude-sonnet-5-5' }, { signal });
  create.mockRejectedValueOnce(rejected(404));
  await expect(lib.createClaudeMessage(client, request, { pinned: 'claude-old' })).resolves.toMatchObject({ model: lib.FALLBACK_CLAUDE_MODEL });
  expect(list).not.toHaveBeenCalled();
});

test('答えは最後の text ブロックで、text が無ければ空文字', () => {
  const reply = (content: object[]) => lib.claudeReplyText({ stop_reason: 'end_turn', content } as unknown as Anthropic.Message);
  expect(reply([{ type: 'thinking', thinking: '' }, { type: 'text', text: '前' }, { type: 'text', text: '答え' }])).toBe('答え');
  expect(reply([{ type: 'thinking', thinking: '' }])).toBe('');
});

test.each(['max_tokens', 'refusal', 'schema_enforcement_failed', undefined])('stop_reason %s の答えは使わない', stop_reason => {
  expect(() => lib.claudeReplyText({ stop_reason, content: [{ type: 'text', text: '途中' }] } as unknown as Anthropic.Message)).toThrow();
});
