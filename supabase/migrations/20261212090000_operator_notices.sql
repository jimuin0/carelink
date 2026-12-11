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
  sent_at timestamptz
);
CREATE INDEX operator_notices_unsent_idx ON public.operator_notices (created_at) WHERE sent_at IS NULL;

ALTER TABLE public.operator_notices ENABLE ROW LEVEL SECURITY;
-- ブラウザからは読み書きさせない（ポリシーは作らない）。サーバーの service_role だけが使う。
REVOKE ALL ON TABLE public.operator_notices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.operator_notices TO service_role;
COMMIT;
