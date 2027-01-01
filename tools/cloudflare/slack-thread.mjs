// 通知専用チャンネル（C0A8QP9QA9F）では、このプロジェクトの親投稿「【carelink】」のスレッドへ入れる
// （2026-12-13 本人決定。親投稿は業務Botで作成済み、ts は notify-hub/docs/parents.tsv）。
// 通知専用では固定親と異なる設定なら送信しない。別チャンネルでは明示設定時だけ使う。
// 本人の対応が要る通知・ボタン付き・自前でスレッドを使う通知には使わない（チャンネル直下のまま）。
// src/lib/slack.ts の projectThreadTs と同じ規則（Render の監視・配信ワークフローは Next のコードを読めないため）。
export const SLACK_PROJECT_CHANNEL = 'C0A8QP9QA9F';
export const SLACK_PROJECT_THREAD_TS_DEFAULT = '1797150589.437229';
const RETRY_DIRECT = new Set(['thread_not_found', 'invalid_thread_ts']);

export function projectThreadTs(channel, env = process.env) {
  const configured = env.SLACK_THREAD_TS;
  const value = (configured ?? (channel === SLACK_PROJECT_CHANNEL ? SLACK_PROJECT_THREAD_TS_DEFAULT : '')).trim();
  return /^\d{1,16}\.\d{6}$/.test(value) ? value : undefined;
}

/**
 * chat.postMessage を送る。親投稿のスレッドに入れ、通知専用以外で親投稿が見つからないときは 1 回だけ直下へ送り直す。
 * 戻り値は Slack の応答本文（JSON）。通信の例外はそのまま投げる（呼び出し側の既存の扱いに任せる）。
 */
export async function postToProjectThread({ token, channel, text, env = process.env, fetchImpl = fetch, signal }) {
  const send = async (threadTs) => {
    const payload = { channel, text };
    if (threadTs) payload.thread_ts = threadTs;
    const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });
    return res.json().catch(() => ({}));
  };
  channel = channel.trim();
  const threadTs = projectThreadTs(channel, env);
  if (channel === SLACK_PROJECT_CHANNEL) {
    if (threadTs !== SLACK_PROJECT_THREAD_TS_DEFAULT) return { ok: false, error: 'invalid_thread_ts' };
    return send(threadTs);
  }
  const first = await send(threadTs);
  if (threadTs && !first.ok && RETRY_DIRECT.has(first.error)) return send(undefined);
  return first;
}
