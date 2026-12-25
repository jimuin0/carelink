import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('./Inbox.gs',import.meta.url),'utf8');
const { collectInbox, reportOverdue } = vm.runInNewContext(source + '\n({collectInbox, reportOverdue})');
const day = 86400000;
const address = 'shop@example.invalid';
const message = (id, time, labels, headers) => ({ id, internalDate: String(time), labelIds: labels,
  payload: { headers: Object.entries(headers).map(([name,value]) => ({ name,value })) } });
const incoming = message('a',1,[],{From: address,'Message-ID':'<a>'});
const reply = message('b',2,['SENT'],{To: address,'In-Reply-To':'<a>'});
function apiFor(messages) {
  return {
    Labels: { list: () => ({ labels: [{id:'closed',name:'CareLink/対応済み'},{id:'skip',name:'CareLink/返信不要'}] }) },
    Messages: { list: (_, options) => {
      assert.match(options.q,/support@carelink-jp\.com/);
      return options.pageToken ? {messages: [{id:'a',threadId:'1'}]} :
        {messages: messages.filter(m=>m.id!=='b').map(m=>({id:m.id,threadId:'1'})), nextPageToken:'page2'};
    } },
    Threads: { get: (_, id, opts) => {
      assert.equal(id,'1');
      assert.equal(opts.format,'metadata');
      assert.doesNotMatch(opts.fields,/body|snippet/);
      return { messages };
    } },
  };
}
test('直接の返信だけで解決し、同じスレッドの追加問い合わせを追跡',()=>{
  assert.equal(collectInbox(apiFor([incoming,reply])).length,0);
  const next = message('c',3,[],{From:address,'Message-ID':'<c>'});
  assert.equal(collectInbox(apiFor([incoming,reply,next]))[0].id,'c');
});
for (const [kind,other] of Object.entries({
  draft:{...reply,labelIds:['DRAFT']}, read:incoming, old:{...reply,internalDate:'1'},
  auto:message('b',2,['SENT'],{To:address,'In-Reply-To':'<a>','Auto-Submitted':'auto-replied'}),
  unrelated:message('b',2,['SENT'],{To:address}), wrong:message('b',2,['SENT'],{To:'other@example.invalid','In-Reply-To':'<a>'}),
})) test(kind+' は返信に数えない',()=>assert.equal(collectInbox(apiFor([incoming,other]))[0].id,'a'));
test('手動完了と返信不要のラベルを受信単位で判定',()=>{
  for(const label of ['closed','skip']) assert.equal(collectInbox(apiFor([{...incoming,labelIds:[label]}])).length,0);
});
test('欠損やページ循環で結果をゼロにしない',()=>{
  assert.throws(()=>collectInbox(apiFor([])),/incomplete/);
  const api=apiFor([incoming]);
  api.Messages.list=()=>({messages:[],nextPageToken:'cycle'});
  assert.throws(()=>collectInbox(api),/pagination/);
});
test('24/48/72時間と以降の日次通知、送信失敗と同日重複、古い記録だけの掃除',()=>{
  const map=new Map([['other','keep']]);
  const state={getProperty:k=>map.get(k),setProperties:o=>Object.entries(o).forEach(([k,v])=>map.set(k,v)),
    getKeys:()=>[...map.keys()],deleteProperty:k=>map.delete(k)};
  const pending=collectInbox(apiFor([incoming]));
  const posts=[];
  const run=t=>reportOverdue(pending,t,state,text=>posts.push(text));
  assert.equal(run(day),0);
  assert.throws(()=>reportOverdue(pending,day+1,state,()=>{throw Error('offline')}));
  for(const n of [1,2,3,4]){
    assert.equal(run(day*n+1),1);
    assert.equal(run(day*n+2),0);
  }
  assert.match(posts[0],/24時間以上48時間未満 1件/);
  assert.match(posts[1],/48時間以上72時間未満 1件/);
  assert.match(posts[3],/72時間以上 1件/);
  assert.ok(posts.every(p=>!p.includes(address)));
  reportOverdue([],5*day,state,()=>assert.fail());
  assert.deepEqual([...map.keys()],['other']);
});

