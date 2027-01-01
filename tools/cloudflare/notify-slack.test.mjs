import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { notify } from './notify-slack.mjs';

const env = { SLACK_BOT_TOKEN: 'fake-only', SLACK_DEFAULT_CHANNEL: 'C0A8QP9QA9F' };
const receipt = { ok: true, channel: env.SLACK_DEFAULT_CHANNEL, ts: '1800000000.000001',
  message: { thread_ts: '1797150589.437229' } };
async function run(responses, options = {}) {
  const logs = [], calls = [];
  const write = line => logs.push(line);
  const code = await notify({ env, text: 'test-only', log: { info: write, error: write },
    fetchImpl: async (_, init) => {
      calls.push(JSON.parse(init.body));
      const body = responses.shift();
      if (body instanceof Error) throw body;
      return { json: async () => body };
    }, ...options });
  return { code, calls, logs: logs.join(' ') };
}
test('posting is confirmed from the correct receipt only', async () => {
  const result = await run([receipt]);
  assert.equal(result.code, 0);
  assert.equal(result.calls[0].thread_ts, receipt.message.thread_ts);
  const direct = await run([{ ...receipt, message: {} }], { env: { ...env, SLACK_THREAD_TS: '' } });
  assert.equal(direct.code, 0);
});
test('account_inactive is a failure without retry', async () => {
  const r = await run([{ ok: false, error: 'account_inactive' }]);
  assert.equal(r.code, 1); assert.match(r.logs, /account_inactive/); assert.equal(r.calls.length, 1);
});
test('do not report a top-level fallback as a threaded reply', async () => {
  const r = await run([{ ok: false, error: 'thread_not_found' }, { ...receipt, message: {} }]);
  assert.equal(r.code, 1); assert.match(r.logs, /thread_unconfirmed/);
  assert.equal(r.calls.length, 2); assert.equal(r.calls[1].thread_ts, undefined);
});
test('fail closed on missing settings', async () => {
  for (const opts of [{ env: {} }, { text: ' ' }]) {
    const r = await run([], opts); assert.equal(r.code, 1); assert.equal(r.calls.length, 0);
  }
});
test('reject malformed, incomplete and mismatched receipts, logging no payload', async () => {
  for (const body of [null, { ok: true }, { ...receipt, channel: 'COTHER' },
    { ...receipt, message: { thread_ts: '1800000000.000002' } },
    { error: 'private-message\n::warning::' }, new Error('private-message')]) {
    const r = await run([body]); assert.equal(r.code, 1);
    assert.doesNotMatch(r.logs, /private-message|fake-only|test-only/);
  }
});
test('notification failure cannot trigger a rollback or skip the deploy decision', () => {
  const yml = readFileSync(new URL('../../.github/workflows/deploy-cloudflare.yml', import.meta.url), 'utf8');
  for (const id of ['slack_test_message','slack_red_ci']) {
    assert.ok(yml.includes('id: ' + id + '\n        continue-on-error: true'));
    assert.ok(yml.includes('steps.' + id + ".outcome == 'failure'"));
  }
  assert.ok(yml.indexOf('Check Slack delivery independently') > yml.indexOf('Report a failed deploy'));
  assert.ok(yml.trim().endsWith('exit 1'));
});
