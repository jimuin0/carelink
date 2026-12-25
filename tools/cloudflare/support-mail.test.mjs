import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
const source = readFileSync(new URL('./support-mail.ts', import.meta.url), 'utf8');
const m = {};
const errors = [];
runInNewContext(transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText,
  { exports: m, Headers, Response, TextDecoder, Intl, atob, btoa, AbortSignal, setTimeout, Uint8Array, String, console: { error: (x) => errors.push(x) } });
const env = { SUPPORT_MAIL_FORWARD_TO: 'ops@example.invalid', SLACK_BOT_TOKEN: 'xoxb-test', SLACK_DEFAULT_CHANNEL: 'C0TEST' };
const NOW = new Date('2026-12-08T14:06:00Z');
const mail = (subject, log = []) => ({ from: 'bounce@send.example.invalid', to: 'support@carelink-jp.com',
  headers: new Headers({ from: 'Shop <shop@example.invalid>', ...(subject === undefined ? {} : { subject }) }), forward: async (to) => { log.push(['forward', to]); } });
const slackOk = () => new Response(JSON.stringify({ ok: true, ts: '1700000000.000100' }));
const noWait = async () => {};

test('件名の MIME 表記（UTF-8 の B・Q）を戻す', () => {
  assert.equal(m.decodeMimeHeader('=?UTF-8?B?44GK5ZWP44GE5ZCI44KP44Gb?='), 'お問い合わせ');
  assert.equal(m.decodeMimeHeader('Re: =?utf-8?Q?=E6=8E=B2=E8=BC=89_?= =?utf-8?Q?=E3=81=AE=E4=BB=B6?='), 'Re: 掲載 の件');
  assert.equal(m.decodeMimeHeader('plain'), 'plain');
  assert.equal(m.decodeMimeHeader('=?x-unknown?B?AAAA?='), null);
  assert.equal(m.decodeMimeHeader('=?UTF-8*ja?B?5pel5pys6Kqe?='), '日本語');
  for (const bad of ['=?UTF-8?Q?=ZZ?=', '=?UTF-8?X?abc?=', '=?UTF-8?B?44GK', '=?UTF-8?B?!!!!?=', 'Re: =?UTF-8', '=?UTF-8?B??=', '=?UTF-8?Q??= x', '=?ISO-8859-1?Q?caf\u00e9?=', `=?UTF-8?Q?${'a'.repeat(70)}?=`, '=?US-ASCII?Q?=E9?=', '=?UTF-8*ja*other?Q?ok?=', '=?X-UNKNOWN?Q?ok?=', '=?UTF-8?B?QR==?=', '=?UTF-8?B?QUJ=?=']) assert.equal(m.decodeMimeHeader(bad), null, bad);
  assert.equal(m.decodeMimeHeader('=?UTF-8?Q?Example:_=3D=3FUTF-8=3F?='), 'Example: =?UTF-8?');
  assert.equal(m.decodeMimeHeader('Query?= =?UTF-8?Q?Updated?='), 'Query?= Updated');
  assert.equal(m.decodeMimeHeader('a  b'), 'a  b');
  assert.equal(m.decodeMimeHeader('=?UTF-8*ja-JP?Q?ok?='), 'ok');
  assert.equal(m.decodeMimeHeader('=?ISO-8859-1?Q?=80=91caf=E9?='), '\u0080\u0091caf\u00e9');
  assert.equal(m.decodeMimeHeader('=?UTF-8?B?QQ==?='), 'A');
  assert.equal(m.decodeMimeHeader('=?UTF-8?Q?A?=\u00a0=?UTF-8?Q?B?='), null); // NBSP は区切りではない
  assert.equal(m.decodeMimeHeader('=?UTF-8?Q?A?=\r\n =?UTF-8?Q?B?='), 'AB');
});

