// Post one line about the production deploy to Slack. A failed notification is only
// logged: it must not hide the deploy result it is reporting.
// 配信の結果は対応不要の記録なので、通知専用チャンネルではプロジェクトの親投稿のスレッドへ入れる（slack-thread.mjs）。
import { postToProjectThread } from './slack-thread.mjs';

const token = process.env.SLACK_BOT_TOKEN;
const channel = process.env.SLACK_DEFAULT_CHANNEL;
const text = process.argv.slice(2).join(' ');

if (!token || !channel || !text) {
  console.warn('Slack 通知を送れない（トークン・チャンネル・本文のいずれかが無い）');
} else {
  try {
    const body = await postToProjectThread({ token, channel, text });
    if (!body.ok) console.warn(`Slack 通知に失敗: ${body.error}`);
  } catch (error) {
    console.warn(`Slack 通知に失敗: ${error.message}`);
  }
}
