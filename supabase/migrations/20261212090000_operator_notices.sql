-- 運営への通知の送信待ち（2026年12月12日）。
-- 運営が対応すべき出来事（店舗確認の書類の提出・確認待ち、PAY.JP のチャージバック・支払い失敗・解約、審査待ち）を
-- 出来事ごとの鍵で1行だけ記録し、Slack かメールのどちらかに届いたら sent_at を立てる。
-- 届かなければ死活監視の回ごとに送り直す。同じ出来事を2回知らせない／取りこぼさないための記録で、
-- ほかの記録（流量制限・死活監視の実行記録）から推し量る方式をやめた（Codex 指摘 ON-01・ON-02・ON-12）。
-- 個人情報は入れない（店舗名・店舗ID・件数・形を確かめた ID・管理画面の場所だけ）。
BEGIN;
DO $guard$ BEGIN
  IF to_regclass('public.facility_profiles') IS NULL THEN
    RAISE EXCEPTION 'CareLink database required';
  END IF;
END $guard$;

CREATE TABLE public.operator_notices (
  key text PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 200),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  -- 経路ごとに届いた時刻を持つ（片方だけ届いたときに、届いた方を送り直さない・Codex 指摘 ON-01）
  slack_sent_at timestamptz,
  email_sent_at timestamptz,
  -- 両方に届いた時刻（送信待ちから外す）
  sent_at timestamptz
);
CREATE INDEX operator_notices_unsent_idx ON public.operator_notices (created_at) WHERE sent_at IS NULL;

ALTER TABLE public.operator_notices ENABLE ROW LEVEL SECURITY;
-- ブラウザからは読み書きさせない（ポリシーは作らない）。サーバーの service_role だけが使う。
REVOKE ALL ON TABLE public.operator_notices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.operator_notices TO service_role;

-- 送信待ちを取り出す。まだ送ろうとしていないもの → 送ろうとしたのが古いもの、の順に、
-- ほかの回が掴んでいない行だけを1文で「送信中」にして返す（同時に動いても同じ行を2回返さない）。
-- p_keys を渡せばその出来事だけを取り出す（PAY.JP の受信直後の送信用）。
-- 取り出す条件：Slack に未着（7日以内）、又はメールに未着で作成から23時間以内（メールの重複を防ぐ鍵は
-- 24時間で切れるので、それより後は送り直さない・Codex 指摘 ON-01）。
-- 送信中の印は5分で切れる。印を付けた応答が届かなかった行も、次の回（30分後）には必ず取り出せる（ON-12）。
CREATE FUNCTION public.claim_operator_notices(p_now timestamptz, p_limit integer, p_keys text[] DEFAULT NULL)
RETURNS TABLE (key text, payload jsonb, slack_sent boolean, email_sent boolean, email_until timestamptz)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Slack に届き、メールの期限（23時間）が過ぎた行は、もう送るものが無いので送信済みとして閉じる（ON-27）
  WITH closed AS (
    UPDATE public.operator_notices d
       SET sent_at = p_now
     WHERE d.sent_at IS NULL
       AND d.slack_sent_at IS NOT NULL
       AND d.email_sent_at IS NULL
       AND d.created_at < p_now - interval '23 hours'
       AND (p_keys IS NULL OR d.key = ANY (p_keys))
    RETURNING d.key
  )
  UPDATE public.operator_notices n
     SET claimed_at = p_now
   WHERE n.key IN (
     SELECT c.key FROM public.operator_notices c
      WHERE c.sent_at IS NULL
        AND c.created_at >= p_now - interval '7 days'
        AND (c.slack_sent_at IS NULL OR (c.email_sent_at IS NULL AND c.created_at >= p_now - interval '23 hours'))
        AND (c.claimed_at IS NULL OR c.claimed_at < p_now - interval '5 minutes')
        AND (p_keys IS NULL OR c.key = ANY (p_keys))
      ORDER BY c.claimed_at ASC NULLS FIRST, c.created_at ASC
      LIMIT least(greatest(p_limit, 1), 100)
      FOR UPDATE SKIP LOCKED)
  -- email_until：メールを送ってよい期限（作成から23時間＝重複を防ぐ鍵が効く間）。届いていれば NULL。
  -- アプリは送る直前の時刻でこの期限を確かめる（巡回の開始時刻で決めない・ON-01）
  RETURNING n.key, n.payload, n.slack_sent_at IS NOT NULL, n.email_sent_at IS NOT NULL,
            CASE WHEN n.email_sent_at IS NULL THEN n.created_at + interval '23 hours' END;