test('転送してから Slack に差出人・件名・受信時刻を知らせる（本文は載せない）', async () => {
  const log = [], waits = [];
  const fetchImpl = async (url, init) => { log.push(['slack', url, JSON.parse(init.body)]); return slackOk(); };
  await m.handleSupportMail(mail('=?UTF-8?B?44GK5ZWP44GE5ZCI44KP44Gb?=', log), env, { waitUntil: (p) => waits.push(p) }, { fetchImpl, now: NOW, wait: noWait });
  assert.equal(await waits[0], true);
  assert.deepEqual(log[0], ['forward', 'ops@example.invalid']);
  const body = log[1][2];
  assert.equal(body.channel, 'C0TEST');
  assert.match(body.text, /差出人：shop@example\.invalid/);
  assert.match(body.text, /件名：お問い合わせ/);
  assert.match(body.text, /受信：2026\/12\/08 23:06/);
});

test('転送先が無い・転送に失敗したときは受け付けず、Slack にも送らない', async () => {
  let posted = false;
  const fetchImpl = async () => { posted = true; return slackOk(); };
  await assert.rejects(m.handleSupportMail(mail('x'), { ...env, SUPPORT_MAIL_FORWARD_TO: ' ' }, { waitUntil() {} }, { fetchImpl }), /unconfigured/);
  const failing = { ...mail('x'), forward: async () => { throw new Error('rejected'); } };
  await assert.rejects(m.handleSupportMail(failing, env, { waitUntil() {} }, { fetchImpl }), (e) => e.message === 'support_mail_forward_failed');
  assert.equal(posted, false);
});

test('受信時刻は転送の前に決める', async () => {
  const log = [];
  const slow = { ...mail('x'), forward: async () => { log.push('forward'); } };
  const waits = [];
  await m.handleSupportMail(slow, env, { waitUntil: (p) => waits.push(p) }, { fetchImpl: async (_u, init) => { log.push(JSON.parse(init.body).text); return slackOk(); }, now: new Date('2026-12-08T14:06:59Z'), wait: noWait });
  await waits[0];
  assert.match(log[1], /受信：2026\/12\/08 23:06/);
});

test('一時的な失敗は3回までやり直し、届かなければログに残す', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; return calls < 3 ? new Response('', { status: 503 }) : slackOk(); };
  assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: flaky, now: NOW, wait: noWait }), true);
  calls = 0;
  const down = async () => { calls += 1; throw new Error('net'); };
  assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: down, now: NOW, wait: noWait }), false);
  assert.equal(calls, 3);
});

test('429 は Retry-After だけ待ってやり直す（上限30秒）', async () => {
  const waits = [];
  let calls = 0;
  const limited = async () => { calls += 1; return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '8' } }) : calls === 2 ? new Response('', { status: 429, headers: { 'retry-after': '999' } }) : slackOk(); };
  assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: limited, now: NOW, wait: async (ms) => { waits.push(ms); } }), true);
  assert.deepEqual(waits, [8000, 30000]);
  calls = 0; waits.length = 0;
  const zero = async () => { calls += 1; return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '0' } }) : slackOk(); };
  assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: zero, now: NOW, wait: async (ms) => { waits.push(ms); } }), true);
  assert.deepEqual(waits, [0]);
  for (const [value, expected] of [['0x10', 2000], ['1e1', 2000], ['0.5', 2000], ['+1', 2000], ['9'.repeat(309), 30000], ['000000', 0], ['000008', 8000], ['000029', 29000], ['0'.repeat(300) + '5', 5000], ['\u00a08\u00a0', 2000], [' 8\t', 8000]]) {
    calls = 0; waits.length = 0;
    const odd = async () => { calls += 1; return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': value } }) : slackOk(); };
    assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: odd, now: NOW, wait: async (ms) => { waits.push(ms); } }), true);
    assert.deepEqual(waits, [expected], value);
  }
});

test('2xx で受付を確かめられれば成功', async () => {
  for (const status of [200, 201, 202, 203, 206]) {
    const ok = async () => new Response(JSON.stringify({ ok: true, ts: '1700000000.000100' }), { status });
    assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: ok, now: NOW, wait: noWait }), true, String(status));
  }
});

