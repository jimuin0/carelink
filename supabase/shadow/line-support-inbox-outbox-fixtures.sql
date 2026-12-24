-- Synthetic, transaction-rolled-back support acceptance. Never run on production.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout='20s';
DO $$ BEGIN
 IF current_database() !~ '^carelink_shadow' THEN RAISE EXCEPTION 'disposable CareLink shadow database required'; END IF;
END $$;
CREATE FUNCTION pg_temp.assert_support(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
 BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'LINE support fixture: %',label; END IF; END $$;
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
 ('cae10000-0000-4000-8000-000000000001','support-admin@example.invalid',now());
UPDATE public.profiles SET is_platform_admin=true WHERE id='cae10000-0000-4000-8000-000000000001';
UPDATE public.line_support_settings SET rollout='observe',recipient_verified=false,recipient_id=NULL,operator_id=NULL;
DO $$ DECLARE
 actor uuid:='cae10000-0000-4000-8000-000000000001';
 customer text:='U11111111111111111111111111111111';
 recipient text:='U22222222222222222222222222222222';
 lease uuid:='cae20000-0000-4000-8000-000000000001';
 delivery uuid:='cae30000-0000-4000-8000-000000000001';
 retry uuid:='cae40000-0000-4000-8000-000000000001';
 facts text:=repeat('a',64); pairhash text:=repeat('b',64); c uuid; r jsonb;
 BEGIN
 PERFORM pg_temp.assert_support(NOT has_table_privilege('anon','public.line_support_events','SELECT'),'anonymous cannot read private messages');
 PERFORM pg_temp.assert_support(NOT has_table_privilege('authenticated','public.line_support_events','SELECT'),'browser role cannot bypass admin API');
 PERFORM pg_temp.assert_support(NOT has_table_privilege('service_role','public.line_support_settings','UPDATE'),'service mutations require RPC');
 PERFORM pg_temp.assert_support(NOT has_function_privilege('anon','public.manage_line_support(uuid,text,jsonb)','EXECUTE'),'anonymous cannot mutate support');
 r:=public.accept_line_support_event('support-fixture-e1',customer,'text','support-fixture-m1','相談の原文','2030-01-01T10:00:00Z',true);
 c:=(r->>'conversation_id')::uuid;
 PERFORM pg_temp.assert_support(r->>'status'='accepted','durable event receipt');
 PERFORM pg_temp.assert_support((SELECT mode='human' FROM public.line_support_conversations WHERE id=c),'manual fence precedes generation');
 r:=public.accept_line_support_event('support-fixture-e1',customer,'text','support-fixture-m1','相談の原文','2030-01-01T10:00:00Z',true);
 PERFORM pg_temp.assert_support(r->>'status'='duplicate','redelivery deduplicated');
 BEGIN
  PERFORM public.accept_line_support_event('support-fixture-e1',customer,'text','support-fixture-m1','別の原文','2030-01-01T10:00:00Z',true);
  RAISE EXCEPTION 'event collision accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM pg_temp.assert_support(public.claim_line_support_event('support-fixture-e1',lease) IS NOT NULL,'one worker owns generation');
 PERFORM pg_temp.assert_support(public.claim_line_support_event('support-fixture-e1',lease) IS NULL,'second worker cannot own generation');
 r:=public.prepare_line_support_delivery('support-fixture-e1',lease,delivery,retry,'operator_draft',facts,'未送信の返信案','synthetic-model');
 PERFORM pg_temp.assert_support(r->>'status'='recipient_unbound','unverified recipient never receives draft');
 PERFORM pg_temp.assert_support((SELECT count(*)=1 FROM public.line_support_drafts WHERE conversation_id=c),'unbound draft retained');
 PERFORM public.manage_line_support(actor,'pair_start',jsonb_build_object('hash',pairhash));
 PERFORM pg_temp.assert_support(public.confirm_line_support_pair_candidate(pairhash,recipient),'signed personal candidate required');
 PERFORM pg_temp.assert_support(NOT public.confirm_line_support_pair_candidate(pairhash,customer),'pair code cannot be replayed');
 PERFORM public.manage_line_support(actor,'pair_confirm','{}');
 r:=public.accept_line_support_event('support-fixture-e2',customer,'text','support-fixture-m2','登録方法','2030-01-01T10:01:00Z',false);
 PERFORM pg_temp.assert_support((SELECT mode='human' FROM public.line_support_conversations WHERE id=c),'FAQ follow-up cannot escape human mode');
 PERFORM public.claim_line_support_event('support-fixture-e2',lease);
 delivery:='cae30000-0000-4000-8000-000000000002';retry:='cae40000-0000-4000-8000-000000000002';
 r:=public.prepare_line_support_delivery('support-fixture-e2',lease,delivery,retry,'customer_reply',facts,'勝手な顧客返信','policy');
 PERFORM pg_temp.assert_support(r->>'status'='human','human mode blocks automatic customer reply');
 PERFORM public.prepare_line_support_delivery('support-fixture-e2',lease,delivery,retry,'operator_draft',facts,'追記込みの案','synthetic-model');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(delivery,facts) IS NULL,'observe never sends');
 PERFORM public.manage_line_support(actor,'rollout','{"mode":"live"}');
 PERFORM pg_temp.assert_support((SELECT state='superseded' FROM public.line_support_deliveries WHERE id=delivery),'live transition cannot flush observe backlog');
 PERFORM public.accept_line_support_event('support-fixture-e3',customer,'image','support-fixture-m3','[image]','2030-01-01T10:02:00Z',true);
 PERFORM public.claim_line_support_event('support-fixture-e3',lease);
 delivery:='cae30000-0000-4000-8000-000000000003';retry:='cae40000-0000-4000-8000-000000000003';
 PERFORM public.prepare_line_support_delivery('support-fixture-e3',lease,delivery,retry,'operator_draft',facts,'運営確認用の説明','synthetic-model','お客様へ送れる文案');
 r:=public.line_support_job_status('support-fixture-e3');
 PERFORM pg_temp.assert_support(r->>'delivery_id'=delivery::text,'prepared outbox survives worker interruption');
 PERFORM pg_temp.assert_support(EXISTS(SELECT 1 FROM jsonb_array_elements(public.line_support_work(NULL)) w WHERE w->>'event_id'='support-fixture-e3'),'operator recovery finds prepared outbox');
 r:=public.claim_line_support_delivery(delivery,facts);
 PERFORM pg_temp.assert_support(r->>'retry_key'=retry::text AND r->>'recipient_id'=recipient,'persisted recipient and retry key used');
 PERFORM pg_temp.assert_support(r->>'body'='運営確認用の説明' AND r->>'proposal_body'='お客様へ送れる文案','checklist and copyable proposal remain distinct and frozen');
 PERFORM pg_temp.assert_support(public.finish_line_support_delivery(delivery,'unknown',NULL),'uncertain outcome recorded');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(delivery,facts) IS NULL,'uncertain send never automatically repeats');
 PERFORM public.accept_line_support_event('support-fixture-withdraw',customer,'unsend','support-fixture-m1','[unsend]','2030-01-01T10:03:00Z',true);
 PERFORM pg_temp.assert_support(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public.line_support_history(c)) h WHERE h->>'body'='相談の原文'),'withdrawn text excluded from model context');
 PERFORM pg_temp.assert_support((SELECT body='相談の原文' FROM public.line_support_events WHERE event_id='support-fixture-e1'),'original record preserved');
 PERFORM public.manage_line_support(actor,'rollout','{"mode":"observe"}');
 PERFORM public.accept_line_support_event('support-fixture-observe-delayed','U99999999999999999999999999999999','text','observe-delayed','登録方法','2030-01-01T10:04:00Z',false,'{}','synthetic-reply-token');
 PERFORM public.manage_line_support(actor,'rollout','{"mode":"live"}');
 PERFORM public.claim_line_support_event('support-fixture-observe-delayed',lease);
 r:=public.prepare_line_support_delivery('support-fixture-observe-delayed',lease,'cae30000-0000-4000-8000-000000000004','cae40000-0000-4000-8000-000000000004','customer_reply',facts,'確認中に受信した案内','policy');
 PERFORM pg_temp.assert_support(r->>'status'='observed','unprocessed observe receipt cannot turn into a live send after rollout changes');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery('cae30000-0000-4000-8000-000000000004',facts) IS NULL,'delayed observe generation remains unsent');
 -- A real Reply API operation freezes the one-use token; uncertainty must become human review.
 PERFORM public.accept_line_support_event('support-fixture-reply','U88888888888888888888888888888888','text','reply-message','登録方法','2030-01-01T10:05:00Z',false,'{}','synthetic-one-use-token');
 PERFORM public.claim_line_support_event('support-fixture-reply',lease);
 delivery:='cae30000-0000-4000-8000-000000000005';retry:='cae40000-0000-4000-8000-000000000005';
 r:=public.prepare_line_support_delivery('support-fixture-reply',lease,delivery,retry,'customer_reply',facts,'現在の公開案内','policy');
 PERFORM pg_temp.assert_support(r->>'status'='prepared','fresh public Reply is prepared');
 r:=public.claim_line_support_delivery(delivery,facts,'現在の公開案内');
 PERFORM pg_temp.assert_support(r->>'reply_token'='synthetic-one-use-token','one-use Reply token is frozen before network');
 PERFORM pg_temp.assert_support(public.finish_line_support_delivery(delivery,'unknown',NULL),'uncertain Reply result persists');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(delivery,facts,'現在の公開案内') IS NULL,'uncertain Reply cannot be attempted twice');
 PERFORM pg_temp.assert_support((SELECT state='pending' AND reply_fallback_reason='unknown' FROM public.line_support_events WHERE event_id='support-fixture-reply'),'uncertain Reply requeues only human review');
 PERFORM public.claim_line_support_event('support-fixture-reply',lease);
 r:=public.prepare_line_support_delivery('support-fixture-reply',lease,'cae30000-0000-4000-8000-000000000006','cae40000-0000-4000-8000-000000000006','operator_draft',facts,'履歴を確認してください','public-facts-review-v1','現在の公開案内');
 PERFORM pg_temp.assert_support(r->>'status'='prepared','human review has a distinct operation after uncertain Reply');
 -- Two unprocessed public questions must retain context instead of silently losing the first.
 PERFORM public.accept_line_support_event('support-fixture-sequence-a','U77777777777777777777777777777777','text','sequence-a','登録方法','2030-01-01T10:06:00Z',false,'{}','first-token');
 PERFORM public.accept_line_support_event('support-fixture-sequence-b','U77777777777777777777777777777777','text','sequence-b','掲載料','2030-01-01T10:07:00Z',false,'{}','second-token');
 PERFORM pg_temp.assert_support((SELECT c.mode='human' FROM public.line_support_conversations c JOIN public.line_support_events e ON e.conversation_id=c.id WHERE e.event_id='support-fixture-sequence-b'),'unresolved preceding message forces contextual human review');
 BEGIN
  PERFORM public.accept_line_support_events(jsonb_build_array(
   jsonb_build_object('event_id','support-fixture-rollback','line_user_id',customer,'message_type','text','message_id','batch-message','body','原文','occurred_at','2030-01-01T11:00:00Z'),
   jsonb_build_object('event_id','support-fixture-invalid','line_user_id','invalid','message_type','text','body','原文','occurred_at','2030-01-01T11:01:00Z')));
  RAISE EXCEPTION 'invalid batch accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM pg_temp.assert_support(NOT EXISTS(SELECT 1 FROM public.line_support_events WHERE event_id='support-fixture-rollback'),'batch failure rolls preceding event back');
 END $$;
