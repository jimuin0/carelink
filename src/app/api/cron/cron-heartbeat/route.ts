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
import { reportStaleListingEvidence } from '@/lib/listing-evidence-backlog';
import { reportModerationBacklog } from '@/lib/moderation-backlog';
import type { SupabaseClient } from '@supabase/supabase-js';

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
    const { stale, missing = [], queryErrors } = await getStaleCronJobs(startedAt.getTime(), { excludeName: SELF });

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
        inquiryBacklog = await reportInquiryBacklog(db, startedAt, { claim: () => claimInquiryBacklogReport(db, startedAt) });
      } catch (e) {
        console.error('[cron-heartbeat] inquiry backlog check failed', { errorMessage: summarizeDependencyError(e) });
        inquiryBacklog = 'failed';
      }
    }
    // 店舗確認の書類が1日以上確認されないまま残っていれば、同じ朝の回で運営へ知らせる（src/lib/listing-evidence-backlog.ts）。
    // 2026年12月、書類の提出に誰も気づかず SOY-KUFU の2店の承認が5日止まったため。
    let evidenceBacklog: number | 'none' | 'already' | 'failed' | 'skipped' = 'skipped';
    // 審査待ち（通報・自動検知・医療広告の表現）も同じ朝の回で知らせる（src/lib/moderation-backlog.ts）
    let moderationBacklog: number | 'none' | 'already' | 'failed' | 'skipped' = 'skipped';
    if (isInquiryBacklogReportTime(startedAt)) {
      const db = createServiceRoleClient() as SupabaseClient;
      try {
        evidenceBacklog = await reportStaleListingEvidence(db, startedAt);
      } catch (e) {
        console.error('[cron-heartbeat] listing evidence backlog check failed', { errorMessage: summarizeDependencyError(e) });
        evidenceBacklog = 'failed';
      }
      try {
        moderationBacklog = await reportModerationBacklog(db, startedAt);
      } catch (e) {
        console.error('[cron-heartbeat] moderation backlog check failed', { errorMessage: summarizeDependencyError(e) });
        moderationBacklog = 'failed';
      }
    }
    const failed = queryErrors.length > 0 || inquiryBacklog === 'failed' || evidenceBacklog === 'failed' || moderationBacklog === 'failed';

    await logCronRun(SELF, failed ? 'error' : 'success', startedAt, {
      processed: stale.length + missing.length,
      ...(queryErrors.length > 0 ? { error_msg: 'cron 実行履歴を取得できず死活を判定できませんでした' }
        : inquiryBacklog === 'failed' ? { error_msg: '運営宛お問い合わせの対応漏れを確認できませんでした' }
        : evidenceBacklog === 'failed' ? { error_msg: '店舗確認の書類の確認待ちを数えられませんでした' }
        : moderationBacklog === 'failed' ? { error_msg: '審査待ちの投稿を数えられませんでした' } : {}),
      meta: { stale: stale.map((s) => s.name), missing: missing.map((s) => s.name), queryErrors, inquiryBacklog, evidenceBacklog, moderationBacklog },
    });
    return NextResponse.json({ stale: stale.map((s) => s.name), missing: missing.map((s) => s.name), queryErrors }, { status: queryErrors.length > 0 ? 503 : 200 });
  } catch (e) {
    console.error('[cron-heartbeat] Error:', { errorMessage: summarizeDependencyError(e) });
    return cronError(SELF, startedAt, e);
  }
}
