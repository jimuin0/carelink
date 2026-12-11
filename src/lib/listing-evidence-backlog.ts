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
  /** この書類が承認に含まれている（承認を読めなかったときは null） */
  approved: boolean | null;
  /** 承認後に店舗名・所在地が変わった */
  identityChanged: boolean;
};

const cursorRow = z.object({ id: z.string(), created_at: z.string() }).passthrough();
type DocumentRow = z.infer<typeof documentRow>;

/** 1回の読み取りを一定時間で打ち切る（応答待ちのまま、ほかの判定を止めない） */
const READ_TIMEOUT_MS = 10_000;
function withTimeout<T>(work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.resolve(work),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), READ_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * 書類を全件読む。形の合わない行は異常に数えて飛ばし、ほかの行は使う。
 * 件数（count exact）と読めた行数が合わなければ例外（途中で切れた応答を全件と取り違えない・Codex 指摘 ON-16）。
 */
async function readDocuments(db: SupabaseClient, anomalies: string[]): Promise<DocumentRow[]> {
  const rows: DocumentRow[] = [];
  let seen = 0;
  let total: number | null = null;
  let cursor: { time: string; id: string } | null = null;
  for (;;) {
    let query = db.from('listing_verification_documents').select('id,facility_id,object_path,created_at,mime_type,byte_size', { count: 'exact' })
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(PAGE);
    if (cursor) query = query.or(`created_at.gt.${cursor.time},and(created_at.eq.${cursor.time},id.gt.${cursor.id})`);
    const { data, error, count } = await withTimeout(query);
    if (error) throw new Error('documents_unavailable');
    if (typeof count !== 'number') throw new Error('documents_count_unavailable');
    if (total === null) total = count;
    const page = z.array(cursorRow).max(PAGE).parse(data);
    seen += page.length;
    for (const raw of page) {
      const row = documentRow.safeParse(raw);
      if (row.success) rows.push(row.data); else anomalies.push('document_invalid');
    }
    if (page.length < PAGE) {
      if (seen !== total) throw new Error('documents_truncated');
      return rows;
    }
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
    const { data, error, count } = await withTimeout(read(chunk));
    if (error) throw new Error('facilities_unavailable');
    const rows = z.array(schema).max(chunk.length).parse(data);
    // 応答の本文が件数どおりか（途中で切れた応答を「承認が無い」と取り違えない）
    if (count !== rows.length) throw new Error('facilities_truncated');
    for (const row of rows) {
      const key = keyOf(row);
      if (!chunk.includes(key) || found.has(key)) throw new Error('facilities_unexpected');
      found.set(key, row);
    }
  }
  return found;
}

/** 読めなかったら null（異常として数える）。ほかの判定は止めない */
async function orNull<T>(load: () => Promise<T>, anomalies: string[], name: string): Promise<T | null> {
  try {
    return await load();
  } catch {
    anomalies.push(name);
    return null;
  }
}

export type EvidenceScan = { uploaded: UploadedEvidence[]; anomalies: string[] };

/**
 * 実物が保存されている書類を全件返す（承認の有無・承認後の店舗情報の変更つき）。
 *
 * 【作り（Codex 指摘を2冊続けて受けた後の見直し）】判定の材料ごとに失敗を分ける。
 * ・提出の判定に要るのは保存先の実物だけ。登録枠の作成時刻では絞らない（同じ書類IDで再アップロードされても時刻は変わらないため）。
 * ・店舗・承認を読めない、書類1件の保存先が合わない、などは anomalies に集め、ほかの書類の判定は止めない。
 *   店舗を読めなければ店舗名の代わりに「（店舗名を読めませんでした）」、承認を読めなければ approved=null にする。
 * 書類の表そのものを読めないときだけ例外。
 */
