import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtempSync,rmSync} from 'node:fs';
import http from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stackId,fixtureInput,launchAllowed,relayServer,runSql} from './ci-isolation.mjs';
test('exactly one disposable database',()=>{
  const id='a'.repeat(64), name='supabase_db_carelink', row=id+' '+name;
  assert.equal(stackId(name,[row]),id);
  for (const rows of [[],[row,row],[row+'2'],['bad '+name]]) assert.throws(()=>stackId(name,rows));
});
test('reject empty, binary, oversized and client commands',()=>{
  for (const value of ['',String.fromCharCode(0),'\\q','x'.repeat(4194305)]) assert.throws(()=>fixtureInput(Buffer.from(value)));
  assert.equal(fixtureInput(Buffer.from('SELECT 1;')).toString(),'SELECT 1;');
});

// ci.yml に書いた実際の起動行を読み、その形だけが通ることを確かめる。
const workspace='/home/runner/work/app/app';
const yaml=readFileSync(new URL('../.github/workflows/ci.yml',import.meta.url),'utf8');
const lock=JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url),'utf8'));
const image=`mcr.microsoft.com/playwright:v${lock.packages['node_modules/playwright'].version}-noble`;
const command=/node scripts\/ci-isolation\.mjs ((?:.*\\\n)+.*)/.exec(yaml)[1];
const args=command.replaceAll('\\\n',' ').replaceAll('"$(id -u):$(id -g)"','1001:127').replaceAll('"$GITHUB_WORKSPACE:$GITHUB_WORKSPACE"',`${workspace}:${workspace}`)
  .replaceAll('"$GITHUB_WORKSPACE"',workspace).replaceAll('"$PLAYWRIGHT_IMAGE"',image).trim().split(/\s+/);
const env={CI:'true',GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54321',GITHUB_WORKSPACE:workspace};
test('ci.yml の起動行は通る',()=>assert.equal(launchAllowed(args,env,'linux'),true,args.join(' ')));
test('GitHub hosted の Linux 以外は拒否する',()=>{
  assert.equal(launchAllowed(args,env,'darwin'),false);
  for (const [key,value] of [['CI','1'],['GITHUB_ACTIONS',undefined],['RUNNER_ENVIRONMENT','self-hosted'],['RUNNER_ENVIRONMENT',undefined],
    ['NEXT_PUBLIC_SUPABASE_URL','https://example.invalid'],['GITHUB_WORKSPACE','']]) assert.equal(launchAllowed(args,{...env,[key]:value},'linux'),false,key);
});
test('隔離を弱める引数は、どの位置の書き方でも拒否する',()=>{
  const at=args.indexOf('--user');
  for (const extra of [['--network','host'],['--network=host'],['--ipc','host'],['--ipc=host'],['--pid=host'],['--privileged'],['--cap-add=ALL'],['--device=/dev/kvm'],
    ['--group-add','999'],['--volume=/:/host'],['--mount','type=bind,src=/,dst=/host'],['-v','/var/run/docker.sock:/var/run/docker.sock'],
    ['-v',`${workspace}:${workspace}`],['-e','DOCKER_HOST=unix:///x'],['--user','0:0']])
    assert.equal(launchAllowed([...args.slice(0,at),...extra,...args.slice(at)],env,'linux'),false,extra.join(' '));
  assert.equal(launchAllowed(args.filter(a=>a!=='--user'&&a!=='1001:127'),env,'linux'),false);
  assert.equal(launchAllowed([...args.slice(0,-1),'scripts/other.mjs'],env,'linux'),false);
  assert.equal(launchAllowed(args.map(a=>a===image?'example.invalid/playwright:latest':a),env,'linux'),false);
});

// 2026-12-17 の CI で、中継が応答の途中で切れ、E2E が 1 件不安定になった。実際のソケットで確かめる。
async function withRelay(handler,body) {
  const dir=mkdtempSync(join(tmpdir(),'relay-')), path=join(dir,'api');
  const up=http.createServer(handler).listen(0,'127.0.0.1'); await once(up,'listening');
  const sockets=new Set();
  const server=relayServer(up.address().port,(...pair)=>{
    for (const s of pair) { sockets.add(s); s.on('close',()=>sockets.delete(s)); }
  }).listen(path); await once(server,'listening');
  const request=(url,{slow=false,payload=''}={})=>new Promise(resolve=>{
    const req=http.request({socketPath:path,path:url,method:'POST',headers:{connection:'close','content-length':payload.length}},res=>{
      let n=0;
      res.on('data',d=>{n+=d.length; if (slow) { res.pause(); setTimeout(()=>res.resume(),2); }});
      res.on('end',()=>resolve(n)); res.on('error',e=>resolve(e.code));
    });
    req.on('error',e=>resolve(e.code)); req.end(payload);
  });
  try { await body(request,sockets); }
  finally { server.close(); up.closeAllConnections(); up.close(); for (const s of sockets) s.destroy(); rmSync(dir,{recursive:true,force:true}); }
}
test('中継は、読むのが遅い相手にも応答を最後まで渡し、接続を残さない',()=>withRelay((q,r)=>{
  q.resume(); q.on('end',()=>{ const n=Number(q.url.slice(1)); r.writeHead(200,{'content-length':n}); r.end(Buffer.alloc(n)); });
},async(request,sockets)=>{
  for (let i=0;i<10;i++) {
    const sizes=Array.from({length:12},(_,k)=>[500,70000,800000][k%3]);
    assert.deepEqual(await Promise.all(sizes.map((n,k)=>request('/'+n,{slow:k%2===1,payload:Buffer.alloc(k%4===0?300000:10)}))),sizes);
  }
  for (let i=0;i<100&&sockets.size;i++) await new Promise(r=>setTimeout(r,20));
  assert.equal(sockets.size,0);
}));
test('中継は、接続先の異常切断を成功に見せない',()=>withRelay((q,r)=>{
  r.writeHead(200,{'content-length':1000}); r.write('x'); setTimeout(()=>q.socket.resetAndDestroy(),20);
},async request=>assert.equal(await request('/'),'ECONNRESET')));
test('SQL の実行中も中継は止まらず、失敗は失敗として返す',async()=>{
  let ticks=0; const timer=setInterval(()=>ticks++,20);
  const out=await runSql('/bin/sh',['-c','sleep 0.5; cat'],Buffer.from('SELECT 1;'),{PATH:'/usr/bin:/bin'});
  clearInterval(timer);
  assert.equal(out.toString(),'SELECT 1;'); assert.ok(ticks>=5,String(ticks));
  await assert.rejects(runSql('/bin/sh',['-c','exit 3'],Buffer.from('x'),{PATH:'/usr/bin:/bin'}));
});
