import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectThreadTs, postToProjectThread, SLACK_PROJECT_THREAD_TS_DEFAULT } from './slack-thread.mjs';

const fakeFetch = (responses) => {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return { json: async () => responses.shift() ?? { ok: true } };
  };
  return { impl, calls };
};

test('既定の親投稿 ts は parents.tsv の carelink の値で、C0A8QP9QA9F 宛てだけに付く', () => {
  assert.equal(SLACK_PROJECT_THREAD_TS_DEFAULT, '1797150589.437229');
  assert.equal(projectThreadTs('C0A8QP9QA9F', {}), '1797150589.437229');
  assert.equal(projectThreadTs('C0OTHER', {}), undefined);
});

test('SLACK_THREAD_TS を設定するとその値、空文字・不正な形なら未定義', () => {
  assert.equal(projectThreadTs('C0OTHER', { SLACK_THREAD_TS: ' 1700000000.123456 ' }), '1700000000.123456');
  assert.equal(projectThreadTs('C0A8QP9QA9F', { SLACK_THREAD_TS: '' }), undefined);
  assert.equal(projectThreadTs('C0A8QP9QA9F', { SLACK_THREAD_TS: 'abc' }), undefined);
});

test('C0A8QP9QA9F 宛ては thread_ts を付けて 1 回だけ送る', async () => {
  const { impl, calls } = fakeFetch([{ ok: true }]);
  const body = await postToProjectThread({ token: 't', channel: 'C0A8QP9QA9F', text: 'x', env: {}, fetchImpl: impl });
  assert.equal(body.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://slack.com/api/chat.postMessage');
  assert.equal(calls[0].body.thread_ts, '1797150589.437229');
  assert.equal(calls[0].auth, 'Bearer t');
});

test('別チャンネル宛ては thread_ts を付けない', async () => {
  const { impl, calls } = fakeFetch([{ ok: false, error: 'thread_not_found' }]);
  await postToProjectThread({ token: 't', channel: 'C0OTHER', text: 'x', env: {}, fetchImpl: impl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.thread_ts, undefined);
});

for (const error of ['thread_not_found', 'invalid_thread_ts']) {
  test(`通知専用で ${error} でも直下へ再送しない`, async () => {
    const { impl, calls } = fakeFetch([{ ok: false, error }]);
    const result = await postToProjectThread({ token: 't', channel: 'C0A8QP9QA9F', text: 'x', env: {}, fetchImpl: impl });
    assert.deepEqual(result, { ok: false, error });
    assert.deepEqual(calls.map(c => c.body.thread_ts), [SLACK_PROJECT_THREAD_TS_DEFAULT]);
  });
  test(`別チャンネルで親投稿が無い（${error}）ときは 1 回だけ直下へ送り直す`, async () => {
    const { impl, calls } = fakeFetch([{ ok: false, error }, { ok: false, error }]);
    const body = await postToProjectThread({ token: 't', channel: 'C0OTHER', text: 'x', env: { SLACK_THREAD_TS: '1700000000.123456' }, fetchImpl: impl });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body.thread_ts, undefined);
    assert.equal(body.ok, false);
  });
}

test('スレッド以外の失敗・応答が JSON でないときは送り直さない', async () => {
  const { impl, calls } = fakeFetch([{ ok: false, error: 'channel_not_found' }]);
  await postToProjectThread({ token: 't', channel: 'C0A8QP9QA9F', text: 'x', env: {}, fetchImpl: impl });
  assert.equal(calls.length, 1);
  const bad = async () => ({ json: async () => { throw new Error('not json'); } });
  assert.deepEqual(await postToProjectThread({ token: 't', channel: 'C0A8QP9QA9F', text: 'x', env: {}, fetchImpl: bad }), {});
});

test('通知専用で空・不正・別の親なら送信しない', async () => {
  const { impl, calls } = fakeFetch([]);
  for (const value of ['', ' ', 'abc', '1700000000.123456']) {
    const result = await postToProjectThread({ token: 't', channel: ' C0A8QP9QA9F ', text: 'x', env: { SLACK_THREAD_TS: value }, fetchImpl: impl });
    assert.deepEqual(result, { ok: false, error: 'invalid_thread_ts' });
  }
  assert.equal(calls.length, 0);
});