function mockJob({ mismatch=false, status=200, body='ok', offline=false, acquired=true, api=apiFor([incoming]) }={}) {
  api.getProfile=()=>({emailAddress:mismatch?'other@example.invalid':address});
  const config=new Map([['SUPPORT_GMAIL_ACCOUNT',address],
    ['SUPPORT_SLACK_WEBHOOK',['https://hooks.slack.com','services','mock','example','test'].join('/')]]);
  const results={released:0,posts:[],config};
  const dependencies={
    Gmail:{Users:api},
    LockService:{getScriptLock:()=>({tryLock:()=>acquired,releaseLock:()=>results.released++})},
    PropertiesService:{getScriptProperties:()=>({
      getProperty:k=>config.get(k),getKeys:()=>[...config.keys()],deleteProperty:k=>config.delete(k),
      setProperties:o=>Object.entries(o).forEach(([k,v])=>config.set(k,v)),
    })},
    UrlFetchApp:{fetch:(_,params)=>{
      results.posts.push(params);
      if(offline)throw Error('confidential');
      return {getResponseCode:()=>status,getContentText:()=>body};
    }},
  };
  results.run=vm.runInNewContext(source+'\ncheckSupportInbox',dependencies);
  results.preview=vm.runInNewContext(source+'\npreviewSupportInbox',{...dependencies,console:{log:()=>{}}});
  return results;
}
test('運営の宛先とアカウントを照合し、二重実行を防ぐ',()=>{
  const job=mockJob();
  assert.equal(job.run(),1);
  assert.equal(job.run(),0);
  assert.equal(job.released,2);
  assert.equal(job.posts.length,1);
  assert.equal(job.posts[0].followRedirects,false);
  assert.ok(!job.posts[0].payload.includes(address));
  for(const opts of [{mismatch:true},{acquired:false}]){
    const blocked=mockJob(opts);
    assert.throws(blocked.run);
    assert.equal(blocked.posts.length,0);
  }
  job.config.set('SUPPORT_SLACK_WEBHOOK','https://example.invalid');
  assert.throws(job.run,/configuration/);
});
test('Slackからの成功確認がない場合は通知済みにしない',()=>{
  for(const opts of [{status:429},{body:'invalid'},{offline:true}]){
    const job=mockJob(opts);
    assert.throws(job.run,/^Error: Slack (request failed|did not confirm)$/);
    assert.equal(job.released,1);
    assert.ok(!job.config.has('notice.a'));
  }
});
test('初回確認は件数だけ。外部送信やラベル操作のAPIを渡さずに実行できる',()=>{
  const api=apiFor([incoming]);
  api.getProfile=()=>({emailAddress:address});
  const output=[];
  const run=vm.runInNewContext(source+'\npreviewSupportInbox',{
    PropertiesService:{getScriptProperties:()=>({getProperty:()=>address})},
    Gmail:{Users:api},console:{log:v=>output.push(v)},
  });
  assert.deepEqual([...run()],[0,0,0,1]);
  assert.deepEqual(JSON.parse(output[0]),{under24:0,from24:0,from48:0,from72:1});
  api.getProfile=()=>({emailAddress:'unrelated@example.invalid'});
  assert.throws(run,/Wrong mailbox/);
});

const internal = 'CareLink <noreply@carelink-jp.com>';
const operatorSubject = '【CareLink 運営】店舗確認の書類で対応が必要なものが1件あります';
const google = 'mx.google.com; dkim=pass header.i=@carelink-jp.com header.s=test; ' +
  'dkim=pass header.i=@example.invalid; dmarc=pass (p=NONE) header.from=carelink-jp.com';
