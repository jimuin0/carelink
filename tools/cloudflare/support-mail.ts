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

// RFC 2047：encoded-word は空白で区切られた1語として現れる。語ごとに判定し、
// 復号した結果をもう一度調べることはしない（復号後の文字に「=?」があっても正しい件名）。
// 文字コード名（RFC 2978 の token）と、任意の言語指定（RFC 2231：*ja、*ja-JP）だけを認める
const ENCODED_WORD = /^=\?([A-Za-z0-9!#$%&'+\-^_`{}~]+)(?:\*[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*)?\?([BbQq])\?([^?\s]+)\?=$/;
/** 復号できる文字コード。US-ASCII は 0x80 以上のバイトを含めば読めない語とする */
const CHARSETS = new Set(['utf-8', 'us-ascii', 'iso-8859-1', 'iso-2022-jp', 'shift_jis', 'euc-jp', 'windows-31j']);
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const Q_TEXT = /^(?:[\x21-\x3C\x3E\x40-\x7E]|=[0-9A-Fa-f]{2})+$/; // 印字可能な ASCII（= ? 空白を除く）か =XX

function decodeWord(word: string): string | null {
  if (word.length > 75) return null; // RFC 2047 の1語の上限
  const m = ENCODED_WORD.exec(word);
  if (!m) return null;
  const [, charset, enc, text] = m;
  try {
    const b = enc.toUpperCase() === 'B';
    if (b ? !BASE64.test(text) : !Q_TEXT.test(text)) return null;
    const cs = charset.toLowerCase();
    if (!CHARSETS.has(cs)) return null;
    const binary = b ? atob(text) : text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
    // base64 の末尾の使わないビットは 0 でなければならない（正規の形に戻して一致を確かめる）
    if (b && btoa(binary) !== text) return null;
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    // ISO-8859-1 は各バイトがそのまま同じ番号の文字（TextDecoder は Windows-1252 として読むので使わない）
    if (cs === 'iso-8859-1') return String.fromCharCode(...bytes);
    if (cs === 'us-ascii' && bytes.some((x) => x > 0x7f)) return null;
    return new TextDecoder(cs === 'windows-31j' ? 'shift_jis' : cs, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * RFC 2047 の件名を戻す。「=?」で始まる語が encoded-word として読めないとき
 * （読めない文字コード・壊れた符号・途中で切れた語）は null（生の表記を見せない）。
 * 隣り合う encoded-word の間の空白だけを詰め、ふつうの語の間の空白は残す。
 */
export function decodeMimeHeader(value: string): string | null {
  const parts = value.split(/([ \t\r\n]+)/);
  let out = '';
  let pendingSpace = '';
  let lastWasEncoded = false;
  for (const part of parts) {
    if (part === '') continue;
    if (/^[ \t\r\n]+$/.test(part)) { pendingSpace = part; continue; }
    if (part.startsWith('=?')) {
      const decoded = decodeWord(part);
      if (decoded === null) return null;
      out += (lastWasEncoded ? '' : pendingSpace) + decoded;
      lastWasEncoded = true;
    } else {
      out += pendingSpace + part;
      lastWasEncoded = false;
    }
    pendingSpace = '';
  }
  return out;
}

/** Slack の制御文字（< > &）を無害化し、改行を空白にする */
function slackSafe(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
}

// From は送信者が申告する欄。配送用の message.from や返信先とは区別する。
function senderAddress(headers: Headers): string {
  const raw = headers.get('from')?.trim() ?? '';
  const unknown = '（Gmailで確認）';
  if (!raw || raw.length > 4096 || /[\r\n]/.test(raw)) return unknown;
  const bracket = /^(?:"(?:[^"\\]|\\.)*"|[^"<>,;:@()]*?)\s*<([^<>]+)>$/.exec(raw);
  const address = (bracket?.[1] ?? raw).trim();
  if (address.length > 254) return unknown;
  const parts = address.split('@');
  if (parts.length !== 2) return unknown;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return unknown;
  if (!/^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+$/.test(local)) return unknown;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
    ? address : unknown;
}

export function supportMailText(message: Pick<InboundMail, 'from' | 'headers'>, now: Date): string {
  const rawSubject = message.headers.get('subject');
  const subject = rawSubject === null ? '（件名なし）' : decodeMimeHeader(rawSubject) ?? '（件名を読めませんでした）';
  const shortSubject = [...subject].length > SUBJECT_MAX ? `${[...subject].slice(0, SUBJECT_MAX - 1).join('')}…` : subject;
  const received = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(now);
  return [
    ':envelope: support@carelink-jp.com にメールが届きました',
    `差出人：${slackSafe(senderAddress(message.headers))}`,
    `件名：${slackSafe(shortSubject) || '（件名なし）'}`,
    `受信：${received}`,
    '本文と返信は運営の Gmail で確認してください。',
  ].join('\n');
}

type Attempt = { kind: 'ok' } | { kind: 'fail' } | { kind: 'retry'; afterMs?: number };
const RETRY_AFTER_MAX_MS = 30_000;

async function postOnce(env: SupportMailEnv, text: string, fetchImpl: Fetch): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel: env.SLACK_DEFAULT_CHANNEL, text, unfurl_links: false, unfurl_media: false }),
      signal: AbortSignal.timeout(10_000),
      redirect: 'manual', // 転送先へ本文を送らない（Slack 以外のホストの応答を受付と取り違えない）
    });
  } catch {
    return { kind: 'retry' }; // 送れたか分からないのは通信が切れたときだけ
  }
  if (res.status === 429) {
    // Retry-After は 0 以上の整数の秒数だけを認める（16進・指数・小数・符号は既定の待ち時間）
    const raw = (res.headers.get('retry-after') ?? '').replace(/^[ \t]+|[ \t]+$/g, ''); // HTTP の空白（SP・HTAB）だけを除く
    if (!/^\d+$/.test(raw)) return { kind: 'retry' };
    const digits = raw.replace(/^0+(?=\d)/, ''); // 先頭のゼロを除いた桁数で上限を決める（巨大な値でも数値化しない）
    return { kind: 'retry', afterMs: digits.length > 5 ? RETRY_AFTER_MAX_MS : Math.min(Number(digits) * 1000, RETRY_AFTER_MAX_MS) };
  }
  if (res.status >= 500) return { kind: 'retry' };
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { kind: 'fail' };
  if (res.status < 200 || res.status > 299) return { kind: 'fail' };
  // 受け付けた後の応答が壊れていても送り直さない（重ねて投稿しない）
  const json: unknown = await res.json().catch(() => null);
  if (typeof json !== 'object' || json === null) return { kind: 'fail' };
  const { ok, ts } = json as { ok?: unknown; ts?: unknown };
  return ok === true && typeof ts === 'string' && ts.trim() !== '' ? { kind: 'ok' } : { kind: 'fail' };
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
    if (result.kind === 'ok') return true;
    if (result.kind === 'fail' || attempt === SLACK_ATTEMPTS) break;
    await wait(result.afterMs ?? 2_000);
  }
  console.error('[support-mail] Slack notification failed; the mail was forwarded to Gmail');
  return false;
}

export async function handleSupportMail(
  message: InboundMail, env: SupportMailEnv, ctx: { waitUntil(promise: Promise<unknown>): void },
  options?: Parameters<typeof notifySupportMail>[2],
): Promise<void> {
  const receivedAt = options?.now ?? new Date(); // 受け取った時刻（転送にかかった時間を含めない）
  const forwardTo = env.SUPPORT_MAIL_FORWARD_TO?.trim();
  if (!forwardTo) throw new Error('support_mail_forward_unconfigured');
  try {
    await message.forward(forwardTo);
  } catch {
    // 元の例外は宛先などを含み得るので、外へは決まった文だけを出す
    throw new Error('support_mail_forward_failed');
  }
  ctx.waitUntil(notifySupportMail(message, env, { ...options, now: receivedAt }));
}
