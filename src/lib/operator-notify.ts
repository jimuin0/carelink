import { sendOperatorNotification } from '@/lib/email';
import { withDeadline } from '@/lib/deadline';
import { actionsBlock, headerBlock, linkButtonElement, plainTextBlock, postToSlack } from '@/lib/slack';

/**
 * 運営に対応を求める出来事の通知の共通の入口（2026年12月12日 新設）。
 *
 * 【なぜ】店舗が掲載確認の書類を出しても運営に何も届かず、SOY-KUFU の2店の承認が5日止まった。
 * 運営が動く必要のある出来事は Slack とメールの両方に出す（片方が止まっても気づけるように）。
 *
 * 🔴 個人情報（氏名・メール・電話・書類の中身）は載せない。店舗名・件数・受付番号・管理画面の場所だけ。
 * 送信はどちらも失敗しても例外を投げない（呼び出し元の応答を壊さない）。結果は戻り値で返す。
 */
export type OperatorNotice = {
  /** 1行の見出し。Slack の見出しとメールの件名に使う */
  title: string;
  /** 項目（ラベルと値）。Slack では書式を解釈させない平文で出す（店舗名などに「*」があってもそのまま見える） */
  lines: { label: string; value: string }[];
  /** 管理画面のパス（先頭は /admin/）。運営が中身を確かめられる画面が無い出来事では省く */
  adminPath?: `/admin/${string}`;
  /** 管理画面が無いときに、どこで確かめるかの一言（例：PAY.JP の管理画面） */
  whereToCheck?: string;
};

/** Slack の投稿時刻（秒.マイクロ秒）。これが無い応答は受け付けられたと確かめられない */
const SLACK_TS = /^\d{9,}\.\d{6}$/;

function baseUrl(): string {
  return (process.env.NEXT_PUBLIC_BASE_URL || 'https://carelink-jp.com').replace(/\/+$/, '');
}

export type NotifyOptions = {
  /** メールの重複を防ぐ鍵（Resend が24時間、同じ鍵の送信を1通にまとめる） */
  idempotencyKey?: string;
  /** false の経路は送らない（既に届いた経路を送り直さない・Codex 指摘 ON-01） */
  slack?: boolean;
  email?: boolean;
  /** メールの上限時間（打ち切った後に受け付けられても鍵で1通にまとまる）。Slack は打ち切らない
   * （打ち切った後に受け付けられると、届いたのに未着として再投稿するため・ON-25。Slack 側に10秒の上限がある） */
  timeoutMs?: number;
  /** Slack の上限時間。fetch が中断に応じなくても巡回が終われるようにする（ON-18）。
   * 呼び出し側は Slack 側の上限（10秒）より長く渡す（受け付け前に待つのをやめて重複を作らない・ON-25） */
  slackTimeoutMs?: number;
};

export async function notifyOperator(notice: OperatorNotice, options: NotifyOptions = {}): Promise<{ slack: boolean; email: boolean }> {
  const limit = <T,>(p: Promise<T>, label: string) => (options.timeoutMs === undefined ? p : withDeadline(p, Math.max(1, options.timeoutMs), label));
  const url = notice.adminPath ? `${baseUrl()}${notice.adminPath}` : null;
  const lines = [...notice.lines, ...(notice.whereToCheck ? [{ label: '確認する場所', value: notice.whereToCheck }] : [])];
  // 見出し・項目とも plain_text で送る（利用者が入れた値を Slack の書式として解釈させない・Codex 指摘 ON-08）
  const blocks: Record<string, unknown>[] = [
    headerBlock(notice.title),
    ...(lines.length > 0 ? [plainTextBlock(lines.map((line) => `${line.label}：${line.value}`).join('\n'))] : []),
    ...(url ? [actionsBlock([linkButtonElement('管理画面で開く', url)])] : []),
  ];
  const [slack, email] = await Promise.all([
    // text（通知の要約）も書式として解釈されるので、決まった文言だけにする
    // Slack が受け付けた印（ok が真偽値の true で、投稿の ts がある）が無ければ届いていない扱い（Codex 指摘 ON-15）
    options.slack === false ? Promise.resolve(false) : (options.slackTimeoutMs === undefined
      ? postToSlack({ text: '運営の対応が必要な出来事があります', blocks })
      : withDeadline(postToSlack({ text: '運営の対応が必要な出来事があります', blocks }), Math.max(1, options.slackTimeoutMs), 'slack'))
      .then((result) => result.ok === true && typeof result.ts === 'string' && SLACK_TS.test(result.ts), () => false),
    options.email === false ? Promise.resolve(false) : limit(sendOperatorNotification({
      subject: `【CareLink 運営】${notice.title}`,
      lines: [...lines, ...(url ? [{ label: '管理画面', value: url }] : [])],
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    }), 'email').then((ok) => ok === true, () => false),
  ]);
  return { slack, email };
}
