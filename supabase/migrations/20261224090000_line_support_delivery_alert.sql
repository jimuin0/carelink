-- LINE相談：担当者が有効でも運営へ知らせが届かないまま止まる経路を塞ぐ（20261223090000 の続き）。
--  1. 担当者のLINEへの送信が失敗・結果不明になった、又は担当者が公式LINEをブロックしている
--     （LINE はブロック中の宛先にも受付済みを返すので、送信の結果だけでは分からない）
--  2. 送信枠の不足や受信処理の中断で、相談が10分以上途中で止まっている
--  3. 返信案を自動作成できず、その場の Slack 通知も届かなかった
-- いずれも既存の運営への通知の送信待ち（operator_notices）に、相談のイベントごとに1回だけ記録する。
-- ここでは何も送信しない。既存の行も書き換えない。お客様への自動返信の動きは変えない。
BEGIN;
DO $guard$ BEGIN
  IF to_regclass('public.facility_profiles') IS NULL
     OR to_regprocedure('public.enqueue_line_support_operator_notice(text,uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'CareLink database with the LINE support operator alert required';
  END IF;
END $guard$;

-- 鍵は担当者が無効なときの知らせと同じ（1つの相談で2回知らせない）。記録したら true、記録済みなら false。
-- p_claimed_at：その場で別に送る呼び出し元が、死活監視の送信と重ならないよう「送信中」の印を付ける（印は5分で切れる）。
-- お客様の文面・LINEのID・返信案の本文は入れない。
CREATE FUNCTION public.enqueue_line_support_delivery_notice(p_event_id text,p_conversation_id uuid,p_reason text,p_claimed_at timestamptz DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v_title text; v_reason text; v_action text:='管理画面で相談と返信案を確認し、公式LINEの履歴を見てから返信してください';
BEGIN
  CASE p_reason
    WHEN 'failed' THEN v_title:='LINE相談の返信案を担当者のLINEへ送れませんでした'; v_reason:='LINEへの送信が失敗しました';
    WHEN 'unknown' THEN v_title:='LINE相談の返信案が担当者のLINEへ届いていない可能性があります'; v_reason:='LINEへの送信の結果を確認できませんでした';
    WHEN 'recipient_blocked' THEN v_title:='LINE相談の返信案が担当者のLINEへ届いていません'; v_reason:='担当者が公式LINEをブロックしています';
      v_action:=v_action||'。担当者は公式LINEのブロックを解除してください';
    WHEN 'waiting' THEN v_title:='LINE相談の返信案を担当者のLINEへ送れずに止まっています'; v_reason:='LINEの月の送信枠の不足などで、まだ送れていません';
    WHEN 'stalled' THEN v_title:='LINE相談の処理が途中で止まっています'; v_reason:='相談を受け取りましたが、自動案内又は返信案の作成が終わったことを確認できません';
    WHEN 'draft_unavailable' THEN v_title:='LINE相談の返信案を自動作成できませんでした'; v_reason:='返信案の自動作成を利用できませんでした';
      v_action:='管理画面で相談の内容を確認し、公式LINEから返信してください';
    ELSE RAISE EXCEPTION 'Invalid notice reason' USING ERRCODE='22023';
  END CASE;
  INSERT INTO public.operator_notices(key,payload,claimed_at) VALUES('line-support-operator:'||p_event_id,jsonb_build_object(
    'title',v_title,
    'lines',jsonb_build_array(
      jsonb_build_object('label','理由','value',v_reason),
      jsonb_build_object('label','相談','value',left(p_conversation_id::text,8)),
      jsonb_build_object('label','対応','value',v_action)),
    'adminPath','/admin/line-support'),p_claimed_at)
  ON CONFLICT(key) DO NOTHING;
  RETURN FOUND;
END $fn$;
REVOKE ALL ON FUNCTION public.enqueue_line_support_delivery_notice(text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- 変更点：担当者宛ての送信が失敗・結果不明、又は担当者が公式LINEをブロック中なら、結果の記録と同じトランザクションで知らせる。
-- 新しい相談が届いて古くなった返信案では知らせない（新しい相談の側で扱う）。お客様宛ての分岐は変えない。
CREATE OR REPLACE FUNCTION public.finish_line_support_delivery(p_delivery_id uuid,p_state text,p_request_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d public.line_support_deliveries; c public.line_support_conversations; v_reason text;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('accepted','unknown','failed') THEN
    RAISE EXCEPTION 'Invalid delivery outcome' USING ERRCODE='22023';
  END IF;
  PERFORM 1 FROM public.line_support_settings WHERE singleton FOR UPDATE;
  SELECT * INTO d FROM public.line_support_deliveries WHERE id=p_delivery_id FOR UPDATE;
  IF NOT FOUND OR d.state<>'sending' THEN RETURN false; END IF;
  UPDATE public.line_support_deliveries SET state=p_state,provider_request_id=p_request_id WHERE id=p_delivery_id;
  IF d.kind='customer_reply' AND p_state IN ('failed','unknown') THEN
    SELECT * INTO c FROM public.line_support_conversations WHERE id=d.conversation_id FOR UPDATE;
    IF c.revision=d.conversation_revision AND NOT c.blocked THEN
      UPDATE public.line_support_conversations SET mode='human' WHERE id=c.id;
      UPDATE public.line_support_events SET state='pending',lease_id=NULL,lease_until=NULL,reply_fallback_reason=p_state
        WHERE conversation_id=c.id AND revision=c.revision;
    END IF;
  END IF;
  IF d.kind='operator_draft' THEN
    v_reason:=CASE
      WHEN EXISTS(SELECT 1 FROM public.line_support_conversations r WHERE r.line_user_id=d.recipient_id AND r.blocked) THEN 'recipient_blocked'
      WHEN p_state<>'accepted' THEN p_state END;
    IF v_reason IS NOT NULL THEN
      PERFORM public.enqueue_line_support_delivery_notice(e.event_id,k.id,v_reason)
        FROM public.line_support_conversations k JOIN public.line_support_events e ON e.conversation_id=k.id AND e.revision=k.revision
        WHERE k.id=d.conversation_id AND k.revision=d.conversation_revision AND NOT k.blocked;
    END IF;
  END IF;
  RETURN true;
END $fn$;

-- 変更点：返信案を作れなかったことを、その場の Slack 通知の成否によらず送信待ちに記録する。
-- その場で送る間（5分）は死活監視が取り出さない。届いたらアプリが送信済みにし、届かなければ死活監視が送り直す。
CREATE OR REPLACE FUNCTION public.complete_line_support_without_delivery(p_event_id text,p_lease_id uuid,p_draft_id uuid,p_knowledge_revision text,p_body text,p_model_version text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE e public.line_support_events; c public.line_support_conversations;
BEGIN
  IF p_body IS NULL OR length(p_body) NOT BETWEEN 1 AND 2400 THEN
    RAISE EXCEPTION 'Invalid notice' USING ERRCODE='22023'; END IF;
  SELECT * INTO e FROM public.line_support_events WHERE event_id=p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','stale'); END IF;
  SELECT * INTO c FROM public.line_support_conversations WHERE id=e.conversation_id FOR UPDATE;
  IF e.state<>'processing' OR e.lease_id IS DISTINCT FROM p_lease_id OR e.lease_until<=now()
     OR c.revision<>e.revision OR c.blocked THEN RETURN jsonb_build_object('status','stale'); END IF;
  INSERT INTO public.line_support_drafts(id,conversation_id,conversation_revision,knowledge_revision,body,model_version)
    VALUES(p_draft_id,c.id,c.revision,p_knowledge_revision,p_body,p_model_version);
  UPDATE public.line_support_conversations SET mode='human' WHERE id=c.id;
  UPDATE public.line_support_events SET state='done',lease_id=NULL,lease_until=NULL WHERE event_id=p_event_id;
  PERFORM public.enqueue_line_support_delivery_notice(e.event_id,c.id,'draft_unavailable',now());
  RETURN jsonb_build_object('status','completed','draft_id',p_draft_id);
END $fn$;

-- 途中で止まっている相談を送信待ちに積む（死活監視の回ごと）。積んだ件数を返す。
-- 受信処理の再試行（2分おき）が続いていても、10分たって終わっていなければ1回だけ知らせる。
-- 対象は実際に送る状態（live）で受け取った、最新で、対応済みでもブロック中でもない相談。7日より古いものは今さら知らせない。
-- 送信待ちの返信案は取り消さない（枠が戻れば従来どおり送られる）。
CREATE FUNCTION public.enqueue_stalled_line_support_notices(p_now timestamptz)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  SELECT count(*) FILTER (WHERE public.enqueue_line_support_delivery_notice(q.event_id,q.conversation_id,q.reason))::integer
  FROM (
    SELECT e.event_id,e.conversation_id,
      CASE WHEN d.kind='operator_draft' AND d.state='pending' THEN 'waiting' WHEN d.kind='operator_draft' THEN 'unknown' ELSE 'stalled' END AS reason
    FROM public.line_support_settings s CROSS JOIN public.line_support_events e
    JOIN public.line_support_conversations c ON c.id=e.conversation_id AND c.revision=e.revision
    LEFT JOIN LATERAL (
      SELECT x.kind,x.state FROM public.line_support_deliveries x
      WHERE x.conversation_id=c.id AND x.conversation_revision=c.revision
        AND ((x.state='pending' AND x.created_at<=p_now-interval '10 minutes')
          OR (x.state='sending' AND x.last_attempt_at<=p_now-interval '10 minutes'))
      ORDER BY x.created_at DESC LIMIT 1) d ON true
    WHERE s.singleton AND s.rollout='live' AND e.send_allowed_at_receipt AND NOT c.blocked AND c.mode<>'closed'
      AND e.message_type NOT IN ('unfollow','unsend','follow')
      AND e.received_at BETWEEN p_now-interval '7 days' AND p_now-interval '10 minutes'
      AND (e.state IN ('pending','processing') OR d.kind IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM public.operator_notices n WHERE n.key='line-support-operator:'||e.event_id)
  ) q;
$fn$;
REVOKE ALL ON FUNCTION public.enqueue_stalled_line_support_notices(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_stalled_line_support_notices(timestamptz) TO service_role;
COMMIT;
