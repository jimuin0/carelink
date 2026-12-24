/**
 * cron 死活監視 heartbeat
 * GET /api/cron/cron-heartbeat（30分毎・7,37 * * * *）
 *
 * 他 cron ジョブの最新実行を cron_logs から見て、期待間隔を大きく超えて実行されていない
 * ＝スケジューラ停止/設定漏れの疑いがあるジョブを Slack に通報する。cron の「実行されて
 * 失敗」は cron-logger が通報するが「そもそも実行されない」は無音だった穴を塞ぐ。
 * 停止疑いは1本のアラートに集約して洪水を避ける。
 */

import { NextResponse } from 'next/server';
import { checkCronAuth } from '@/lib/cron-auth';
import { cronError, logCronRun } from '@/lib/cron-logger';
import { runAfterResponse } from '@/lib/after-response';
import { alertWarning } from '@/lib/alert';
import { getStaleCronJobs } from '@/lib/cron-heartbeat';
import { summarizeDependencyError } from '@/lib/err';
import { createServiceRoleClient } from '@/lib/supabase-server';
import { isInquiryBacklogReportTime, reportInquiryBacklog, claimInquiryBacklogReport } from '@/lib/inquiry-backlog';
import { deliverOperatorNotices, enqueueOperatorReports, isOperatorMorningReportDue, type DeliveryResult, type ReportKind, type ReportResult } from '@/lib/operator-notice-outbox';
import { enqueueStalledLineSupportNotices } from '@/lib/line-support-operator-notice';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DeadlineExceeded, withDeadline } from '@/lib/deadline';

/**
 * 1回の実行全体の時間の割り当て（maxDuration 60秒の内側）。各段は「残り時間 − 記録の取り置き」までしか待たず、
 * 最後の実行記録には必ず RECORD_RESERVE_MS を残す。段ごとの上限を足し合わせる作りだと、
 * 重なったときに 60秒を超えて記録に届かなかった（Codex 指摘 ON-18）。
 */
const RUN_BUDGET_MS = 50_000;
const RECORD_RESERVE_MS = 8_000;
const STEP_MAX_MS = 15_000;
/** 運営への通知の送信に必ず残す時間。前の段（実行履歴・集計）はこの分に食い込めない（取り出し5秒＋Slack 10.5秒＋印4秒＋余裕・ON-27） */
const DELIVERY_RESERVE_MS = 25_000;

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SELF = 'cron-heartbeat';

