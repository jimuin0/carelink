// 通知失敗をGitHub上で検知する。配信の成否・切り戻しとは独立して判定する。
import { pathToFileURL } from 'node:url';
import { postToProjectThread, projectThreadTs } from './slack-thread.mjs';

export async function notify({ env = process.env, text, fetchImpl = fetch, signal, log = console }) {
  const token = env.SLACK_BOT_TOKEN;
  const channel = env.SLACK_DEFAULT_CHANNEL;
  const fail = code => {
    log.error('::error title=Slack delivery::Slack 通知に失敗: ' + code);
    return 1;
  };
  if (!token?.trim() || !channel?.trim() || !text?.trim()) return fail('missing_configuration');
  try {
    const expected = projectThreadTs(channel, env);
    const response = await postToProjectThread({
      token, channel, text, env, fetchImpl, signal: signal ?? AbortSignal.timeout(10000),
    });
    if (response?.ok !== true) {
      const code = response?.error;
      return fail(typeof code === 'string' && /^[a-z_]{1,60}$/.test(code) ? code : 'invalid_response');
    }
    if (typeof response.ts !== 'string' || !/^\d{1,16}\.\d{6}$/.test(response.ts)) return fail('missing_receipt');
    if (/^[CGD][A-Z0-9]+$/.test(channel) && response.channel !== channel) return fail('channel_unconfirmed');
    if (expected && response.message?.thread_ts !== expected) return fail('thread_unconfirmed');
    log.info(expected ? 'Slack スレッドへの投稿を確認しました。' : 'Slack 投稿を確認しました。');
    return 0;
  } catch {
    return fail('transport_error');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await notify({ text: process.argv.slice(2).join(' ') });
}
