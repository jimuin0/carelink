import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isMissingSalonPhoto } from '@/lib/salon-photo-contract';
import { listingFacilityIdentity } from '@/lib/listing-verification-review';
import { claimDailyOperatorReport, notifyOperator } from '@/lib/operator-notify';

/**
 * 店舗確認の書類の提出と、確認されないまま残っている書類を運営に知らせる（2026年12月12日 新設）。
 *
 * 【なぜ】店舗が書類を出しても運営に何も届かず、SOY-KUFU の2店の承認が5日止まった。
 * 提出の確認はブラウザからの2回目の要求に頼ると、通信が切れたときに知らせが届かない（Codex 指摘 ON-02）。
 * そこで死活監視（30分おき）の回ごとに、保存先に実物がある書類を全件読み、
 * ・前回の確認のあとに保存された書類 → 「提出がありました」
 * ・保存から24時間以上たっても確認されていない書類 → 毎朝 9:07 に「確認されていません」
 * を知らせる。判定は運営の保留一覧（src/app/api/admin/listing-verification/pending/route.ts）と同じで、
 * 読めない・形が合わないものは「0件」と取り違えず例外にする（Codex 指摘 ON-07）。
 */

/** 保存から何時間たっても確認されていなければ毎朝知らせるか */
export const EVIDENCE_STALE_HOURS = 24;
const PAGE = 200;
/** これを超える書類を一度に読まない（超えたら黙って打ち切らず例外にする・Codex 指摘 ON-04） */
const MAX_DOCUMENTS = 2000;
const LISTED = 10;
const BUCKET = 'listing-verification';
/** 前回の確認の記録が無いとき（初回）に、さかのぼる長さ（死活監視の間隔＋余裕） */
const FIRST_SCAN_LOOKBACK_MS = 35 * 60 * 1000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/;

const documentRow = z.object({ id: z.uuid(), facility_id: z.uuid(), object_path: z.string(), created_at: z.string().regex(ISO), mime_type: z.string(), byte_size: z.number() }).strict();
const facilityRow = listingFacilityIdentity.extend({ id: z.uuid() }).strict();
const approvalRow = z.object({ facility_id: z.uuid(), facility_identity: listingFacilityIdentity, document_ids: z.array(z.uuid()) }).strict();
const storedObject = z.object({ name: z.string(), bucketId: z.string(), size: z.number(), contentType: z.string(), createdAt: z.string().regex(ISO) });

export type PendingEvidence = { documentId: string; facilityId: string; facilityName: string; uploadedAt: Date };

async function readAllDocuments(db: SupabaseClient) {
  const rows: z.infer<typeof documentRow>[] = [];
  let cursor: { time: string; id: string } | null = null;
  for (;;) {
    let query = db.from('listing_verification_documents').select('id,facility_id,object_path,created_at,mime_type,byte_size')
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(PAGE);
    if (cursor) query = query.or(`created_at.gt.${cursor.time},and(created_at.eq.${cursor.time},id.gt.${cursor.id})`);
    const { data, error } = await query;
    if (error) throw new Error('documents_unavailable');
    const page = z.array(documentRow).max(PAGE).parse(data);
    rows.push(...page);
    if (rows.length > MAX_DOCUMENTS) throw new Error('documents_too_many');
    if (page.length < PAGE) return rows;
    const last = page[page.length - 1];
    cursor = { time: last.created_at, id: last.id };
  }
}

/**
 * 実物が保存されていて、運営がまだ確認していない書類を全件返す（承認に含まれていない、
 * 又は承認後に店舗名・所在地が変わったもの）。保存時刻は保存先の記録（登録枠の作成時刻ではない）。
 */
