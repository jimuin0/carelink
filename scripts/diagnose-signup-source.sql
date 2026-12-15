-- @check salons.id
-- @check salons.email_canonical
-- @check salons.created_at
-- @check salons.claimed_by_user_id
-- @check salons.claimed_facility_id
-- @check salons.claimed_at
-- @check salons.source
-- @check salon_registration_classifications.salon_id
-- @check salon_registration_classifications.classification
-- @check salon_registration_visibility.salon_id
-- @check salon_registration_visibility.hidden
-- @check salon_duplicate_links.duplicate_receipt_id
-- @check profiles.id
-- @check profiles.email_canonical
-- @check profiles.created_at
-- @check profiles.is_platform_admin
-- @check facility_members.user_id
-- @check facility_members.facility_id
-- @check facility_members.role
-- @check facility_members.created_at
-- @check facility_profiles.id
-- @check facility_profiles.status
-- @check facility_profiles.is_seed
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

-- プロフィール数と、初めて店舗を管理したアカウント数を分ける。日付は直近の経過日数。
-- 既存の会員が別店舗を足した場合、管理者初登録には数えない。テスト申込との一致は除外の候補。
-- @check operator_notices.sent_at
-- @check operator_notices.created_at
WITH eligible AS (
 SELECT u.confirmed_at AS verified,
 CASE WHEN u.raw_user_meta_data->>'acquisition_v1' IN ('partner_owner','partner_visitor','qr_owner','qr_visitor','threads_owner','threads_visitor')
 THEN u.raw_user_meta_data->>'acquisition_v1' ELSE 'unknown' END AS channel
 FROM auth.users u JOIN public.profiles p ON p.id=u.id
 WHERE p.is_platform_admin IS NOT TRUE AND u.deleted_at IS NULL AND u.is_anonymous IS NOT TRUE
 AND NOT EXISTS (SELECT 1 FROM public.salons s JOIN public.salon_registration_classifications c ON c.salon_id=s.id
 WHERE c.classification='test' AND s.email_canonical=p.email_canonical)
)
SELECT to_regclass('public.facility_profiles') IS NOT NULL AS is_carelink,
 channel, count(*) AS confirmed_accounts
 FROM eligible WHERE verified>=now()-interval '30 days' AND verified<now()
 GROUP BY channel ORDER BY channel;