export async function loadUploadedListingEvidence(db: SupabaseClient): Promise<EvidenceScan> {
  const anomalies: string[] = [];
  const docs = await readDocuments(db, anomalies);
  if (docs.length === 0) return { uploaded: [], anomalies };
  const ids = [...new Set(docs.map((row) => row.facility_id))];
  const [facilities, approvals, objects] = await Promise.all([
    orNull(() => readByFacility(ids, (chunk) => db.from('facility_profiles').select('id,name,prefecture,city,address', { count: 'exact' }).in('id', chunk), facilityRow, (row) => row.id), anomalies, 'facilities_unavailable'),
    orNull(() => readByFacility(ids, (chunk) => db.from('listing_verification_approvals').select('facility_id,facility_identity,document_ids', { count: 'exact' }).in('facility_id', chunk), approvalRow, (row) => row.facility_id), anomalies, 'approvals_unavailable'),
    Promise.all(docs.map((row) => withTimeout(db.storage.from(BUCKET).info(row.object_path)).then((r) => r, () => ({ data: null, error: { message: 'thrown' } })))),
  ]);
  const uploaded: UploadedEvidence[] = [];
  docs.forEach((row, index) => {
    const profile = facilities?.get(row.facility_id);
    // 店舗の欠けは、実物の有無より先に数える（実物が無い登録枠でも店舗が無いのは異常・Codex 指摘 ON-07）
    if (facilities && !profile) anomalies.push('facility_missing');
    const object = objects[index];
    if (object.error) {
      if (isMissingSalonPhoto(object.error)) return; // 登録枠だけで実物が無い＝提出ではない
      anomalies.push('storage_unavailable'); return;
    }
    const stored = storedObject.safeParse(object.data);
    if (!stored.success || stored.data.name !== row.object_path || stored.data.bucketId !== BUCKET
      || stored.data.size !== row.byte_size || stored.data.contentType !== row.mime_type) { anomalies.push('storage_mismatch'); return; }
    const approval = approvals?.get(row.facility_id);
    const approved = approvals ? approval?.document_ids.includes(row.id) === true : null;
    const identity = profile ? { name: profile.name, prefecture: profile.prefecture, city: profile.city, address: profile.address } : null;
    const identityChanged = approved === true && identity !== null
      && !(Object.keys(identity) as (keyof typeof identity)[]).every((key) => identity[key] === approval!.facility_identity[key]);
    uploaded.push({
      documentId: row.id, facilityId: row.facility_id,
      facilityName: !facilities ? '（店舗名を読めませんでした）' : !profile ? '（店舗が見つかりません）' : profile.name?.trim() || '（店舗名なし）',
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
  const { uploaded, anomalies } = await loadUploadedListingEvidence(db);
  // 提出の知らせ：保存先の保存時刻が48時間以内の書類を、書類ごとに積む（異常な書類があっても正常な書類は積む）
  const since = now.getTime() - SUBMISSION_LOOKBACK_MS;
  const recent = uploaded.filter((item) => item.uploadedAt.getTime() >= since);
  // 1件を積めなくても、残りの書類と朝の報告は続ける（Codex 指摘 ON-02）
  for (const item of recent) {
    await enqueueOperatorNotice(db, `listing-evidence:${item.documentId}`, {
      title: '店舗確認の書類が提出されました',
      lines: [{ label: '店舗', value: `${shortName(item.facilityName)}（店舗ID ${item.facilityId}）` }],
      adminPath: '/admin/registrations',
    }).catch(() => { anomalies.push('enqueue_failed'); });
  }
  let stale: number | 'skipped' = 'skipped';
  // 朝の報告は、すべてを読めた回にだけ積む。一部だけで積むと、その日の鍵が欠けた報告で埋まり、
  // 復旧後の再実行でも直せないため（Codex 指摘 ON-16）。読めない回は失敗にし、次の回（翌朝）に持ち越す。
  const readAll = !anomalies.some((name) => name !== 'enqueue_failed');
  if (options.dailyReport && readAll) {
    // 承認後に店舗名・所在地が変わった店舗は、書類の保存時刻に関係なく確認待ちにする
    const waiting = uploaded.filter((item) => (!item.approved && item.uploadedAt.getTime() <= now.getTime() - EVIDENCE_STALE_HOURS * 3600_000) || item.identityChanged);
    stale = 0;
    if (waiting.length > 0) {
      const list = facilityList(waiting);
      await enqueueOperatorNotice(db, `daily:listing-evidence:${jstDay(now)}`, {
        title: `店舗確認の書類が確認されていません（${list.count}店舗。保存から${EVIDENCE_STALE_HOURS}時間以上、又は承認後に店舗名・所在地が変わった）`,
        lines: [{ label: '店舗', value: list.text }],
        adminPath: '/admin/registrations',
      }).then(() => { stale = list.count; }, () => { anomalies.push('enqueue_failed'); });
    }
  }
  // 正常な書類を積んだうえで、異常があればこの回を失敗にする（「0件」と取り違えない）
  if (anomalies.length > 0) throw new Error(`evidence_anomalies:${[...new Set(anomalies)].join(',')}`);
  return { submitted: recent.length, stale };
}
