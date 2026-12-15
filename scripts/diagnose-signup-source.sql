-- @check salons.id
-- @check salons.email_canonical
-- @check salon_registration_classifications.salon_id
-- @check salon_registration_classifications.classification
-- @check profiles.id
-- @check profiles.email_canonical
-- @check profiles.is_platform_admin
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

-- 直近30日間に確認されたアカウント数を経路別に集計する。店舗数は含めない。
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