export async function GET(request: Request) {
  const cronAuthError = checkCronAuth(request);
  if (cronAuthError) return cronAuthError;

  const startedAt = new Date();
  const deadline = startedAt.getTime() + RUN_BUDGET_MS;
  /** この段で待ってよい時間（記録の取り置きを残す。尽きていれば 1ms＝すぐ打ち切り） */
  const stepMs = () => Math.max(1, Math.min(STEP_MAX_MS, deadline - RECORD_RESERVE_MS - DELIVERY_RESERVE_MS - Date.now()));
  /** 実行記録を書く。応答が来なくても、書けなくても、Slack に知らせて応答は返す */
  const record = (status: 'success' | 'error', fields: Parameters<typeof logCronRun>[3]) => {
    // error の通知は logCronRun が保存の前に登録する。保存を待ち切れなければ、残りは応答の後も続けさせ
    // （Workers が応答で処理を打ち切らない・ON-30）、保存の失敗は logCronRun 自身が知らせる（ここで重ねない・ON-26）
    const logP = logCronRun(SELF, status, startedAt, fields);
    return withDeadline(logP, Math.max(1, Math.min(RECORD_RESERVE_MS, deadline - Date.now())), 'cron-log')
      .catch((e: unknown) => {
        console.error('[cron-heartbeat] cron log write failed', { errorMessage: summarizeDependencyError(e) });
        if (e instanceof DeadlineExceeded) { runAfterResponse(() => logP.then(() => undefined, () => undefined)); return; }
        alertWarning('cron 死活監視: 実行記録を書けませんでした', { route: `/api/cron/${SELF}`, extra: { status, error_msg: summarizeDependencyError(e) } });
      });
  };
  try {
    // 運営への通知（src/lib/operator-notice-outbox.ts の送信待ち）。毎回、店舗確認の書類の提出を積み、
    // 朝の回は書類の確認待ちと審査待ち（通報・自動検知・医療広告の表現）も積んでから、届いていない分を送る。
    // 2026年12月、書類の提出に誰も気づかず SOY-KUFU の2店の承認が5日止まったため。
    // 積めない・送れないときは run を error にして黙らない（送信待ちに残り、次の回が送り直す）。
    const operatorDb = createServiceRoleClient() as SupabaseClient;
    // 書類の提出・朝の書類確認・朝の審査待ちは、それぞれ別の呼び出し（1つの失敗でほかが巻き戻らない・ON-02・22）。
    // 朝の2つは日本時間9時以降の毎回呼ぶ（その日の鍵で1回にまとまるので、9:07 に失敗しても次の回が積む）。
    const morning = isOperatorMorningReportDue(startedAt);
    const enqueue = async (kind: ReportKind): Promise<ReportResult | 'failed'> => {
      try {
        return await enqueueOperatorReports(operatorDb, startedAt, kind, stepMs());
      } catch (e) {
        console.error('[cron-heartbeat] operator reports failed', { kind, errorMessage: summarizeDependencyError(e) });
        return 'failed';
      }
    };
    // 死活判定・対応漏れの確認・3種類の積み込みは互いに独立なので同時に走らせる
    // （順に待つと遅い段が後ろの段の時間を食い、朝の報告が積めなくなる・ON-28）
    const reportsP = enqueue('submitted');
    // 途中で止まっているLINE相談（送信枠切れ・受信処理の中断など）も毎回積む
    const lineSupportP = enqueueStalledLineSupportNotices(operatorDb, startedAt, stepMs()).catch((e: unknown): 'failed' => {
      console.error('[cron-heartbeat] stalled line support check failed', { errorMessage: summarizeDependencyError(e) });
      return 'failed';
    });
    type Backlog = { unreplied: number; repliedOpen: number } | 'failed' | 'skipped' | 'already';
    const inquiryP: Promise<Backlog> = isInquiryBacklogReportTime(startedAt)
      ? (async () => {
        const db = createServiceRoleClient();
        return withDeadline(reportInquiryBacklog(db, startedAt, { claim: () => claimInquiryBacklogReport(db, startedAt) }), stepMs(), 'inquiry-backlog');
      })().catch((e: unknown): Backlog => {
        console.error('[cron-heartbeat] inquiry backlog check failed', { errorMessage: summarizeDependencyError(e) });
        return 'failed';
      })
      : Promise.resolve('skipped');
    const listingP: Promise<ReportResult | 'failed' | 'skipped'> = morning ? enqueue('listing') : Promise.resolve('skipped');
    const moderationP: Promise<ReportResult | 'failed' | 'skipped'> = morning ? enqueue('moderation') : Promise.resolve('skipped');
    // 自身は他ジョブの停止判定から除外する。cron-heartbeat 自身の停止・GitHub Actions の全停止は
    // /api/health の cron probe が heartbeat の鮮度を直接見て degraded 報告する（監視系の自己監視）。
    const { stale, missing = [], queryErrors } = await withDeadline(getStaleCronJobs(startedAt.getTime(), { excludeName: SELF }), stepMs(), 'stale-jobs')
      // 応答が来ない・読めないときは判定失敗として扱い、後ろの通知の処理と記録は続ける（ON-18）
      .catch((e: unknown) => {
        console.error('[cron-heartbeat] stale jobs check failed', { errorMessage: summarizeDependencyError(e) });
        return { stale: [], missing: [], queryErrors: [e instanceof DeadlineExceeded ? 'cron 実行履歴: 応答がありませんでした' : 'cron 実行履歴: 読めませんでした'] };
      });

    // 停止疑い、または一部ジョブの判定失敗（DB エラー）があれば通報する。
    // queryErrors のみ（stale 0）でも通報するのは、DB 障害で判定が空振りしたのを無音化しないため。
    // 判定失敗だけのときは、error の実行記録が Slack に知らせるので重ねない（ON-26）
    if (stale.length > 0 || missing.length > 0) {
      // 1本のアラートに集約（1ジョブ1通知の洪水を避ける）。route を固定キーにすることで、
      // 停止が続く間の再通報は同一 Slack スレッドへ集約される。
      const summary: string[] = [];
      if (stale.length > 0) summary.push(`停止疑い ${stale.length}件`);
      if (missing.length > 0) summary.push(`実行履歴なし ${missing.length}件`);
      if (queryErrors.length > 0) summary.push(`判定失敗 ${queryErrors.length}件`);
      const extra: Record<string, unknown> = {
        stale_jobs: stale.map((s) => s.name),
        missing_jobs: missing.map((s) => s.name),
      };
      if (stale.length > 0) {
        extra.detail = stale
          .map((s) => `• ${s.label}(${s.name}): 最終実行 ${s.ageMinutes}分前 / 閾値 ${s.thresholdMinutes}分`)
          .join('\n');
      }
      if (queryErrors.length > 0) extra.query_errors = queryErrors;
      alertWarning(`cron 死活監視: ${summary.join(' / ')}`, {
        route: `/api/cron/${SELF}`,
        extra,
      });
    }

    // 運営宛お問い合わせの対応漏れを、日本時間の朝9時台の回（9:07）だけ Slack に出す（src/lib/inquiry-backlog.ts）。
    // 死活判定とは独立した確認なので、失敗しても死活判定の結果は捨てず、run を error にして黙らない。
    // 同じ日に 2 回目が動いても通知は 1 回だけ（'already'）。
    const inquiryBacklog = await inquiryP;
    const [reports, listingReports, moderationReports, lineSupportStalled] = await Promise.all([reportsP, listingP, moderationP, lineSupportP]);
    let delivery: DeliveryResult | 'failed' = 'failed';
    // 積めなかった種類があっても、既に積まれている送信待ちは送る
    try {
      delivery = await deliverOperatorNotices(operatorDb, startedAt, undefined, Math.max(1, deadline - RECORD_RESERVE_MS - Date.now()));
    } catch (e) {
      console.error('[cron-heartbeat] operator notice delivery failed', { errorMessage: summarizeDependencyError(e) });
    }
    const reportFailed = reports === 'failed' || listingReports === 'failed' || moderationReports === 'failed';
    const operatorFailed = reportFailed || lineSupportStalled === 'failed' || delivery === 'failed' || delivery.failed > 0 || delivery.deferred === true;
    const failed = queryErrors.length > 0 || inquiryBacklog === 'failed' || operatorFailed;

    await record(failed ? 'error' : 'success', {
      processed: stale.length + missing.length,
      ...(queryErrors.length > 0 ? { error_msg: 'cron 実行履歴を取得できず死活を判定できませんでした' }
        : inquiryBacklog === 'failed' ? { error_msg: '運営宛お問い合わせの対応漏れを確認できませんでした' }
        : reportFailed ? { error_msg: '運営に知らせる出来事（書類の提出・確認待ち・審査待ち）を確認できませんでした' }
        : lineSupportStalled === 'failed' ? { error_msg: '途中で止まっているLINE相談を確認できませんでした' }
        : operatorFailed ? { error_msg: '運営への通知を送れませんでした（送信待ちに残っています）' } : {}),
      meta: { stale: stale.map((s) => s.name), missing: missing.map((s) => s.name), queryErrors, inquiryBacklog, operatorReports: reports, operatorListingReports: listingReports, operatorModerationReports: moderationReports, lineSupportStalled, operatorNotices: delivery },
    });
    return NextResponse.json({ stale: stale.map((s) => s.name), missing: missing.map((s) => s.name), queryErrors }, { status: queryErrors.length > 0 ? 503 : 200 });
  } catch (e) {
    console.error('[cron-heartbeat] Error:', { errorMessage: summarizeDependencyError(e) });
    // 記録（logCronRun）が保存の前に error を通知するので、ここでは重ねて通知しない（ON-26）。
    // 保存を待ち切れなくても通知は登録済みで、保存は応答の後も続く（ON-30）
    return cronError(SELF, startedAt, e, { waitMs: Math.max(1, Math.min(RECORD_RESERVE_MS, deadline - Date.now())) });
  }
}
