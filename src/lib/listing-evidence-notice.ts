import type { SupabaseClient } from '@supabase/supabase-js';
import { listingEvidenceOptions } from '@/lib/listing-verification-evidence';
import { claimOperatorNotice, notifyOperator } from '@/lib/operator-notify';

/** 同じ書類の通知を重ねない期間。書類 ID は使い回されないので長めにとる */
const NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 店舗が掲載確認の書類を出したことを運営へ知らせる（Slack＋メール）。
 * 以前は運営に何も届かず、承認が数日止まった（2026年12月 SOY-KUFU の2店）。
 * 例外は投げない（応答後に走るため、失敗はログだけ残す）。
 */
export async function notifyListingEvidenceSubmitted(
  db: SupabaseClient,
  input: { facilityId: string; documentId: string; documentType: string },
): Promise<void> {
  try {
    if (!(await claimOperatorNotice(db, `listing-evidence:${input.documentId}`, NOTICE_WINDOW_MS))) return;
    const facility = await db.from('facility_profiles').select('name').eq('id', input.facilityId).maybeSingle();
    const name = typeof facility.data?.name === 'string' && facility.data.name.trim() ? facility.data.name.trim() : '（店舗名を取得できませんでした）';
    const label = listingEvidenceOptions.find((option) => option.value === input.documentType)?.label ?? 'その他の書類';
    const sent = await notifyOperator({
      title: '店舗確認の書類が提出されました',
      lines: [
        { label: '店舗', value: name },
        { label: '書類の種類', value: label },
        { label: '店舗ID', value: input.facilityId },
      ],
      adminPath: '/admin/registrations',
    });
    if (!sent.slack && !sent.email) console.error('[listing-evidence-notice] 運営への通知がどちらも届きませんでした');
  } catch {
    console.error('[listing-evidence-notice] 運営への通知を準備できませんでした');
  }
}
