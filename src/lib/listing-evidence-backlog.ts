import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isMissingSalonPhoto } from '@/lib/salon-photo-contract';
import { listingFacilityIdentity } from '@/lib/listing-verification-review';
import { enqueueOperatorNotice } from '@/lib/operator-notice-outbox';
import { strictIsoDate } from '@/lib/strict-iso-date';

/**
 * 店舗確認の書類の提出と、確認されないまま残っている書類を運営への送信待ちに積む（2026年12月12日 新設）。
 *
 * 【なぜ】店舗が書類を出しても運営に何も届かず、SOY-KUFU の2店の承認が5日止まった。
 * 死活監視（30分おき）の回ごとに保存先の実物を全件読み、
 * ・保存された書類 → 書類ごとに「提出されました」（確認済みかどうかに関係なく、書類1件につき1回）
 * ・毎朝 9:07 → 保存から24時間以上確認されていない書類と、承認後に店舗名・所在地が変わった店舗
 * を送信待ち（src/lib/operator-notice-outbox.ts）に積む。送るのと送り直すのは送信待ちの側。
 * 判定は運営の保留一覧（src/app/api/admin/listing-verification/pending/route.ts）と同じで、
 * 読めない・形が合わないものは「0件」と取り違えず例外にする。
 */

/** 保存から何時間たっても確認されていなければ毎朝知らせるか */
export const EVIDENCE_STALE_HOURS = 24;
/** 提出の知らせを積む対象（保存からこの時間以内）。これより前のものは毎朝の確認待ちで拾う */
const SUBMISSION_LOOKBACK_MS = 48 * 3600_000;
const PAGE = 200;
/** これを超える書類を一度に読まない（超えたら黙って打ち切らず例外にする） */
const MAX_DOCUMENTS = 2000;
/** 店舗・承認を読むときの1回の件数（PostgREST の上限より十分小さく、応答の欠けを件数で確かめられる） */
const ID_CHUNK = 100;
const LISTED = 10;
const BUCKET = 'listing-verification';

const iso = z.string().refine((value) => strictIsoDate(value) !== null);
const documentRow = z.object({ id: z.uuid(), facility_id: z.uuid(), object_path: z.string(), created_at: iso, mime_type: z.string(), byte_size: z.number() }).strict();
const facilityRow = listingFacilityIdentity.extend({ id: z.uuid() }).strict();
const approvalRow = z.object({ facility_id: z.uuid(), facility_identity: listingFacilityIdentity, document_ids: z.array(z.uuid()) }).strict();
const storedObject = z.object({ name: z.string(), bucketId: z.string(), size: z.number(), contentType: z.string(), createdAt: iso });

export type UploadedEvidence = {
  documentId: string; facilityId: string; facilityName: string; uploadedAt: Date;
  /** この書類が承認に含まれている */
  approved: boolean;
  /** 承認後に店舗名・所在地が変わった */
  identityChanged: boolean;
};

async function readDocuments(db: SupabaseClient, since: string | null) {
  const rows: z.infer<typeof documentRow>[] = [];
  let cursor: { time: string; id: string } | null = null;
  for (;;) {
    let query = db.from('listing_verification_documents').select('id,facility_id,object_path,created_at,mime_type,byte_size')
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(PAGE);
    if (since) query = query.gte('created_at', since);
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

/** 店舗IDごとに1行ずつ読む表を、件数で欠けを確かめながら読む（応答が打ち切られたら例外） */
async function readByFacility<T extends { facility_id?: string; id?: string }>(
  ids: string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown; count?: number | null }>, schema: z.ZodType<T>, keyOf: (row: T) => string,
): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const { data, error, count } = await read(chunk);
    if (error) throw new Error('facilities_unavailable');
    const rows = z.array(schema).max(chunk.length).parse(data);
    // 応答の本文が件数どおりか（途中で切れた応答を「承認が無い」と取り違えない・Codex 指摘 ON-04）
    if (count !== rows.length) throw new Error('facilities_truncated');
    for (const row of rows) {
      const key = keyOf(row);
      if (!chunk.includes(key) || found.has(key)) throw new Error('facilities_unexpected');
      found.set(key, row);
    }
  }
  return found;
}

export type EvidenceScan = { uploaded: UploadedEvidence[]; anomalies: string[] };

/**
 * 実物が保存されている書類を返す（承認の有無・承認後の店舗情報の変更つき）。since を渡せばその時刻以降に登録した書類だけ。
 * 書類1件ごとの異常（店舗が無い・保存先の応答が合わない等）は anomalies に集め、ほかの書類の判定は止めない（Codex 指摘 ON-02）。
 * 表そのものを読めないときは例外。
 */
