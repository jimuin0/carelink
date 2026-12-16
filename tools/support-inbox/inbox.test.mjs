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

function mockJob({ mismatch=false, status=200, body='ok', offline=false, acquired=true }={}) {
  const api=apiFor([incoming]);
  api.getProfile=()=>({emailAddress:mismatch?'other@example.invalid':address});
  const config=new Map([['SUPPORT_GMAIL_ACCOUNT',address],
    ['SUPPORT_SLACK_WEBHOOK',['https://hooks.slack.com','services','mock','example','test'].join('/')]]);
  const results={released:0,posts:[],config};
  const dependencies={
    Gmail:{Users:api},
    LockService:{getScriptLock:()=>({tryLock:()=>acquired,releaseLock:()=>results.released++})},
    PropertiesService:{getScriptProperties:()=>({
      getProperty:k=>config.get(k),getKeys:()=>[...config.keys()],
      setProperties:o=>Object.entries(o).forEach(([k,v])=>config.set(k,v)),
    })},
    UrlFetchApp:{fetch:(_,params)=>{
      results.posts.push(params);
      if(offline)throw Error('confidential');
      return {getResponseCode:()=>status,getContentText:()=>body};
    }},
  };
  results.run=vm.runInNewContext(source+'\ncheckSupportInbox',dependencies);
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