function notification({ from=internal, subject=operatorSubject, auth=google, extra={}, labels=[] }={}) {
  return message('a',1,labels,{
    From:from, 'Message-ID':'<a>', Subject:subject, 'Authentication-Results':auth, ...extra,
  });
}
function withMetadata(messages) {
  const api=apiFor(messages);
  api.Messages.get=(user,id,opts)=>{
    assert.equal(user,'me');
    assert.equal(opts.format,'metadata');
    assert.equal(opts.fields,'id,payload(headers)');
    assert.deepEqual([...opts.metadataHeaders].sort(),
      ['Authentication-Results','From','In-Reply-To','References','Reply-To','Subject']);
    return messages.find(m=>m.id===id);
  };
  return api;
}
test('運営の書類確認通知と定型の到達試験は未返信に含めない',()=>{
  for (const subject of [operatorSubject,'【CareLink 運営】掲載申込の確認が必要です',
    '[CareLink] CL0101TEST1 受信通知テスト','[CareLink] CL0101TEST2 差出人表示の確認テスト']) {
    const item=notification({subject});
    item.payload.headers.push({name:'Authentication-Results',value:'relay.invalid; dkim=pass'});
    assert.equal(collectInbox(withMetadata([item])).length,0);
  }
});
test('同一差出人のフォーム転送・外部顧客・返信や転送・不明な受信は残す',()=>{
  for (const props of [
    {subject:'【CareLink】お問い合わせ 掲載について'},
    {subject:'Re: '+operatorSubject},{subject:'Fwd: '+operatorSubject},
    {subject:'[CareLink] テスト'},{subject:'【CareLink 運営】'},
    {from:address},{from:'noreply@carelink-jp.com.example.invalid'},
    {from:'other@example.invalid, '+internal},{from:''},
    {extra:{'Reply-To':address}},{extra:{References:'<original>'}},{extra:{'In-Reply-To':'<original>'}},
    {auth:''},{auth:google.replace('mx.google.com','relay.invalid')},
    {auth:google.replace('dkim=pass','dkim=fail')},
    {auth:google.replace('dmarc=pass','dmarc=fail')},
    {auth:google.replaceAll('carelink-jp.com','carelink-jp.com.example.invalid')},
    {auth:'mx.google.com; arc=pass (dkim=pass header.i=@carelink-jp.com); dmarc=pass header.from=carelink-jp.com'},
    {auth:'mx.google.com; dkim=pass header.i=@carelink-jp.com; dmarc=pass header.from=other.invalid'},
  ]) assert.equal(collectInbox(withMetadata([notification(props)]))[0].id,'a');
});
test('重複・欠落・受信の取り違えを自動除外に使わない',()=>{
  for(const name of ['From','Subject','Authentication-Results']){
    const item=notification();
    const row=item.payload.headers.find(h=>h.name===name);
    item.payload.headers.push({name:name.toLowerCase(),value:row.value});
    assert.equal(collectInbox(withMetadata([item])).length,1);
    item.payload.headers=item.payload.headers.filter(h=>h.name.toLowerCase()!==name.toLowerCase());
    assert.equal(collectInbox(withMetadata([item])).length,1);
  }
  const api=withMetadata([notification()]);
  api.Messages.get=()=>({...notification(),id:'other'});
  assert.throws(()=>collectInbox(api),/metadata/);
});
test('同じスレッドの新着は残し、顧客の件名を追加取得しない',()=>{
  const next=message('c',2,[],{From:address,'Message-ID':'<c>'});
  const api=withMetadata([notification(),next]);
  const get=api.Messages.get;
  api.Messages.get=(user,id,opts)=>{assert.equal(id,'a');return get(user,id,opts)};
  assert.deepEqual(collectInbox(api).map(x=>x.id).join(','),'c');
  assert.equal(collectInbox(apiFor([notification({labels:['closed']})])).length,0);
});
test('運営通知だけのときはプレビューと定期実行とも0件。失敗時は通知履歴を維持',()=>{
  const api=withMetadata([notification()]);
  const job=mockJob({api});
  job.config.set('notice.a','1');
  const get=api.Messages.get;
  api.Messages.get=()=>{throw Error('private')};
  assert.throws(job.run,/^Error: Gmail metadata unavailable$/);
  assert.equal(job.config.get('notice.a'),'1');
  api.Messages.get=get;
  assert.deepEqual([...job.preview()],[0,0,0,0]);
  assert.equal(job.config.get('notice.a'),'1');
  assert.equal(job.run(),0);
  assert.equal(job.config.has('notice.a'),false);
  assert.equal(job.posts.length,0);
  assert.equal(job.config.size,2);
});

test('24〜48時間の通知1件だけを除き、72時間以上のフォーム転送と既存履歴は維持',()=>{
  const now=Date.now();
  const notice={...notification(),internalDate:String(now-day-60000)};
  const form={...notification({subject:'【CareLink】お問い合わせ 掲載について'}),
    id:'c',internalDate:String(now-3*day-60000)};
  const job=mockJob({api:withMetadata([notice,form])});
  job.config.set('notice.a','1');
  assert.deepEqual([...job.preview()],[0,0,0,1]);
  assert.equal(job.run(),1);
  assert.match(job.posts[0].payload,/24時間以上48時間未満 0件、48時間以上72時間未満 0件、72時間以上 1件/);
  assert.doesNotMatch(job.posts[0].payload,/店舗確認|お問い合わせ|noreply/);
  assert.equal(job.config.get('notice.c'),'3');
  assert.equal(job.config.has('notice.a'),false);
  assert.equal(job.run(),0);
  assert.equal(job.posts.length,1);
});