export async function loadUploadedListingEvidence(db: SupabaseClient, since: string | null = null): Promise<EvidenceScan> {
  const docs = await readDocuments(db, since);
  const anomalies: string[] = [];
  if (docs.length === 0) return { uploaded: [], anomalies };
  const ids = [...new Set(docs.map((row) => row.facility_id))];
  const [facilities, approvals, objects] = await Promise.all([
    readByFacility(ids, (chunk) => db.from('facility_profiles').select('id,name,prefecture,city,address', { count: 'exact' }).in('id', chunk), facilityRow, (row) => row.id),
    readByFacility(ids, (chunk) => db.from('listing_verification_approvals').select('facility_id,facility_identity,document_ids', { count: 'exact' }).in('facility_id', chunk), approvalRow, (row) => row.facility_id),
    Promise.all(docs.map((row) => db.storage.from(BUCKET).info(row.object_path))),
  ]);
  const uploaded: UploadedEvidence[] = [];
  docs.forEach((row, index) => {
    // 保留一覧と同じ順：店舗が無ければ、実物の有無より先に異常とする
    const profile = facilities.get(row.facility_id);
    if (!profile) { anomalies.push('facility_missing'); return; }
    const object = objects[index];
    if (object.error) {
      if (isMissingSalonPhoto(object.error)) return; // 登録枠だけで実物が無い＝提出ではない
      anomalies.push('storage_unavailable'); return;
    }
    const stored = storedObject.safeParse(object.data);
    if (!stored.success || stored.data.name !== row.object_path || stored.data.bucketId !== BUCKET
      || stored.data.size !== row.byte_size || stored.data.contentType !== row.mime_type) { anomalies.push('storage_mismatch'); return; }
    const approval = approvals.get(row.facility_id);
    const identity = { name: profile.name, prefecture: profile.prefecture, city: profile.city, address: profile.address };
    const approved = approval?.document_ids.includes(row.id) === true;
    const identityChanged = approved && !(Object.keys(identity) as (keyof typeof identity)[]).every((key) => identity[key] === approval!.facility_identity[key]);
    uploaded.push({
      documentId: row.id, facilityId: profile.id, facilityName: profile.name?.trim() || '（店舗名なし）',
      uploadedAt: strictIsoDate(stored.data.createdAt)!, approved, identityChanged,
    });
  });
  return { uploaded, anomalies };
}

const NAME_MAX = 40;
function shortName(name: string): string {
  const chars = [...name];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join('')}…` : name;
}

/** 店舗ごとに1行（同じ店舗名でも店舗IDが違えば別に数える） */
function facilityList(items: UploadedEvidence[]): { count: number; text: string } {
  const byId = new Map<string, string>();
  // 店舗名は40字までにする（10店舗並べても通知の項目の上限に収まるように・Codex 指摘 ON-13）
  for (const item of items) if (!byId.has(item.facilityId)) byId.set(item.facilityId, `${shortName(item.facilityName)}（店舗ID ${item.facilityId}）`);
  const names = [...byId.values()];
  const rest = names.length - LISTED;
  return { count: names.length, text: names.slice(0, LISTED).join('\n') + (rest > 0 ? `\nほか${rest}店舗` : '') };
}

export function jstDay(now: Date): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/**
 * 死活監視の1回分。提出の知らせ（書類ごと）と、朝の回なら確認待ちの知らせ（1日1件）を送信待ちに積む。
 * 戻り値は積んだ対象の数（既に積まれていたものも数える）。読めない・積めないときは例外。
 */
export async function enqueueListingEvidenceNotices(db: SupabaseClient, now: Date, options: { dailyReport: boolean }): Promise<{ submitted: number; stale: number | 'skipped' }> {
  // 提出の知らせは、直近に登録した書類だけを読んで先に積む（古い書類の異常や件数で止まらない・Codex 指摘 ON-02）
  const since = new Date(now.getTime() - SUBMISSION_LOOKBACK_MS);
  const recentScan = await loadUploadedListingEvidence(db, since.toISOString());
  const recent = recentScan.uploaded.filter((item) => item.uploadedAt.getTime() >= since.getTime());
  for (const item of recent) {
    await enqueueOperatorNotice(db, `listing-evidence:${item.documentId}`, {
      title: '店舗確認の書類が提出されました',
      lines: [{ label: '店舗', value: `${shortName(item.facilityName)}（店舗ID ${item.facilityId}）` }],
      adminPath: '/admin/registrations',
    });
  }
  const anomalies = [...recentScan.anomalies];
  let stale: number | 'skipped' = 'skipped';
  if (options.dailyReport) {
    const all = await loadUploadedListingEvidence(db);
    anomalies.push(...all.anomalies);
    // 承認後に店舗名・所在地が変わった店舗は、書類の保存時刻に関係なく確認待ちにする
    const waiting = all.uploaded.filter((item) => (!item.approved && item.uploadedAt.getTime() <= now.getTime() - EVIDENCE_STALE_HOURS * 3600_000) || item.identityChanged);
    stale = 0;
    if (waiting.length > 0) {
      const list = facilityList(waiting);
      await enqueueOperatorNotice(db, `daily:listing-evidence:${jstDay(now)}`, {
        title: `店舗確認の書類が確認されていません（${list.count}店舗。保存から${EVIDENCE_STALE_HOURS}時間以上、又は承認後に店舗名・所在地が変わった）`,
        lines: [{ label: '店舗', value: list.text }],
        adminPath: '/admin/registrations',
      });
      stale = list.count;
    }
  }
  // 正常な書類を積んだうえで、異常があればこの回を失敗にする（「0件」と取り違えない）
  if (anomalies.length > 0) throw new Error(`evidence_anomalies:${[...new Set(anomalies)].join(',')}`);
  return { submitted: recent.length, stale };
}
