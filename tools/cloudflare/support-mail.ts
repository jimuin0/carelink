// support@carelink-jp.com に届いたメールを運営の Gmail へ転送し、Slack に知らせる。
//
// 以前は Cloudflare Email Routing が support@ を Gmail へ直接転送していたため、
// 店舗からのメールの返信（掲載の相談など）は CareLink のどこも通らず、Slack に一度も
// 知らされなかった（2026-12-08 の SOY-KUFU 様の返信が3日間気づかれなかった）。
// Email Routing の宛先をこの Worker に切り替え、転送を先に済ませてから知らせる。
//
// - 転送が最優先。転送先が未設定・転送に失敗したときは例外を投げ、受け付けない
//   （差出人側へ配送失敗として返り、黙って消えない）。
// - Slack は転送の後。届かなくてもメールは Gmail に残る。一時的な失敗は数回やり直し、
//   それでも届かなければ Worker のログに残す。
// - 本文は Slack に載せない（個人情報を広げない）。差出人・件名・受信時刻だけ。

export interface InboundMail {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

export interface SupportMailEnv {
  SUPPORT_MAIL_FORWARD_TO?: string;
  SLACK_BOT_TOKEN?: string;
  SLACK_DEFAULT_CHANNEL?: string;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const SUBJECT_MAX = 120;
const SLACK_ATTEMPTS = 3;

/** RFC 2047 の encoded-word（=?charset?B/Q?...?=）を戻す。読めない文字コードは null */
export function decodeMimeHeader(value: string): string | null {
  const joined = value.replace(/\?=\s+=\?/g, '?==?');
  let failed = false;
  const decoded = joined.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_all, charset: string, enc: string, text: string) => {
    try {
      const bytes = enc.toUpperCase() === 'B'
        ? Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
        : Uint8Array.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0));
      return new TextDecoder(charset.trim().toLowerCase(), { fatal: true }).decode(bytes);
    } catch {
      failed = true;
      return '';
    }
  });
  return failed ? null : decoded;
}

/** Slack の制御文字（< > &）を無害化し、改行を空白にする */
function slackSafe(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
}

export function supportMailText(message: Pick<InboundMail, 'from' | 'headers'>, now: Date): string {
  const rawSubject = message.headers.get('subject');
  const subject = rawSubject === null ? '（件名なし）' : decodeMimeHeader(rawSubject) ?? '（件名を読めませんでした）';
  const shortSubject = [...subject].length > SUBJECT_MAX ? `${[...subject].slice(0, SUBJECT_MAX).join('')}…` : subject;
  const received = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(now);
  return [
    ':envelope: support@carelink-jp.com にメールが届きました',
    `差出人：${slackSafe(message.from)}`,
    `件名：${slackSafe(shortSubject) || '（件名なし）'}`,
    `受信：${received}`,
    '本文と返信は運営の Gmail で確認してください。',
  ].join('\n');
}

async function postOnce(env: SupportMailEnv, text: string, fetchImpl: Fetch): Promise<'ok' | 'retry' | 'fail'> {
  try {
    const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel: env.SLACK_DEFAULT_CHANNEL, text, unfurl_links: false, unfurl_media: false }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 429 || res.status >= 500) return 'retry';
    if (!res.ok) return 'fail';
    const json = (await res.json()) as { ok?: unknown; ts?: unknown };
    return json.ok === true && typeof json.ts === 'string' && json.ts.trim() !== '' ? 'ok' : 'fail';
  } catch {
    return 'retry';
  }
}

export async function notifySupportMail(
  message: Pick<InboundMail, 'from' | 'headers'>, env: SupportMailEnv,
  { fetchImpl = fetch as Fetch, now = new Date(), wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = {},
): Promise<boolean> {
  if (!env.SLACK_BOT_TOKEN || !env.SLACK_DEFAULT_CHANNEL) {
    console.error('[support-mail] Slack is not configured; the mail was forwarded but not announced');
    return false;
  }
  const text = supportMailText(message, now);
  for (let attempt = 1; attempt <= SLACK_ATTEMPTS; attempt += 1) {
    const result = await postOnce(env, text, fetchImpl);
    if (result === 'ok') return true;
    if (result === 'fail' || attempt === SLACK_ATTEMPTS) break;
    await wait(attempt * 2_000);
  }
  console.error('[support-mail] Slack notification failed; the mail was forwarded to Gmail');
  return false;
}

export async function handleSupportMail(
  message: InboundMail, env: SupportMailEnv, ctx: { waitUntil(promise: Promise<unknown>): void },
  options?: Parameters<typeof notifySupportMail>[2],
): Promise<void> {
  const forwardTo = env.SUPPORT_MAIL_FORWARD_TO?.trim();
  if (!forwardTo) throw new Error('support_mail_forward_unconfigured');
  await message.forward(forwardTo);
  ctx.waitUntil(notifySupportMail(message, env, options));
}
