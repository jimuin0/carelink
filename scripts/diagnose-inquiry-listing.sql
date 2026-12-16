DO $connguard$
BEGIN
  IF to_regclass('public.facility_profiles') IS NULL
     OR to_regclass('public.facility_menus') IS NULL
     OR to_regclass('public.audit_logs') IS NULL THEN
    RAISE EXCEPTION
      'このデータベースは CareLink ではありません。Supabase Dashboard のプロジェクトを'
      ' 切り替えてから貼り直してください（CareLink の本番 ref は xzafxiupbflvgbarrihe）。';
  END IF;
END
$connguard$;
-- 掲載相談の候補を問い合わせ単位で集計。匿名の集計のみ。別アドレス・直接受信は含まない。
-- @check contacts.id
-- @check contacts.created_at
-- @check contacts.email
-- @check contacts.message
-- @check contacts.inquiry_type
-- @check salons.id
-- @check salons.email
-- @check salons.created_at
-- @check salons.source
-- @check salons.status
-- @check salons.claimed_facility_id
-- @check facility_profiles.id
-- @check facility_profiles.status
-- @check facility_profiles.is_seed
-- @check listing_verification_approvals.facility_id
-- @check listing_verification_documents.facility_id
-- @check salon_registration_classifications.salon_id
-- @check salon_registration_classifications.classification
WITH leads AS (
 SELECT c.id, c.created_at, lower(trim(c.email)) AS contact_email
 FROM public.contacts c
 WHERE (c.inquiry_type LIKE '%掲載%' OR c.message LIKE '%掲載%')
   AND trim(c.email) <> '' AND c.email !~* '@(example[.](com|org|net|invalid)|[^@]+[.]invalid)$'
), stages AS (
 SELECT l.id, l.created_at,
   count(s.id) AS applications,
   count(f.id) AS created,
   count(f.id) FILTER (WHERE f.status='published') AS published,
   count(f.id) FILTER (WHERE f.status='published' AND s.status='pending') AS published_pending,
   count(f.id) FILTER (WHERE a.facility_id IS NULL AND EXISTS (
     SELECT 1 FROM public.listing_verification_documents d WHERE d.facility_id=f.id
   )) AS awaiting_review
 FROM leads l
 LEFT JOIN public.salons s ON lower(trim(s.email))=l.contact_email AND s.source='register'
   AND s.created_at>=l.created_at AND s.status IS DISTINCT FROM 'rejected'
   AND NOT EXISTS (SELECT 1 FROM public.salon_registration_classifications c
     WHERE c.salon_id=s.id AND c.classification='test')
 LEFT JOIN public.facility_profiles f ON f.id=s.claimed_facility_id AND f.is_seed IS NOT TRUE
 LEFT JOIN public.listing_verification_approvals a ON a.facility_id=f.id
 GROUP BY l.id,l.created_at
)
SELECT to_regclass('public.facility_profiles') IS NOT NULL AS is_carelink,
 date_trunc('month',created_at AT TIME ZONE 'Asia/Tokyo')::date AS cohort,
 count(*) AS inquiries, count(*) FILTER (WHERE applications>0) AS applied,
 count(*) FILTER (WHERE created>0) AS created_shop,
 count(*) FILTER (WHERE published>0) AS published_shop,
 count(*) FILTER (WHERE published_pending>0) AS published_pending,
 count(*) FILTER (WHERE awaiting_review>0) AS awaiting_review
FROM stages GROUP BY 2 ORDER BY 2;