export async function loadPendingListingEvidence(db: SupabaseClient): Promise<PendingEvidence[]> {
  const docs = await readAllDocuments(db);
  if (docs.length === 0) return [];
  const ids = [...new Set(docs.map((row) => row.facility_id))];
  const [profiles, approvals, objects] = await Promise.all([
    db.from('facility_profiles').select('id,name,prefecture,city,address').in('id', ids),
    db.from('listing_verification_approvals').select('facility_id,facility_identity,document_ids').in('facility_id', ids),
    Promise.all(docs.map((row) => db.storage.from(BUCKET).info(row.object_path))),
  ]);
  if (profiles.error || approvals.error) throw new Error('facilities_unavailable');
  const facilities = z.array(facilityRow).parse(profiles.data);
  const checked = z.array(approvalRow).parse(approvals.data);
  const pending: PendingEvidence[] = [];
  docs.forEach((row, index) => {
    const object = objects[index];
    if (object.error) {
      if (isMissingSalonPhoto(object.error)) return; // 登録枠だけで実物が無い＝提出ではない
      throw new Error('storage_unavailable');
    }
    const stored = storedObject.safeParse(object.data);
    if (!stored.success || stored.data.name !== row.object_path || stored.data.bucketId !== BUCKET
      || stored.data.size !== row.byte_size || stored.data.contentType !== row.mime_type) throw new Error('storage_mismatch');
    const profile = facilities.find((facility) => facility.id === row.facility_id);
    if (!profile) throw new Error('facility_missing');
    const approval = checked.find((item) => item.facility_id === row.facility_id);
    const identity = { name: profile.name, prefecture: profile.prefecture, city: profile.city, address: profile.address };
    const reviewed = approval?.document_ids.includes(row.id) === true
      && (Object.keys(identity) as (keyof typeof identity)[]).every((key) => identity[key] === approval.facility_identity[key]);
    if (reviewed) return;
    pending.push({ documentId: row.id, facilityId: profile.id, facilityName: profile.name?.trim() || '（店舗名なし）', uploadedAt: new Date(stored.data.createdAt) });
  });
  return pending;
}

/** 店舗ごとに1行（同じ店舗名でも店舗IDが違えば別に数える・Codex 指摘 ON-05） */
function facilityList(items: PendingEvidence[]): { count: number; text: string } {
  const byId = new Map<string, string>();
  for (const item of items) if (!byId.has(item.facilityId)) byId.set(item.facilityId, `${item.facilityName}（店舗ID ${item.facilityId}）`);
  const names = [...byId.values()];
  const rest = names.length - LISTED;
  return { count: names.length, text: names.slice(0, LISTED).join('\n') + (rest > 0 ? `\nほか${rest}店舗` : '') };
}

/** 前回、書類の確認まで済んだ死活監視の開始時刻（無ければ null）。読めなければ例外。 */
async function lastScanAt(db: SupabaseClient, job: string): Promise<Date | null> {
  const { data, error } = await db.from('cron_logs').select('started_at')
    .eq('job_name', job).eq('meta->>evidenceScan', 'ok').order('started_at', { ascending: false }).limit(1);
  if (error || !Array.isArray(data)) throw new Error('cron_logs_unavailable');
  const value = (data[0] as { started_at?: unknown } | undefined)?.started_at;
  if (value === undefined) return null;
  if (typeof value !== 'string' || !ISO.test(value)) throw new Error('cron_logs_invalid');
  return new Date(value);
}

export type EvidenceReport = { submitted: number; stale: number | 'skipped' | 'already' };

/**
 * 死活監視の1回分。前回の確認（meta.evidenceScan='ok' の回）より後に保存された書類を「提出」として知らせ、
 * 毎朝の回（dailyReport）なら24時間以上確認されていない書類も知らせる。
 * 失敗したら例外にし、呼び出し側は run を error で記録する（次の回が前回の成功からまとめて拾う）。
 */
export async function reportListingEvidence(db: SupabaseClient, now: Date, options: { job: string; dailyReport: boolean }): Promise<EvidenceReport> {
  const [pending, previous] = await Promise.all([loadPendingListingEvidence(db), lastScanAt(db, options.job)]);
  const since = previous ?? new Date(now.getTime() - FIRST_SCAN_LOOKBACK_MS);
  const fresh = pending.filter((item) => item.uploadedAt > since && item.uploadedAt <= now);
  const result: EvidenceReport = { submitted: 0, stale: 'skipped' };
  if (fresh.length > 0) {
    const list = facilityList(fresh);
    const sent = await notifyOperator({ title: `店舗確認の書類が提出されました（${list.count}店舗）`, lines: [{ label: '店舗', value: list.text }], adminPath: '/admin/registrations' });
    // どちらにも届かなければこの回を失敗にする（evidenceScan を ok にせず、次の回がもう一度拾う）
    if (!sent.slack && !sent.email) throw new Error('notify_failed');
    result.submitted = list.count;
  }
  if (options.dailyReport) {
    const old = pending.filter((item) => item.uploadedAt.getTime() <= now.getTime() - EVIDENCE_STALE_HOURS * 3600_000);
    if (old.length === 0) result.stale = 0;
    else if (!(await claimDailyOperatorReport(db, 'listing-evidence', now))) result.stale = 'already';
    else {
      const list = facilityList(old);
      await notifyOperator({ title: `店舗確認の書類が${EVIDENCE_STALE_HOURS}時間以上確認されていません（${list.count}店舗）`, lines: [{ label: '店舗', value: list.text }], adminPath: '/admin/registrations' });
      result.stale = list.count;
    }
  }
  return result;
}