$$;
REVOKE ALL ON FUNCTION public.claim_operator_notices(timestamptz, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_operator_notices(timestamptz, integer, text[]) TO service_role;

-- 運営に知らせる出来事を送信待ちに積む（死活監視の回ごと）。判定はすべてこの1文の SQL で行い、
-- アプリで書類・店舗・承認・保存先をページ送りで読み合わせる作りをやめた
-- （読み合わせの途中の欠け・形の違い・応答待ちが通知漏れや欠けた報告を生んだ・Codex 指摘 ON-02・07・16・17）。
-- 保存されたかどうかの正は storage.objects（承認・公開の判定 guard_listing_publication_verification と同じ）。
--  p_kind='submitted'：書類の提出。保存先に登録内容（大きさ・種類）どおりの実物があり、保存から48時間以内の書類を書類ごとに1回。
--  p_kind='listing'（朝・別の呼び出し）：保存から24時間以上確認されていない書類のある店舗、保存先の実物が登録内容と違う（保存時刻なしを含む）書類のある店舗、
--     承認後に店舗名・所在地が変わった店舗を1日1件。
--  p_kind='moderation'（朝・別の呼び出し）：審査待ちの投稿（moderation_queue の pending・escalated）を種類ごとに、同じ1つの集計から総数も作って1日1件。
-- 積んだ件数を返す。個人情報は入れない（店舗名・店舗ID・件数だけ）。
CREATE FUNCTION public.enqueue_operator_reports(p_now timestamptz, p_kind text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_day text := to_char(p_now AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD');
  v_submitted integer;
  v_listing integer := 0;
  v_moderation integer := 0;
  v_shops jsonb;
  v_shop_count integer;
  v_types jsonb;
  v_total integer;
BEGIN
  -- 種類ごとに別の呼び出し＝別のトランザクションにして、1つの失敗でほかが巻き戻らないようにする（Codex 指摘 ON-02・22）
  IF p_kind IS NULL OR p_kind NOT IN ('submitted', 'listing', 'moderation') THEN
    RAISE EXCEPTION 'unknown kind %', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'submitted' THEN
  WITH uploaded AS (
    -- 保存先の実物が登録内容（大きさ・種類）と一致し、保存時刻があるものだけを「提出」とみなす（Codex 指摘 ON-07）
    SELECT d.id, d.facility_id, o.created_at AS uploaded_at
      FROM public.listing_verification_documents d
      JOIN storage.objects o ON o.bucket_id = 'listing-verification' AND o.name = d.object_path
     WHERE o.created_at IS NOT NULL
       AND o.metadata->'size' = to_jsonb(d.byte_size)  -- JSON の数値だけ（文字列の "123" は受付処理と同じく不一致）
       AND o.metadata->>'mimetype' = d.mime_type
  ), added AS (
    INSERT INTO public.operator_notices (key, payload)
    SELECT 'listing-evidence:' || u.id,
           jsonb_build_object(
             'title', '店舗確認の書類が提出されました',
             'lines', jsonb_build_array(jsonb_build_object('label', '店舗',
               'value', coalesce(left(nullif(btrim(f.name), ''), 40), CASE WHEN f.id IS NULL THEN '（店舗が見つかりません）' ELSE '（店舗名なし）' END)
                        || '（店舗ID ' || u.facility_id || '）')),
             'adminPath', '/admin/registrations')
      FROM uploaded u
      LEFT JOIN public.facility_profiles f ON f.id = u.facility_id
     WHERE u.uploaded_at >= p_now - interval '48 hours'
       AND u.uploaded_at <= p_now
    ON CONFLICT ON CONSTRAINT operator_notices_pkey DO NOTHING
    RETURNING 1)
  SELECT count(*) INTO v_submitted FROM added;
  RETURN jsonb_build_object('submitted', v_submitted, 'listingReport', 0, 'moderationReport', 0);
  END IF;

  IF p_kind = 'listing' THEN
  -- 確認待ち（保存から24時間以上、承認に含まれていない書類）と、承認後の店舗情報の変更
  WITH uploaded AS (
    SELECT d.id, d.facility_id, o.created_at AS uploaded_at,
           (o.created_at IS NULL OR o.metadata->'size' IS DISTINCT FROM to_jsonb(d.byte_size)
             OR o.metadata->>'mimetype' IS DISTINCT FROM d.mime_type) AS mismatch
      FROM public.listing_verification_documents d
      JOIN storage.objects o ON o.bucket_id = 'listing-verification' AND o.name = d.object_path
  ), mismatched AS (
    -- 保存先の実物が登録内容と違う・保存時刻が無い書類は、黙って外さず毎朝知らせる（ON-07）
    SELECT u.facility_id, 'mismatch' AS reason FROM uploaded u WHERE u.mismatch
  ), stale AS (
    SELECT u.facility_id, 'stale' AS reason
      FROM uploaded u
      LEFT JOIN public.listing_verification_approvals a ON a.facility_id = u.facility_id
     WHERE NOT u.mismatch AND u.uploaded_at <= p_now - interval '24 hours'
       AND NOT (u.id = ANY (coalesce(a.document_ids, '{}'::uuid[])))
  ), changed AS (
    SELECT a.facility_id, 'changed' AS reason
      FROM public.listing_verification_approvals a
      JOIN public.facility_profiles f ON f.id = a.facility_id
     WHERE a.facility_identity IS DISTINCT FROM
           jsonb_build_object('name', f.name, 'prefecture', f.prefecture, 'city', f.city, 'address', f.address)
  ), shops AS (
    -- 店舗と理由の組ごとに1行（1店舗に複数の理由があれば、どれも隠さない）
    SELECT DISTINCT s.facility_id, s.reason
      FROM (SELECT * FROM stale UNION ALL SELECT * FROM changed UNION ALL SELECT * FROM mismatched) s
  ), ranked AS (
    SELECT sh.facility_id, sh.reason, f.name,
           row_number() OVER (PARTITION BY sh.reason ORDER BY f.name NULLS LAST, sh.facility_id) AS n,
           count(*) OVER (PARTITION BY sh.reason) AS reason_total
      FROM shops sh LEFT JOIN public.facility_profiles f ON f.id = sh.facility_id
  )
  -- 理由ごとに5件まで出し、残りは理由ごとに「ほか N件」を付ける（多い理由が少ない理由を隠さない・Codex 指摘 ON-07）
  SELECT count(*)::integer,
         coalesce(jsonb_agg(x.line ORDER BY x.reason, x.n) FILTER (WHERE x.line IS NOT NULL), '[]'::jsonb)
    INTO v_shop_count, v_shops
    FROM (
      SELECT r.reason, r.n,
             CASE WHEN r.n <= 5 THEN jsonb_build_object(
               'label', CASE r.reason WHEN 'changed' THEN '承認後に店舗情報が変更'
                                     WHEN 'mismatch' THEN '保存された書類が登録内容と違う' ELSE '書類の確認待ち（24時間以上）' END,
               'value', coalesce(left(nullif(btrim(r.name), ''), 40), CASE WHEN r.name IS NULL THEN '（店舗が見つかりません）' ELSE '（店舗名なし）' END)
                        || '（店舗ID ' || r.facility_id || '）')
             WHEN r.n = 6 THEN jsonb_build_object(
               'label', CASE r.reason WHEN 'changed' THEN '承認後に店舗情報が変更' WHEN 'mismatch' THEN '保存された書類が登録内容と違う'
                                     ELSE '書類の確認待ち（24時間以上）' END,
               'value', 'ほか' || (r.reason_total - 5) || '件')
             END AS line
        FROM ranked r) x;

  IF v_shop_count > 0 THEN
    INSERT INTO public.operator_notices (key, payload)
    VALUES ('daily:listing-evidence:' || v_day, jsonb_build_object(
      'title', '店舗確認の書類で対応が必要なものが' || v_shop_count || '件あります',
      'lines', v_shops, 'adminPath', '/admin/registrations'))
    ON CONFLICT ON CONSTRAINT operator_notices_pkey DO NOTHING;
    GET DIAGNOSTICS v_listing = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('submitted', 0, 'listingReport', v_listing, 'moderationReport', 0);
  END IF;

  -- p_kind = 'moderation'：内訳と総数を同じ1つの集計から作る（別々に数えると、その間の受付・審査で食い違う・ON-21）
  SELECT coalesce(jsonb_agg(jsonb_build_object('label', t.label, 'value', t.n || '件') ORDER BY t.ord), '[]'::jsonb),
         coalesce(sum(t.n), 0)::integer
    INTO v_types, v_total
    FROM (
      SELECT CASE q.content_type WHEN 'review' THEN '口コミ' WHEN 'photo' THEN '写真'
                                 WHEN 'qa_answer' THEN 'Q&A の回答' WHEN 'blog_comment' THEN 'ブログのコメント'
                                 ELSE 'その他' END AS label,
             CASE q.content_type WHEN 'review' THEN 1 WHEN 'photo' THEN 2 WHEN 'qa_answer' THEN 3 WHEN 'blog_comment' THEN 4 ELSE 5 END AS ord,
             count(*) AS n
        FROM public.moderation_queue q
       WHERE q.status IN ('pending', 'escalated')
       GROUP BY 1, 2) t;

  IF v_total > 0 THEN
    INSERT INTO public.operator_notices (key, payload)
    VALUES ('daily:moderation:' || v_day, jsonb_build_object(
      'title', '審査待ちの投稿が' || v_total || '件あります（通報・自動検知・表現の確認）',
      'lines', v_types, 'adminPath', '/admin/moderation'))
    ON CONFLICT ON CONSTRAINT operator_notices_pkey DO NOTHING;
    GET DIAGNOSTICS v_moderation = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('submitted', 0, 'listingReport', 0, 'moderationReport', v_moderation);
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_operator_reports(timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_operator_reports(timestamptz, text) TO service_role;
COMMIT;
