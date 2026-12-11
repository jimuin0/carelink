import type { SupabaseClient } from '@supabase/supabase-js';
import { sendOperatorNotification } from '@/lib/email';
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

function baseUrl(): string {
  return (process.env.NEXT_PUBLIC_BASE_URL || 'https://carelink-jp.com').replace(/\/+$/, '');
}

export async function notifyOperator(notice: OperatorNotice): Promise<{ slack: boolean; email: boolean }> {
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
    postToSlack({ text: '運営の対応が必要な出来事があります', blocks }).then((result) => result.ok, () => false),
    sendOperatorNotification({
      subject: `【CareLink 運営】${notice.title}`,
      lines: [...lines, ...(url ? [{ label: '管理画面', value: url }] : [])],
    }).then((ok) => ok === true, () => false),
  ]);
  return { slack, email };
}

/** 毎朝の報告を出す回（日本時間 9:07 の死活監視）の長さ。この回の中の再実行だけを1回にまとめれば足りる */
const DAILY_REPORT_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * 毎朝の報告を同じ日に1回だけにするための確保。既存の RPC check_rate_limit を使う
 * （TRUE＝制限中・FALSE＝許可。src/lib/inquiry-backlog.ts の claimInquiryBacklogReport と同じ形）。
 *
 * 🔴 使ってよいのは、日本時間 9:07 の回の中だけで確保する毎朝の報告に限る。rate_limit_buckets は
 * 1時間より古い枠を定期的に消し、期間も整数（約24.8日）までしか受け付けないため、
 * 書類1件・イベント1件のような長期間の重複止めには使えない（Codex 指摘 ON-01）。
 * 個々の出来事は、その出来事自体の記録（PAY.JP の受信記録・死活監視の実行記録）で1回にする。
 * 確保の仕組みが壊れているときは通知を出す側に倒す（重複より取りこぼしの方が害が大きい）。
 */
export async function claimDailyOperatorReport(db: SupabaseClient, name: string, now: Date): Promise<boolean> {
  const day = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  try {
    const { data, error } = await db.rpc('check_rate_limit', { p_key: `operator-report:${name}:${day}`, p_limit: 1, p_window_ms: DAILY_REPORT_WINDOW_MS });
    if (error || typeof data !== 'boolean') return true;
    return !data;
  } catch {
    return true;
  }
}