test('リダイレクトは追わずに失敗にする', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    let calls = 0, init;
    const fetchImpl = async (_u, i) => { calls += 1; init = i; return new Response(null, { status, headers: { location: 'https://example.invalid/' } }); };
    assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl, now: NOW, wait: noWait }), false);
    assert.equal(calls, 1);
    assert.equal(init.redirect, 'manual');
  }
});

test('受付を確かめられない応答は失敗にし、やり直さない', async () => {
  for (const res of [new Response('', { status: 200 }), new Response('{', { status: 200 }), new Response('null', { status: 200 }), new Response(null, { status: 204 }), new Response('', { status: 403 }), new Response(JSON.stringify({ ok: 'true', ts: '1.2' })), new Response(JSON.stringify({ ok: true, ts: ' ' }))]) {
    let calls = 0;
    assert.equal(await m.notifySupportMail(mail('x'), env, { fetchImpl: async () => { calls += 1; return res; }, now: NOW, wait: noWait }), false);
    assert.equal(calls, 1);
  }
});

test('Slack が未設定なら送らずログに残す', async () => {
  const before = errors.length;
  assert.equal(await m.notifySupportMail(mail('x'), { SUPPORT_MAIL_FORWARD_TO: 'a' }, { fetchImpl: async () => slackOk() }), false);
  assert.equal(errors.length, before + 1);
});

test('件名なし・読めない件名・Slack の記号・長い件名を安全に扱う', () => {
  assert.match(m.supportMailText(mail(undefined), NOW), /件名：（件名なし）/);
  assert.match(m.supportMailText(mail('=?x-unknown?B?AAAA?='), NOW), /件名：（件名を読めませんでした）/);
  assert.match(m.supportMailText(mail('<!channel> a&b\tc'), NOW), /件名：&lt;!channel&gt; a&amp;b c/);
  const long = m.supportMailText(mail(Array.from({ length: 20 }, () => `=?UTF-8?B?${Buffer.from('あ'.repeat(10)).toString('base64')}?=`).join(' ')), NOW).split('\n')[2];
  assert.equal(long, `件名：${'あ'.repeat(119)}…`);
});

test('手動の配信も秘密値の登録を先に確かめる（転送先の未登録で配信しない）', () => {
  const deploy = readFileSync(new URL('./deploy-production.mjs', import.meta.url), 'utf8');
  const main = deploy.slice(deploy.indexOf('function main()'));
  assert.ok(main.indexOf('check-worker-secrets.mjs') > 0 && main.indexOf('check-worker-secrets.mjs') < main.indexOf("'build:vinext'"));
  const names = JSON.parse(readFileSync(new URL('./required-worker-secrets.json', import.meta.url), 'utf8')).names;
  assert.ok(names.includes('SUPPORT_MAIL_FORWARD_TO'));
});

test('配送元・返信先・表示名を除き From のアドレスだけを通知する', () => {
  for (const value of ['a+b@example.invalid', '"Alias, x@other.invalid" <a+b@example.invalid>', '=?UTF-8?B?44GC?= <a+b@example.invalid>']) {
    const msg = mail('test');
    msg.headers.set('From', value);
    msg.headers.set('Reply-To', 'x@other.invalid');
    const text = m.supportMailText(msg, NOW);
    assert.equal(text.split('\n')[1], '差出人：a+b@example.invalid');
    assert.doesNotMatch(text, /bounce|other.invalid/);
  }
});

test('From が欠落・複数・不正の場合は配送元を差出人として表示しない', () => {
  for (const value of [null, '', 'a@example.invalid, b@example.invalid', 'a@example.invalid, B <b@example.invalid>', '<!channel>', 'a..b@example.invalid', 'a@-example.invalid']) {
    const msg = mail('test');
    if (value === null) msg.headers.delete('From');
    else msg.headers.set('From', value);
    assert.equal(m.supportMailText(msg, NOW).split('\n')[1], '差出人：（Gmailで確認）');
  }
});
