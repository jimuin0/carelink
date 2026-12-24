-- LINE相談：担当者が無効（運営の権限なし・未連携）で返信案を本人LINEへ送れないとき、
-- 黙って取り消さず、既存の運営への通知の送信待ち（operator_notices）に同じトランザクションで記録する。
-- 2026年11月末に運営の管理者権限を別のアカウントへ移した後、担当者だけが元のまま残り、
-- 12月6日の1件が一度も送られずに superseded になり、誰にも知らされなかったため。
-- ここでは何も送信しない。既存の行（相談・返信案・配信記録・設定）も書き換えない。
BEGIN;
DO $guard$ BEGIN
  IF to_regclass('public.facility_profiles') IS NULL OR to_regclass('public.line_support_settings') IS NULL
     OR to_regclass('public.operator_notices') IS NULL THEN
    RAISE EXCEPTION 'CareLink database with LINE support and operator notices required';
  END IF;
END $guard$;

-- 相談のイベントごとに1回だけ記録する。お客様の文面・LINEのID・返信案の本文は入れない。
CREATE FUNCTION public.enqueue_line_support_operator_notice(p_event_id text,p_conversation_id uuid,p_unbound boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  INSERT INTO public.operator_notices(key,payload) VALUES('line-support-operator:'||p_event_id,jsonb_build_object(
    'title','LINE相談の返信案を担当者のLINEへ送れませんでした',
    'lines',jsonb_build_array(
      jsonb_build_object('label','理由','value',CASE WHEN p_unbound THEN 'LINE相談の担当者が連携されていません' ELSE 'LINE相談の担当者に運営の権限がありません' END),
      jsonb_build_object('label','相談','value',left(p_conversation_id::text,8)),
      jsonb_build_object('label','対応','value','返信案は管理画面に保存しています。内容を確認して公式LINEから返信し、通知を受け取る方が「返信案の通知先」で連携し直してください')),
    'adminPath','/admin/line-support'))
  ON CONFLICT(key) DO NOTHING;
$fn$;
REVOKE ALL ON FUNCTION public.enqueue_line_support_operator_notice(text,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- 変更点：実際に送る状態（live）で担当者が無効なら、返信案を保存したうえで送信待ちを作らずに運営へ知らせる。
-- 確認モードの動き・担当者が有効なときの動き・お客様への自動返信は変えない。
CREATE OR REPLACE FUNCTION public.prepare_line_support_delivery(p_event_id text,p_lease_id uuid,p_delivery_id uuid,p_retry_key uuid,p_kind text,p_knowledge_revision text,p_body text,p_model_version text,p_proposal_text text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s public.line_support_settings; e public.line_support_events; c public.line_support_conversations;
  d public.line_support_deliveries; draft_id uuid; operator_allowed boolean:=true;
BEGIN
  SELECT * INTO s FROM public.line_support_settings WHERE singleton FOR UPDATE;
  IF p_kind='operator_draft' THEN
    PERFORM 1 FROM public.profiles WHERE id=s.operator_id AND is_platform_admin=true FOR SHARE;
    operator_allowed:=FOUND;
  END IF;
  SELECT * INTO e FROM public.line_support_events WHERE event_id=p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','stale'); END IF;
  SELECT * INTO c FROM public.line_support_conversations WHERE id=e.conversation_id FOR UPDATE;
  IF e.state<>'processing' OR e.lease_id IS DISTINCT FROM p_lease_id OR e.lease_until<=now()
     OR c.revision<>e.revision OR c.blocked THEN RETURN jsonb_build_object('status','stale'); END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('customer_reply','operator_draft') THEN
    RAISE EXCEPTION 'Invalid delivery kind' USING ERRCODE='22023';
  END IF;
  IF (p_kind='operator_draft' AND (COALESCE(p_proposal_text,p_body) IS NULL OR length(COALESCE(p_proposal_text,p_body)) NOT BETWEEN 1 AND 2400))
     OR (p_kind='customer_reply' AND p_proposal_text IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid copyable proposal' USING ERRCODE='22023'; END IF;
  IF p_kind='customer_reply' AND c.mode<>'automatic' THEN RETURN jsonb_build_object('status','human'); END IF;
  IF p_kind='customer_reply' AND (e.reply_token IS NULL OR e.reply_expires_at<=now()+interval '5 seconds') THEN
    RETURN jsonb_build_object('status','reply_expired'); END IF;
  IF p_kind='operator_draft' THEN
    draft_id:=p_delivery_id;
    INSERT INTO public.line_support_drafts(id,conversation_id,conversation_revision,knowledge_revision,body,model_version)
      VALUES(draft_id,c.id,c.revision,p_knowledge_revision,COALESCE(p_proposal_text,p_body),p_model_version);
    UPDATE public.line_support_conversations SET mode='human' WHERE id=c.id;
  END IF;
  -- Save the draft even before a recipient is bound. Never pretend it was notified.
  IF p_kind='operator_draft' AND (NOT s.recipient_verified
     OR (NOT operator_allowed AND s.rollout='live' AND e.send_allowed_at_receipt)) THEN
    IF s.rollout='live' AND e.send_allowed_at_receipt THEN
      PERFORM public.enqueue_line_support_operator_notice(e.event_id,c.id,NOT s.recipient_verified);
    END IF;
    UPDATE public.line_support_events SET state='done',lease_id=NULL,lease_until=NULL WHERE event_id=p_event_id;
    RETURN jsonb_build_object('status',CASE WHEN s.recipient_verified THEN 'operator_unavailable' ELSE 'recipient_unbound' END,'draft_id',draft_id);
  END IF;
  INSERT INTO public.line_support_deliveries(id,conversation_id,conversation_revision,knowledge_revision,kind,draft_id,recipient_id,recipient_version,body,retry_key,proposal_body,state,reply_token,reply_expires_at)
    VALUES(p_delivery_id,c.id,c.revision,p_knowledge_revision,p_kind,draft_id,
      CASE WHEN p_kind='operator_draft' THEN s.recipient_id ELSE c.line_user_id END,
      s.recipient_version,p_body,p_retry_key,CASE WHEN p_kind='operator_draft' THEN COALESCE(p_proposal_text,p_body) ELSE NULL END,
      CASE WHEN s.rollout='live' AND e.send_allowed_at_receipt THEN 'pending' ELSE 'superseded' END,
      CASE WHEN p_kind='customer_reply' THEN e.reply_token ELSE NULL END,CASE WHEN p_kind='customer_reply' THEN e.reply_expires_at ELSE NULL END) RETURNING * INTO d;
  UPDATE public.line_support_events SET state='done',lease_id=NULL,lease_until=NULL WHERE event_id=p_event_id;
  RETURN jsonb_build_object('status',CASE WHEN d.state='pending' THEN 'prepared' ELSE 'observed' END,'delivery_id',d.id);
END $fn$;

-- 変更点：準備の後に担当者が無効になった場合も、取り消す前に運営へ知らせる記録を残す。
-- 相談が古くなった・ブロックされた等の従来どおりの取り消しでは知らせない。
CREATE OR REPLACE FUNCTION public.claim_line_support_delivery(p_delivery_id uuid,p_knowledge_revision text,p_expected_reply text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s public.line_support_settings; c public.line_support_conversations; d public.line_support_deliveries; operator_allowed boolean:=true;
BEGIN
  SELECT * INTO s FROM public.line_support_settings WHERE singleton FOR UPDATE;
  SELECT * INTO d FROM public.line_support_deliveries WHERE id=p_delivery_id FOR UPDATE;
  IF NOT FOUND OR d.state<>'pending' THEN RETURN NULL; END IF;
  IF s.rollout<>'live' THEN RETURN NULL; END IF;
  IF d.kind='operator_draft' THEN
    PERFORM 1 FROM public.profiles WHERE id=s.operator_id AND is_platform_admin=true FOR SHARE;
    operator_allowed:=FOUND;
  END IF;
  SELECT * INTO c FROM public.line_support_conversations WHERE id=d.conversation_id FOR UPDATE;
  IF d.kind='operator_draft' AND NOT c.blocked AND c.revision=d.conversation_revision
     AND (NOT s.recipient_verified OR NOT operator_allowed) THEN
    PERFORM public.enqueue_line_support_operator_notice(e.event_id,c.id,NOT s.recipient_verified)
      FROM public.line_support_events e WHERE e.conversation_id=c.id AND e.revision=c.revision;
  END IF;
  IF c.blocked OR c.revision<>d.conversation_revision
     OR (d.kind='customer_reply' AND c.mode<>'automatic')
     OR (d.kind='operator_draft' AND (NOT s.recipient_verified OR s.recipient_version<>d.recipient_version
          OR s.recipient_id IS DISTINCT FROM d.recipient_id OR NOT operator_allowed)) THEN
    UPDATE public.line_support_deliveries SET state='superseded' WHERE id=d.id;
    RETURN NULL;
  END IF;
  IF d.knowledge_revision<>p_knowledge_revision THEN
    UPDATE public.line_support_deliveries SET state='superseded' WHERE id=d.id;
    UPDATE public.line_support_events SET state='pending',lease_id=NULL,lease_until=NULL WHERE conversation_id=c.id AND revision=c.revision;
    RETURN NULL;
  END IF;
  IF d.kind='customer_reply' AND (d.reply_expires_at<=now()+interval '3 seconds' OR p_expected_reply IS DISTINCT FROM d.body) THEN
    UPDATE public.line_support_deliveries SET state='failed' WHERE id=d.id;
    UPDATE public.line_support_conversations SET mode='human' WHERE id=c.id;
    UPDATE public.line_support_events SET state='pending',lease_id=NULL,lease_until=NULL,
      reply_fallback_reason=CASE WHEN d.reply_expires_at<=now()+interval '3 seconds' THEN 'expired' ELSE 'policy' END
      WHERE conversation_id=c.id AND revision=c.revision;
    RETURN NULL;
  END IF;
  UPDATE public.line_support_deliveries SET state='sending',first_attempt_at=now(),last_attempt_at=now(),attempts=attempts+1
    WHERE id=d.id RETURNING * INTO d;
  RETURN to_jsonb(d);
END $fn$;

-- 変更点：まだ Slack に届いていない担当者無効の知らせがあるかを返す（受信処理がその場で送るため）。
CREATE OR REPLACE FUNCTION public.line_support_job_status(p_event_id text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  SELECT jsonb_build_object('state',e.state,'rollout',s.rollout,
    'delivery_id',(SELECT d.id FROM public.line_support_deliveries d
      WHERE d.conversation_id=e.conversation_id AND d.conversation_revision=e.revision
        AND d.state='pending' ORDER BY d.created_at LIMIT 1),
    'operator_notice',EXISTS(SELECT 1 FROM public.operator_notices n
      WHERE n.key='line-support-operator:'||e.event_id AND n.sent_at IS NULL AND n.slack_sent_at IS NULL))
  FROM public.line_support_events e CROSS JOIN public.line_support_settings s
  WHERE e.event_id=p_event_id AND s.singleton;
$fn$;

-- 変更点：担当者が今も運営の権限を持つか（operator_active）と、担当者へ送れなかった相談の印（operator_notice）を返す。
CREATE OR REPLACE FUNCTION public.read_line_support(p_actor_id uuid,p_conversation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s public.line_support_settings; c public.line_support_conversations; v jsonb;
BEGIN
  PERFORM 1 FROM public.profiles WHERE id=p_actor_id AND is_platform_admin=true FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Platform operator required' USING ERRCODE='42501'; END IF;
  SELECT * INTO s FROM public.line_support_settings WHERE singleton;
  IF p_conversation_id IS NULL THEN
    SELECT jsonb_agg(to_jsonb(q)) INTO v FROM
      (SELECT k.id,k.mode,k.revision,k.blocked,k.updated_at,
        EXISTS(SELECT 1 FROM public.line_support_events e JOIN public.operator_notices n ON n.key='line-support-operator:'||e.event_id
          WHERE e.conversation_id=k.id AND e.revision=k.revision) AS operator_notice
        FROM public.line_support_conversations k ORDER BY k.updated_at DESC,k.id DESC LIMIT 50) q;
    RETURN jsonb_build_object('settings',jsonb_build_object('rollout',s.rollout,'recipient_verified',s.recipient_verified,
      'recipient_version',s.recipient_version,'pair_pending',s.pair_actor=p_actor_id AND s.pair_candidate IS NOT NULL AND s.pair_expires_at>now(),
      'operator_active',s.recipient_verified AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.operator_id AND p.is_platform_admin=true)),
      'conversations',COALESCE(v,'[]'::jsonb));
  END IF;
  SELECT * INTO c FROM public.line_support_conversations WHERE id=p_conversation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversation not found' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('conversation',to_jsonb(c)-'line_user_id',
    'events',COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.revision) FROM
      (SELECT e.event_id,e.revision,e.message_type,CASE WHEN e.withdrawn THEN '[送信取り消し]' ELSE e.body END AS body,
        e.occurred_at,e.received_at,e.withdrawn,
        EXISTS(SELECT 1 FROM public.operator_notices n WHERE n.key='line-support-operator:'||e.event_id) AS operator_notice
        FROM public.line_support_events e WHERE e.conversation_id=c.id ORDER BY e.revision DESC LIMIT 30) q),'[]'::jsonb),
    'drafts',COALESCE((SELECT jsonb_agg(to_jsonb(q)) FROM
      (SELECT id,conversation_revision,knowledge_revision,model_version,body,created_at FROM public.line_support_drafts WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 5) q),'[]'::jsonb),
    'deliveries',COALESCE((SELECT jsonb_agg(to_jsonb(q)) FROM
      (SELECT id,conversation_revision,kind,state,attempts,created_at,CASE WHEN kind='customer_reply' THEN body ELSE NULL END AS preview
        FROM public.line_support_deliveries WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 10) q),'[]'::jsonb));
END $fn$;

-- 運営の管理者権限を外したとき、その人がLINE相談の担当者のままなら運営へ知らせる（権限を外す操作は止めない）。
-- 権限の変更は管理画面ではなく SQL で行うため、アプリ側では気づけない。送信は死活監視の回（30分ごと）が行う。
CREATE FUNCTION public.notify_line_support_operator_revoked()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.line_support_settings WHERE singleton AND recipient_verified AND operator_id=NEW.id) THEN
    INSERT INTO public.operator_notices(key,payload) VALUES('line-support-operator-revoked:'||gen_random_uuid(),jsonb_build_object(
      'title','LINE相談の担当者から運営の権限が外れました',
      'lines',jsonb_build_array(
        jsonb_build_object('label','影響','value','お客様の相談が届いても、返信案を担当者のLINEへ送れません（返信案は管理画面に保存されます）'),
        jsonb_build_object('label','対応','value','通知を受け取る方が、運営アカウントでログインして「返信案の通知先」で連携し直してください')),
      'adminPath','/admin/line-support'));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- 知らせを記録できないことを理由に、権限を外す操作を失敗させない。相談が届いた時点の知らせは別に残る。
  RAISE WARNING 'LINE support operator notice could not be recorded: %',SQLSTATE;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.notify_line_support_operator_revoked() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trg_line_support_operator_revoked AFTER UPDATE ON public.profiles
  FOR EACH ROW WHEN (OLD.is_platform_admin AND NOT NEW.is_platform_admin)
  EXECUTE FUNCTION public.notify_line_support_operator_revoked();
COMMIT;
