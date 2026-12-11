import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isMissingSalonPhoto } from '@/lib/salon-photo-contract';
import { claimOperatorNotice, notifyOperator } from '@/lib/operator-notify';

/** 提出から何時間たっても確認されていなければ知らせるか */
export const EVIDENCE_STALE_HOURS = 24;
/** これより古い提出は数えない（放置が長すぎるものは一覧で扱う。毎朝の件数を抑えるため） */
const EVIDENCE_LOOKBACK_DAYS = 30;
const SCAN_LIMIT = 100;
const LISTED = 10;

const documentRow = z.object({ id: z.uuid(), facility_id: z.uuid(), object_path: z.string(), created_at: z.string(), mime_type: z.string(), byte_size: z.number() });
const facilityRow = z.object({ id: z.uuid(), name: z.string().nullable(), prefecture: z.string().nullable(), city: z.string().nullable(), address: z.string().nullable() });
const approvalRow = z.object({ facility_id: z.uuid(), document_ids: z.array(z.uuid()), facility_identity: z.record(z.string(), z.unknown()) });

/**
 * 店舗確認の書類が出されたまま、運営が確認していないものを数える（運営の保留一覧
 * src/app/api/admin/listing-verification/pending/route.ts と同じ判定：実物があり、承認に含まれていないか、
 * 承認後に店舗名・所在地が変わったもの）。読めなければ例外を投げる（「0件」と取り違えないため）。
 */
export async function findStaleListingEvidence(db: SupabaseClient, now: Date): Promise<{ facilities: string[]; truncated: boolean }> {
  const until = new Date(now.getTime() - EVIDENCE_STALE_HOURS * 3600_000).toISOString();
  const since = new Date(now.getTime() - EVIDENCE_LOOKBACK_DAYS * 86400_000).toISOString();
  const docs = await db.from('listing_verification_documents').select('id,facility_id,object_path,created_at,mime_type,byte_size')
    .lte('created_at', until).gte('created_at', since).order('created_at', { ascending: true }).limit(SCAN_LIMIT + 1);
  if (docs.error) throw new Error('documents_unavailable');
  const all = z.array(documentRow).parse(docs.data);
  const rows = all.slice(0, SCAN_LIMIT);
  if (rows.length === 0) return { facilities: [], truncated: false };
  const ids = [...new Set(rows.map((row) => row.facility_id))];
  const [profiles, approvals, objects] = await Promise.all([
    db.from('facility_profiles').select('id,name,prefecture,city,address').in('id', ids),
    db.from('listing_verification_approvals').select('facility_id,facility_identity,document_ids').in('facility_id', ids),
    Promise.all(rows.map((row) => db.storage.from('listing-verification').info(row.object_path))),
  ]);
  if (profiles.error || approvals.error) throw new Error('facilities_unavailable');
  const facilities = z.array(facilityRow).parse(profiles.data);
  const checked = z.array(approvalRow).parse(approvals.data);
  const pending: string[] = [];
  rows.forEach((row, index) => {
    const object = objects[index];
    if (object.error) {
      if (isMissingSalonPhoto(object.error)) return; // 登録枠だけで実物が無い＝提出ではない
      throw new Error('storage_unavailable');
    }
    const profile = facilities.find((facility) => facility.id === row.facility_id);
    if (!profile) return; // 店舗が消えたものは確認できないので数えない
    const approval = checked.find((item) => item.facility_id === row.facility_id);
    const identity = { name: profile.name, prefecture: profile.prefecture, city: profile.city, address: profile.address };
    const reviewed = approval?.document_ids.includes(row.id) === true
      && (Object.keys(identity) as (keyof typeof identity)[]).every((key) => identity[key] === approval.facility_identity[key]);
    if (reviewed) return;
    const name = profile.name?.trim() || `店舗ID ${profile.id}`;
    if (!pending.includes(name)) pending.push(name);
  });
  return { facilities: pending, truncated: all.length > SCAN_LIMIT };
}

/**
 * 毎朝1回、確認されていない書類があれば運営へ Slack とメールで知らせる。
 * 同じ日に2回目が動いても通知は1回（'already'）。対象が無ければ 'none'。
 */
export async function reportStaleListingEvidence(db: SupabaseClient, now: Date): Promise<number | 'none' | 'already'> {
  const { facilities, truncated } = await findStaleListingEvidence(db, now);
  if (facilities.length === 0) return 'none';
  const day = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  if (!(await claimOperatorNotice(db, `listing-evidence-backlog:${day}`, 26 * 3600_000))) return 'already';
  const shown = facilities.slice(0, LISTED).join('、');
  const rest = facilities.length - LISTED;
  await notifyOperator({
    title: `店舗確認の書類が${EVIDENCE_STALE_HOURS}時間以上確認されていません（${facilities.length}${truncated ? '件以上' : '件'}）`,
    lines: [{ label: '店舗', value: rest > 0 ? `${shown} ほか${rest}件` : shown }],
    adminPath: '/admin/registrations',
  });
  return facilities.length;
}
