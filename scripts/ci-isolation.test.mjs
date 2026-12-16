import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stackId,fixtureInput,launchAllowed} from './ci-isolation.mjs';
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