-- 担当者が有効・権限なし・担当者なしの3通り（2026年12月23日）。返信案を失わず、運営への知らせを1件だけ残す。
DO $$ DECLARE
 actor uuid:='cae10000-0000-4000-8000-000000000001';
 lease uuid:='cae20000-0000-4000-8000-000000000009';
 facts text:=repeat('a',64); r jsonb; c uuid; d uuid; n integer; v integer; notice public.operator_notices;
 BEGIN
 PERFORM pg_temp.assert_support((SELECT array_agg(key) FROM public.operator_notices WHERE key LIKE 'line-support-operator%')=ARRAY['line-support-operator:support-fixture-e3'],'observe mode and customer replies raise nothing; only the uncertain operator push does');
 PERFORM pg_temp.assert_support(NOT has_function_privilege('service_role','public.enqueue_line_support_operator_notice(text,uuid,boolean)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.enqueue_line_support_operator_notice(text,uuid,boolean)','EXECUTE')
  AND NOT has_function_privilege('anon','public.enqueue_line_support_operator_notice(text,uuid,boolean)','EXECUTE')
  AND NOT has_function_privilege('anon','public.notify_line_support_operator_revoked()','EXECUTE'),'operator notice helpers are internal');
 PERFORM pg_temp.assert_support(NOT has_function_privilege('anon','public.prepare_line_support_delivery(text,uuid,uuid,uuid,text,text,text,text,text)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.claim_line_support_delivery(uuid,text,text)','EXECUTE')
  AND has_function_privilege('service_role','public.claim_line_support_delivery(uuid,text,text)','EXECUTE'),'replaced functions keep their privileges');

 -- 正常：担当者が有効なら従来どおり送信待ちを取り出せて、知らせは作らない。
 PERFORM public.accept_line_support_event('support-operator-ok','U'||repeat('a',32),'text','operator-ok','相談','2030-01-02T10:00:00Z',true);
 PERFORM public.claim_line_support_event('support-operator-ok',lease);
 d:='cae30000-0000-4000-8000-000000000011';
 r:=public.prepare_line_support_delivery('support-operator-ok',lease,d,'cae40000-0000-4000-8000-000000000011','operator_draft',facts,'通知','synthetic-model','文案');
 PERFORM pg_temp.assert_support(r->>'status'='prepared','valid operator is prepared');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(d,facts)->>'id'=d::text,'valid operator delivery is claimed');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(d,facts) IS NULL,'valid operator delivery is claimed only once');
 PERFORM pg_temp.assert_support((public.line_support_job_status('support-operator-ok')->>'operator_notice')='false','valid operator has no notice');
 PERFORM pg_temp.assert_support((public.read_line_support(actor)->'settings'->>'operator_active')='true','valid operator is shown as active');

 -- 権限なし（準備の後に外れた）：取り消す前に知らせを残す。
 PERFORM public.accept_line_support_event('support-operator-late','U'||repeat('b',32),'text','operator-late','秘密の相談文','2030-01-02T10:01:00Z',true);
 PERFORM public.claim_line_support_event('support-operator-late',lease);
 d:='cae30000-0000-4000-8000-000000000012';
 r:=public.prepare_line_support_delivery('support-operator-late',lease,d,'cae40000-0000-4000-8000-000000000012','operator_draft',facts,'通知','synthetic-model','秘密の文案');
 PERFORM pg_temp.assert_support(r->>'status'='prepared','operator valid at preparation');
 UPDATE public.profiles SET is_platform_admin=false WHERE id=actor;
 SELECT count(*) INTO n FROM public.operator_notices WHERE key LIKE 'line-support-operator-revoked:%';
 PERFORM pg_temp.assert_support(n=1,'revoking the current operator raises one notice');
 UPDATE public.profiles SET is_platform_admin=false WHERE id=actor;
 SELECT count(*) INTO n FROM public.operator_notices WHERE key LIKE 'line-support-operator-revoked:%';
 PERFORM pg_temp.assert_support(n=1,'an unchanged permission raises nothing');
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(d,facts) IS NULL,'revoked operator never receives a draft');
 PERFORM pg_temp.assert_support((SELECT state='superseded' AND attempts=0 FROM public.line_support_deliveries WHERE id=d),'revoked delivery was never attempted');
 PERFORM pg_temp.assert_support((public.line_support_job_status('support-operator-late')->>'operator_notice')='true','late revocation is reported to the worker');
 PERFORM pg_temp.assert_support(EXISTS(SELECT 1 FROM public.line_support_drafts WHERE id=d AND body='秘密の文案'),'late revocation keeps the draft');
 SELECT * INTO notice FROM public.operator_notices WHERE key='line-support-operator:support-operator-late';
 PERFORM pg_temp.assert_support(notice.payload->'lines'->0->>'value'='LINE相談の担当者に運営の権限がありません' AND notice.payload->>'adminPath'='/admin/line-support','notice explains the reason');
 PERFORM pg_temp.assert_support(notice.payload::text !~ '秘密|U[0-9a-f]{32}','notice has no customer text or LINE identity');

 -- 権限なし（受信の時点で外れている）：送信待ちを作らず、返信案と知らせを残す。
 PERFORM public.accept_line_support_event('support-operator-revoked','U'||repeat('c',32),'text','operator-revoked','相談','2030-01-02T10:02:00Z',true);
 PERFORM public.claim_line_support_event('support-operator-revoked',lease);
 d:='cae30000-0000-4000-8000-000000000013';
 r:=public.prepare_line_support_delivery('support-operator-revoked',lease,d,'cae40000-0000-4000-8000-000000000013','operator_draft',facts,'通知','synthetic-model','文案');
 PERFORM pg_temp.assert_support(r->>'status'='operator_unavailable' AND NOT r ? 'delivery_id','revoked operator is reported without a delivery');
 PERFORM pg_temp.assert_support(EXISTS(SELECT 1 FROM public.line_support_drafts WHERE id=d) AND NOT EXISTS(SELECT 1 FROM public.line_support_deliveries WHERE id=d),'revoked operator keeps only the draft');
 r:=public.line_support_job_status('support-operator-revoked');
 PERFORM pg_temp.assert_support(r->>'state'='done' AND r->>'delivery_id' IS NULL AND (r->>'operator_notice')='true','revoked event ends once and is reported');
 PERFORM pg_temp.assert_support(public.claim_line_support_event('support-operator-revoked',lease) IS NULL,'revoked event is not generated twice');

 -- お客様への自動返信は、担当者が無効でも従来どおり動き、知らせを作らない。
 PERFORM public.accept_line_support_event('support-operator-customer','U'||repeat('d',32),'text','operator-customer','登録方法','2030-01-02T10:03:00Z',false,'{}','customer-token');
 PERFORM public.claim_line_support_event('support-operator-customer',lease);
 d:='cae30000-0000-4000-8000-000000000014';
 r:=public.prepare_line_support_delivery('support-operator-customer',lease,d,'cae40000-0000-4000-8000-000000000014','customer_reply',facts,'公開案内','policy');
 PERFORM pg_temp.assert_support(r->>'status'='prepared' AND public.claim_line_support_delivery(d,facts,'公開案内')->>'reply_token'='customer-token','customer reply does not depend on the operator');
 PERFORM pg_temp.assert_support((public.line_support_job_status('support-operator-customer')->>'operator_notice')='false','customer reply raises no notice');

 -- 管理画面：別の運営が見ると、担当者が無効なことと未通知の相談が分かる。
 INSERT INTO auth.users(id,email,email_confirmed_at) VALUES('cae10000-0000-4000-8000-000000000002','support-admin-2@example.invalid',now());
 UPDATE public.profiles SET is_platform_admin=true WHERE id='cae10000-0000-4000-8000-000000000002';
 r:=public.read_line_support('cae10000-0000-4000-8000-000000000002');
 PERFORM pg_temp.assert_support((r->'settings'->>'operator_active')='false' AND (r->'settings'->>'recipient_verified')='true','console sees the revoked operator');
 SELECT conversation_id INTO c FROM public.line_support_events WHERE event_id='support-operator-revoked';
 PERFORM pg_temp.assert_support(EXISTS(SELECT 1 FROM jsonb_array_elements(r->'conversations') x WHERE x->>'id'=c::text AND (x->>'operator_notice')='true'),'console marks the unnotified consultation');
 r:=public.read_line_support('cae10000-0000-4000-8000-000000000002',c);
 PERFORM pg_temp.assert_support((r->'events'->0->>'operator_notice')='true' AND jsonb_array_length(r->'drafts')=1,'console detail shows the reason and the draft');
 UPDATE public.profiles SET is_platform_admin=false WHERE id='cae10000-0000-4000-8000-000000000002';
 SELECT count(*) INTO n FROM public.operator_notices WHERE key LIKE 'line-support-operator-revoked:%';
 PERFORM pg_temp.assert_support(n=1,'revoking an unrelated administrator raises nothing');

 -- 権限を戻すと従来どおり送れる。相談が古くなった取り消しでは知らせない。
 UPDATE public.profiles SET is_platform_admin=true WHERE id=actor;
 PERFORM public.accept_line_support_event('support-operator-stale','U'||repeat('e',32),'text','operator-stale','相談','2030-01-02T10:04:00Z',true);
 PERFORM public.claim_line_support_event('support-operator-stale',lease);
 d:='cae30000-0000-4000-8000-000000000015';
 PERFORM public.prepare_line_support_delivery('support-operator-stale',lease,d,'cae40000-0000-4000-8000-000000000015','operator_draft',facts,'通知','synthetic-model','文案');
 PERFORM public.accept_line_support_event('support-operator-stale-2','U'||repeat('e',32),'text','operator-stale-2','追記','2030-01-02T10:05:00Z',true);
 UPDATE public.line_support_settings SET recipient_verified=false,recipient_id=NULL,operator_id=NULL WHERE singleton;
 PERFORM pg_temp.assert_support(public.claim_line_support_delivery(d,facts) IS NULL
  AND NOT EXISTS(SELECT 1 FROM public.operator_notices WHERE key LIKE 'line-support-operator:support-operator-stale%'),'a stale draft raises no notice even without an operator');

 -- 担当者なし：返信案を残し、知らせる。
 PERFORM public.accept_line_support_event('support-operator-none','U'||repeat('f',32),'text','operator-none','相談','2030-01-02T10:06:00Z',true);
 PERFORM public.claim_line_support_event('support-operator-none',lease);
 d:='cae30000-0000-4000-8000-000000000016';
 r:=public.prepare_line_support_delivery('support-operator-none',lease,d,'cae40000-0000-4000-8000-000000000016','operator_draft',facts,'通知','synthetic-model','文案');
 PERFORM pg_temp.assert_support(r->>'status'='recipient_unbound' AND EXISTS(SELECT 1 FROM public.line_support_drafts WHERE id=d),'missing operator keeps the draft');
 SELECT * INTO notice FROM public.operator_notices WHERE key='line-support-operator:support-operator-none';
 PERFORM pg_temp.assert_support(notice.payload->'lines'->0->>'value'='LINE相談の担当者が連携されていません','missing operator is reported');
 PERFORM pg_temp.assert_support((public.read_line_support(actor)->'settings'->>'operator_active')='false','missing operator is not active');

 -- 運営への送信待ちから取り出せて、Slack に届いた後はその場の送信を求めない。
 SELECT count(*) INTO v FROM public.claim_operator_notices(now(),10,ARRAY['line-support-operator:support-operator-none']);
 PERFORM pg_temp.assert_support(v=1,'notice is deliverable through the existing outbox');
 UPDATE public.operator_notices SET slack_sent_at=now() WHERE key='line-support-operator:support-operator-none';
 PERFORM pg_temp.assert_support((public.line_support_job_status('support-operator-none')->>'operator_notice')='false','a delivered notice is not requested again');
 SELECT count(*) INTO n FROM public.operator_notices WHERE key LIKE 'line-support-operator:support-operator-%';
 PERFORM pg_temp.assert_support(n=3,'exactly one notice per affected event');
 END $$;
