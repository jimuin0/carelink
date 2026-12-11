import type { SupabaseClient } from '@supabase/supabase-js';
import { sendOperatorNotification } from '@/lib/email';
import { actionsBlock, linkButtonElement, postToSlack, sectionBlock } from '@/lib/slack';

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
  /** 1行の見出し。Slack の通知文とメールの件名に使う */
  title: string;
  /** 表に並べる項目（ラベルと値）。利用者の入力をそのまま入れない */
  lines: { label: string; value: string }[];
  /** 管理画面のパス（先頭は /admin/）。ボタンとメールに載せる */
  adminPath: `/admin/${string}`;
};

function baseUrl(): string {
  return (process.env.NEXT_PUBLIC_BASE_URL || 'https://carelink-jp.com').replace(/\/+$/, '');
}

/** Slack の書式として解釈される文字を無害にする */
function escSlack(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function notifyOperator(notice: OperatorNotice): Promise<{ slack: boolean; email: boolean }> {
  const url = `${baseUrl()}${notice.adminPath}`;
  const title = escSlack(notice.title);
  const fields = notice.lines.map((line) => `*${escSlack(line.label)}*\n${escSlack(line.value)}`);
  const [slack, email] = await Promise.all([
    postToSlack({
      text: title,
      blocks: [sectionBlock(`*${title}*`, fields.length > 0 ? fields : undefined), actionsBlock([linkButtonElement('管理画面で開く', url)])],
    }).then((result) => result.ok, () => false),
    sendOperatorNotification({
      subject: `【CareLink 運営】${notice.title}`,
      lines: [...notice.lines, { label: '管理画面', value: url }],
    }).then((ok) => ok === true, () => false),
  ]);
  return { slack, email };
}

/**
 * 同じ出来事の通知を1回だけにするための確保。既存の RPC check_rate_limit を使う
 * （TRUE＝制限中・FALSE＝許可。src/lib/inquiry-backlog.ts と同じ読み方）。
 * 確保の仕組みが壊れているときは通知を出す側に倒す（重複より取りこぼしの方が害が大きい）。
 */
export async function claimOperatorNotice(db: SupabaseClient, key: string, windowMs: number): Promise<boolean> {
  try {
    const { data, error } = await db.rpc('check_rate_limit', { p_key: `operator-notice:${key}`, p_limit: 1, p_window_ms: windowMs });
    if (error || typeof data !== 'boolean') return true;
    return !data;
  } catch {
    return true;
  }
}
