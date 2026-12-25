/**
 * @jest-environment node
 *
 * Tests for POST /api/slack/interactions (Phase 7b)
 *  - 署名検証なしリクエストは 401
 *  - 改ざんされた署名は 401
 *  - 正しい署名 + actions あり → 200 ack
 *  - payload 欠落 → 400
 *  - 未知の action_id → 200 ack（無視）
 */

import { createHmac } from 'crypto';

const mockRunAfterResponse = jest.fn((t: () => PromiseLike<unknown>) => Promise.resolve(t()).then(() => undefined));
jest.mock('@/lib/after-response', () => ({ runAfterResponse: (t: () => PromiseLike<unknown>) => mockRunAfterResponse(t) }));
const mockResolve = jest.fn();
jest.mock('@/lib/inquiry-slack-actions', () => ({ INQUIRY_RESOLVE_ACTION_ID: 'inquiry_resolve', resolveInquiryFromSlack: (...a: unknown[]) => mockResolve(...a), notifyResolveFailure: (...a: unknown[]) => mockFailure(...a) }));
jest.mock('@/lib/supabase-server', () => ({ createServiceRoleClient: () => 'service-db' }));
const mockFailure = jest.fn(async () => undefined);
const mockAlertCaught = jest.fn();
jest.mock('@/lib/alert', () => ({ alertCaughtError: (...a: unknown[]) => mockAlertCaught(...a) }));
import { POST } from '../route';

const SECRET = 'test-signing-secret';

function makeSignedRequest(body: string, opts: { ts?: string; sig?: string } = {}): Request {
  const ts = opts.ts ?? String(Math.floor(Date.now() / 1000));
  const sig =
    opts.sig ??
    'v0=' + createHmac('sha256', SECRET).update(`v0:${ts}:${body}`).digest('hex');
  return new Request('http://localhost/api/slack/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-slack-signature': sig,
      'x-slack-request-timestamp': ts,
    },
    body,
  });
}

beforeEach(() => {
  process.env.SLACK_SIGNING_SECRET = SECRET;
});

afterAll(() => {
  delete process.env.SLACK_SIGNING_SECRET;
});

describe('POST /api/slack/interactions', () => {
  // webhook は署名検証だけが本人性の根拠。署名鍵の未設定で素通りする退行を止める（fail-closed）。
  test.each([['未設定', undefined], ['空文字', '']])('SLACK_SIGNING_SECRET %s → 署名が付いていても 401 no_signing_secret', async (_label, value) => {
    if (value === undefined) delete process.env.SLACK_SIGNING_SECRET;
    else process.env.SLACK_SIGNING_SECRET = value;
    const payload = encodeURIComponent(JSON.stringify({ type: 'block_actions', actions: [{ type: 'button', action_id: 'unknown_action' }] }));
    const res = await POST(makeSignedRequest(`payload=${payload}`));
    expect(res.status).toBe(401);
    expect((await res.json()).reason).toBe('no_signing_secret');
  });

  test('署名ヘッダなし → 401', async () => {
    const req = new Request('http://localhost/api/slack/interactions', {
      method: 'POST',
      body: 'payload=%7B%7D',
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  test('改ざんされた署名 → 401 signature_mismatch', async () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const req = makeSignedRequest('payload=%7B%7D', { ts, sig: 'v0=' + 'a'.repeat(64) });
    const res = await POST(req);
    expect(res.status).toBe(401);
    const j = await res.json();
    expect(j.reason).toBe('signature_mismatch');
  });

  test('payload キー欠落 → 400', async () => {
    const req = makeSignedRequest('other=field');
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  test('payload が不正 JSON → 400', async () => {
    const body = `payload=${encodeURIComponent('not json{{{')}`;
    const req = makeSignedRequest(body);
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  test('actions なし → 200 ack（無視）', async () => {
    const body = `payload=${encodeURIComponent(JSON.stringify({ type: 'block_actions' }))}`;
    const req = makeSignedRequest(body);
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  test('未知の action_id → 200 ack（無視）', async () => {
    const payload = {
      type: 'block_actions',
      user: { id: 'U123', name: 'tester' },
      actions: [{ type: 'button', action_id: 'unknown_action_xyz', value: 'v' }],
    };
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const req = makeSignedRequest(body);
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  test('5分以上前の timestamp → 401 stale_timestamp', async () => {
    const oldTs = String(Math.floor(Date.now() / 1000) - 600);
    const body = 'payload=%7B%7D';
    const req = makeSignedRequest(body, { ts: oldTs });
    const res = await POST(req);
    expect(res.status).toBe(401);
    const j = await res.json();
    expect(j.reason).toBe('stale_timestamp');
  });

  // Branch coverage: line 86 — ACTION_HANDLERS は現在空のため if(handler) は常に false
  // → 未知 action_id は既存テストでカバー済み。true 分岐は等価変異的な dead code
  // 下記テストで false 分岐（handler=undefined → スキップ）を明示的にアサート
  test('action_id が handler マップに存在しない → if(handler) false → スキップして 200（line 86 false 分岐）', async () => {
    const payload = {
      type: 'block_actions',
      actions: [{ type: 'button', action_id: 'no_such_handler', value: 'v' }],
    };
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const req = makeSignedRequest(body);
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  test('B3-18: action_id が Object.prototype のキー（constructor）でも handler として呼ばない', async () => {
    mockRunAfterResponse.mockClear();
    {
      for (const id of ['constructor', 'toString', '__proto__']) {
        const payload = { type: 'block_actions', actions: [{ type: 'button', action_id: id, value: 'v' }] };
        const res = await POST(makeSignedRequest(`payload=${encodeURIComponent(JSON.stringify(payload))}`));
        expect(res.status).toBe(200);
      }
      expect(mockRunAfterResponse).not.toHaveBeenCalled();
    }
  });

  test('inquiry_resolve ボタン → 解決処理へ payload とボタンの値（問い合わせ id）を渡して 200', async () => {
    mockResolve.mockResolvedValueOnce('resolved');
    const body = { type: 'block_actions', user: { id: 'U1', name: 'x' }, response_url: 'https://hooks.slack.com/a', actions: [{ type: 'button', action_id: 'inquiry_resolve', value: 'abc' }] };
    const res = await POST(makeSignedRequest(`payload=${encodeURIComponent(JSON.stringify(body))}`));
    expect(res.status).toBe(200);
    await Promise.resolve();
    expect(mockResolve).toHaveBeenCalledWith('service-db', expect.objectContaining({ user: body.user, response_url: body.response_url }), 'abc');
  });

  test('解決処理が throw しても 200 ack し、Slack へ例外を通知する', async () => {
    mockResolve.mockRejectedValueOnce(new Error('boom'));
    const body = { type: 'block_actions', actions: [{ type: 'button', action_id: 'inquiry_resolve', value: 'abc' }] };
    const res = await POST(makeSignedRequest(`payload=${encodeURIComponent(JSON.stringify(body))}`));
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(mockAlertCaught).toHaveBeenCalledWith('slack-action:inquiry_resolve', expect.any(Error), '/api/slack/interactions');
    // 処理を始める前の失敗でも、押した本人に失敗を返す（Codex 指摘 SLACK-14）
    expect(mockFailure).toHaveBeenCalledWith(expect.objectContaining({ actions: body.actions }));
  });
});
