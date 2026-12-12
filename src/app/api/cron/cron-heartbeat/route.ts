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
import { logCronRun, cronError } from '@/lib/cron-logger';
import { alertWarning } from '@/lib/alert';
import { getStaleCronJobs } from '@/lib/cron-heartbeat';
import { summarizeDependencyError } from '@/lib/err';
import { createServiceRoleClient } from '@/lib/supabase-server';
import { isInquiryBacklogReportTime, reportInquiryBacklog, claimInquiryBacklogReport } from '@/lib/inquiry-backlog';
import { deliverOperatorNotices, enqueueOperatorReports, type DeliveryResult, type ReportResult } from '@/lib/operator-notice-outbox';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DeadlineExceeded, withDeadline } from '@/lib/deadline';

/** DB の読み書き1つの上限。応答が来なくても後ろの確認と記録を続ける（Codex 指摘 ON-18） */
const STEP_TIMEOUT_MS = 15_000;

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SELF = 'cron-heartbeat';

export async function GET(request: Request) {
  const cronAuthError = checkCronAuth(request);
  if (cronAuthError) return cronAuthError;

  const startedAt = new Date();
  try {
    // 自身は他ジョブの停止判定から除外する。cron-heartbeat 自身の停止・GitHub Actions の全停止は
    // /api/health の cron probe が heartbeat の鮮度を直接見て degraded 報告する（監視系の自己監視）。
    const { stale, missing = [], queryErrors } = await withDeadline(getStaleCronJobs(startedAt.getTime(), { excludeName: SELF }), STEP_TIMEOUT_MS, 'stale-jobs')
      // 応答が来なければ判定失敗として扱い、後ろの通知の処理と記録は続ける（ON-18）
      .catch((e: unknown) => {
        if (!(e instanceof DeadlineExceeded)) throw e;
        return { stale: [], missing: [], queryErrors: ['cron 実行履歴: 応答がありませんでした'] };
      });

    // 停止疑い、または一部ジョブの判定失敗（DB エラー）があれば通報する。
    // queryErrors のみ（stale 0）でも通報するのは、DB 障害で判定が空振りしたのを無音化しないため。
    if (stale.length > 0 || missing.length > 0 || queryErrors.length > 0) {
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
    let inquiryBacklog: { unreplied: number; repliedOpen: number } | 'failed' | 'skipped' | 'already' = 'skipped';
    if (isInquiryBacklogReportTime(startedAt)) {
      try {
        const db = createServiceRoleClient();
        inquiryBacklog = await withDeadline(reportInquiryBacklog(db, startedAt, { claim: () => claimInquiryBacklogReport(db, startedAt) }), STEP_TIMEOUT_MS, 'inquiry-backlog');
      } catch (e) {
        console.error('[cron-heartbeat] inquiry backlog check failed', { errorMessage: summarizeDependencyError(e) });
        inquiryBacklog = 'failed';
      }
    }
    // 運営への通知（src/lib/operator-notice-outbox.ts の送信待ち）。毎回、店舗確認の書類の提出を積み、
    // 朝の回は書類の確認待ちと審査待ち（通報・自動検知・医療広告の表現）も積んでから、届いていない分を送る。
    // 2026年12月、書類の提出に誰も気づかず SOY-KUFU の2店の承認が5日止まったため。
    // 積めない・送れないときは run を error にして黙らない（送信待ちに残り、次の回が送り直す）。
    const dailyReport = isInquiryBacklogReportTime(startedAt);
    const operatorDb = createServiceRoleClient() as SupabaseClient;
    // 書類の提出と朝の報告は別の呼び出し（片方の失敗で他方が巻き戻らない・ON-02）
    let reports: ReportResult | 'failed' = 'failed';
    let dailyReports: ReportResult | 'failed' | 'skipped' = 'skipped';
    let delivery: DeliveryResult | 'failed' = 'failed';
    try {
      reports = await enqueueOperatorReports(operatorDb, startedAt, false);
    } catch (e) {
      console.error('[cron-heartbeat] operator reports failed', { errorMessage: summarizeDependencyError(e) });
    }
    if (dailyReport) {
      try {
        dailyReports = await enqueueOperatorReports(operatorDb, startedAt, true);
      } catch (e) {
        dailyReports = 'failed';
        console.error('[cron-heartbeat] operator daily reports failed', { errorMessage: summarizeDependencyError(e) });
      }
    }
    // 積めなかった回でも、既に積まれている送信待ちは送る
    try {
      delivery = await deliverOperatorNotices(operatorDb, startedAt);
    } catch (e) {
      console.error('[cron-heartbeat] operator notice delivery failed', { errorMessage: summarizeDependencyError(e) });
    }
    const operatorFailed = reports === 'failed' || dailyReports === 'failed' || delivery === 'failed' || delivery.failed > 0;
    const failed = queryErrors.length > 0 || inquiryBacklog === 'failed' || operatorFailed;

    // 記録が応答しなくても、応答は返す（記録できなかったことはログに残す）
    await withDeadline(logCronRun(SELF, failed ? 'error' : 'success', startedAt, {
      processed: stale.length + missing.length,
      ...(queryErrors.length > 0 ? { error_msg: 'cron 実行履歴を取得できず死活を判定できませんでした' }
        : inquiryBacklog === 'failed' ? { error_msg: '運営宛お問い合わせの対応漏れを確認できませんでした' }
        : reports === 'failed' || dailyReports === 'failed' ? { error_msg: '運営に知らせる出来事（書類の提出・確認待ち・審査待ち）を確認できませんでした' }
        : operatorFailed ? { error_msg: '運営への通知を送れませんでした（送信待ちに残っています）' } : {}),
      meta: { stale: stale.map((s) => s.name), missing: missing.map((s) => s.name), queryErrors, inquiryBacklog, operatorReports: reports, operatorDailyReports: dailyReports, operatorNotices: delivery },
    }), STEP_TIMEOUT_MS, 'cron-log').catch((e) => {
      console.error('[cron-heartbeat] cron log write failed', { errorMessage: summarizeDependencyError(e) });
    });
    return NextResponse.json({ stale: stale.map((s) => s.name), missing: missing.map((s) => s.name), queryErrors }, { status: queryErrors.length > 0 ? 503 : 200 });
  } catch (e) {
    console.error('[cron-heartbeat] Error:', { errorMessage: summarizeDependencyError(e) });
    return cronError(SELF, startedAt, e);
  }
}