-- 担当者が有効でも届かない経路：送信の失敗・結果不明・ブロック中・途中で止まった相談・返信案の作成失敗。
DO $$ DECLARE
 actor uuid:='cae10000-0000-4000-8000-000000000001'; recipient text:='U'||repeat('9',31)||'0';
 lease uuid:='cae20000-0000-4000-8000-000000000031'; facts text:=repeat('a',64);
 k text; d uuid; n integer; r jsonb; notice public.operator_notices; i integer:=0; later timestamptz:=now()+interval '11 minutes';
 BEGIN
 PERFORM pg_temp.assert_support(NOT has_function_privilege('service_role','public.enqueue_line_support_delivery_notice(text,uuid,text,timestamptz)','EXECUTE')
  AND NOT has_function_privilege('anon','public.enqueue_stalled_line_support_notices(timestamptz)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.enqueue_stalled_line_support_notices(timestamptz)','EXECUTE')
  AND has_function_privilege('service_role','public.enqueue_stalled_line_support_notices(timestamptz)','EXECUTE'),'stalled check is server only');
 DELETE FROM public.operator_notices;
 UPDATE public.line_support_deliveries SET state='superseded' WHERE state IN ('pending','sending');
 UPDATE public.line_support_events SET state='done' WHERE state IN ('pending','processing');
 UPDATE public.profiles SET is_platform_admin=true WHERE id=actor;
 UPDATE public.line_support_settings SET rollout='live',operator_id=actor,recipient_id=recipient,recipient_verified=true WHERE singleton;
 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(later)=0,'nothing stalled means no notice');

 FOREACH k IN ARRAY ARRAY['accepted','failed','unknown','blocked','waiting','sending','stale','pending','reply'] LOOP
  i:=i+1; d:=('cae30000-0000-4000-8000-0000000001'||lpad(i::text,2,'0'))::uuid;
  IF k='blocked' THEN PERFORM public.accept_line_support_event('support-gap-op-block',recipient,'unfollow',NULL,'[unfollow]','2030-01-03T10:00:00Z',true); END IF;
  PERFORM public.accept_line_support_event('support-gap-'||k,'U'||repeat('0',30)||lpad(i::text,2,'0'),'text','gap-'||k,'秘密の相談','2030-01-03T10:00:00Z',k<>'reply','{}',CASE WHEN k='reply' THEN 'gap-token' END);
  CONTINUE WHEN k='pending';
  PERFORM public.claim_line_support_event('support-gap-'||k,lease);
  PERFORM public.prepare_line_support_delivery('support-gap-'||k,lease,d,gen_random_uuid(),CASE WHEN k='reply' THEN 'customer_reply' ELSE 'operator_draft' END,facts,'通知','synthetic-model',CASE WHEN k<>'reply' THEN '文案' END);
  CONTINUE WHEN k='waiting';
  PERFORM pg_temp.assert_support(public.claim_line_support_delivery(d,facts,CASE WHEN k='reply' THEN '通知' END) IS NOT NULL,k||' is attempted once');
  CONTINUE WHEN k IN ('sending','reply');
  IF k='stale' THEN PERFORM public.accept_line_support_event('support-gap-stale-2','U'||repeat('0',30)||lpad(i::text,2,'0'),'text','gap-stale-2','追記','2030-01-03T10:01:00Z',true);
   UPDATE public.line_support_events SET state='done' WHERE event_id='support-gap-stale-2'; END IF;
  PERFORM pg_temp.assert_support(public.finish_line_support_delivery(d,CASE WHEN k='blocked' THEN 'accepted' WHEN k='stale' THEN 'failed' ELSE k END,NULL),k||' outcome recorded');
  PERFORM pg_temp.assert_support(NOT public.finish_line_support_delivery(d,'failed',NULL),k||' outcome cannot be replaced');
  IF k='blocked' THEN PERFORM public.accept_line_support_event('support-gap-op-follow',recipient,'follow',NULL,'[follow]','2030-01-03T10:02:00Z',true); END IF;
 END LOOP;
 PERFORM pg_temp.assert_support((SELECT array_agg(key ORDER BY key) FROM public.operator_notices)
  =ARRAY['line-support-operator:support-gap-blocked','line-support-operator:support-gap-failed','line-support-operator:support-gap-unknown'],'only undelivered current drafts are reported at once');
 PERFORM pg_temp.assert_support((SELECT payload->'lines'->0->>'value' FROM public.operator_notices WHERE key LIKE '%gap-blocked')='担当者が公式LINEをブロックしています','a block is reported even though LINE accepted the message');
 PERFORM pg_temp.assert_support((public.line_support_job_status('support-gap-failed')->>'operator_notice')='true' AND (public.line_support_job_status('support-gap-accepted')->>'operator_notice')='false','worker sends only the reported case');

 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(now()+interval '9 minutes')=0,'work in progress is not reported');
 UPDATE public.line_support_settings SET rollout='observe' WHERE singleton;
 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(later)=0,'observation mode reports nothing');
 UPDATE public.line_support_settings SET rollout='live' WHERE singleton;
 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(now()+interval '8 days')=0,'old cases are not reported late');
 UPDATE public.line_support_conversations SET mode='closed' WHERE id=(SELECT conversation_id FROM public.line_support_events WHERE event_id='support-gap-pending');
 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(later)=3,'waiting, sending and reply are reported, closed is not');
 UPDATE public.line_support_conversations SET mode='human' WHERE id=(SELECT conversation_id FROM public.line_support_events WHERE event_id='support-gap-pending');
 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(later)=1,'an unprocessed case is reported');
 PERFORM pg_temp.assert_support(public.enqueue_stalled_line_support_notices(later)=0,'each case is reported once');
 SELECT count(*) INTO n FROM public.operator_notices WHERE key IN ('line-support-operator:support-gap-waiting','line-support-operator:support-gap-sending','line-support-operator:support-gap-reply','line-support-operator:support-gap-pending');
 PERFORM pg_temp.assert_support(n=4 AND (SELECT payload->>'title' FROM public.operator_notices WHERE key LIKE '%gap-waiting')='LINE相談の返信案を担当者のLINEへ送れずに止まっています'
  AND (SELECT payload->>'title' FROM public.operator_notices WHERE key LIKE '%gap-reply')='LINE相談の処理が途中で止まっています','each reason has its own explanation');
 PERFORM pg_temp.assert_support((SELECT state='pending' FROM public.line_support_deliveries WHERE id='cae30000-0000-4000-8000-000000000105')
  AND public.claim_line_support_delivery('cae30000-0000-4000-8000-000000000105',facts) IS NOT NULL,'a waiting draft can still be sent once when the quota returns');

 -- 返信案を作れなかったとき：同じトランザクションで記録し、その場で送る5分間は死活監視に渡さない。
 PERFORM public.accept_line_support_event('support-gap-fallback','U'||repeat('0',30)||'20','text','gap-fallback','秘密の相談','2030-01-03T10:00:00Z',true);
 PERFORM public.claim_line_support_event('support-gap-fallback',lease);
 r:=public.complete_line_support_without_delivery('support-gap-fallback',lease,'cae30000-0000-4000-8000-000000000120',facts,'固定文','fallback-notice-v1');
 PERFORM pg_temp.assert_support(r->>'status'='completed' AND public.complete_line_support_without_delivery('support-gap-fallback',lease,gen_random_uuid(),facts,'固定文','fallback-notice-v1')->>'status'='stale','fallback completes once');
 SELECT count(*) INTO n FROM public.claim_operator_notices(now(),10,ARRAY['line-support-operator:support-gap-fallback']);
 PERFORM pg_temp.assert_support(n=0,'the scheduled run does not race the immediate post');
 UPDATE public.operator_notices SET claimed_at=NULL WHERE key='line-support-operator:support-gap-fallback' AND sent_at IS NULL;
 SELECT count(*) INTO n FROM public.claim_operator_notices(now(),10,ARRAY['line-support-operator:support-gap-fallback']);
 PERFORM pg_temp.assert_support(n=1,'a failed post is released to the outbox');
 SELECT count(*) INTO n FROM public.claim_operator_notices(now()+interval '6 minutes',10,ARRAY['line-support-operator:support-gap-fallback']);
 PERFORM pg_temp.assert_support(n=1,'an interrupted post is retried after the mark expires');
 PERFORM pg_temp.assert_support(NOT EXISTS(SELECT 1 FROM public.operator_notices o WHERE o.payload::text ~ '秘密|文案|固定文|gap-token|U[0-9a-f]{32}'),'notices carry no private text');
 END $$;
ROLLBACK;
