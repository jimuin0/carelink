// Hosted Linux CI only. Playwright receives two local endpoints, never a Docker handle.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { createServer as http } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';

export function stackId(name, rows) {
  const matches = rows.filter(row => row.endsWith(' '+name));
  if (matches.length !== 1 || !/^[a-f0-9]{64}$/.test(matches[0].split(' ')[0])) throw Error('Disposable stack missing');
  return matches[0].split(' ')[0];
}

export function fixtureInput(body) {
  // Reject psql client commands. No command line arguments come from the request.
  if (!body.length || body.length > 4194304 || body.includes(92) || body.includes(0)) throw Error('Invalid fixture');
  return body;
}

// 許可する形だけを通す。後ろに足した引数で隔離を上書きする形（--network host、--volume= など）も拒否する。
export function launchAllowed(args, env, platform) {
  if (platform !== 'linux' || env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' ||
      env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
      env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:54321' || !env.GITHUB_WORKSPACE ||
      args.slice(0,6).join(' ') !== 'run --rm --network none --ipc private') return false;
  let at = 6, mounts = 0;
  for (; args[at]?.startsWith('-'); at++) {
    if (args[at] === '--shm-size=1g') continue;
    const value = args[at+1] ?? '';
    const ok = { '--user': /^[1-9]\d*:\d+$/.test(value), '-e': /^[A-Z_0-9]+(=\/tmp)?$/.test(value),
      '-w': value === env.GITHUB_WORKSPACE, '-v': value === `${env.GITHUB_WORKSPACE}:${env.GITHUB_WORKSPACE}` && ++mounts === 1 }[args[at]];
    if (!ok) return false;
    at++;
  }
  return mounts === 1 && args.includes('--user') && /^mcr\.microsoft\.com\/playwright:v[\d.]+-noble(@sha256:[a-f0-9]{64})?$/.test(args[at] ?? '') &&
    args.slice(at+1).join(' ') === 'node scripts/run-ci-e2e.mjs';
}

// 片側が先に閉じても、相手へ渡す途中のデータを捨てない。異常終了のときだけ両方を切る。
function relay(client, upstream) {
  const abort = () => { client.destroy(); upstream.destroy(); };
  client.on('error', abort);
  upstream.on('error', abort);
  client.on('close', () => upstream.destroy());
  upstream.on('close', failed => { if (failed) client.destroy(); else { client.end(); client.resume(); } });
  client.pipe(upstream).pipe(client);
}

export function relayServer(port, seen = () => {}) {
  return createServer({ allowHalfOpen: true }, client => {
    const upstream = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    seen(client, upstream);
    relay(client, upstream);
  });
}

// 同じプロセスが API の中継もするので、SQL の実行中も中継を止めない（同期実行にしない）。
export function runSql(file, args, input, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { env, encoding: 'buffer', timeout: 25000, maxBuffer: 4194304 },
      (error, stdout) => error ? reject(Error('Fixture failed')) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (!launchAllowed(args, process.env, process.platform)) throw Error('CI only');
  const env = { PATH: '/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock' };
  const local = (...argv) => execFileSync('/usr/bin/docker', argv, {env,encoding:'utf8',timeout:15000}).trim();
  const rows = local('ps','--no-trunc','--filter','label=com.docker.compose.project=carelink','--format','{{.ID}} {{.Names}}').split('\n');
  const db = stackId('supabase_db_carelink',rows);
  const kong = stackId('supabase_kong_carelink',rows);
  const ports = local('port',kong,'8000/tcp').split('\n');
  if (!ports.some(p => /^(127\.0\.0\.1|0\.0\.0\.0):54321$/.test(p))) throw Error('Local API unavailable');
  const dir = mkdtempSync('/tmp/carelink-ci-');
  const api = relayServer(54321);
  const sql = http(async (req,res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/fixture') throw Error();
      const chunks = [];
      let n=0;
      for await (const chunk of req) {
        n+=chunk.length;
        if (n>4194304) throw Error();
        chunks.push(chunk);
      }
      const input = fixtureInput(Buffer.concat(chunks));
      const output = await runSql('/usr/bin/docker', ['exec','-i',db,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'], input, env);
      res.end(output);
    } catch { res.writeHead(400).end(); }
  });
  let child;
  const name = dir.split('/').at(-1);
  const cancel = () => { process.exitCode=1; child?.kill('SIGTERM'); };
  try {
    await Promise.all([[api,'api'],[sql,'sql']].map(([server,key])=>once(server.listen(dir+'/'+key),'listening')));
    child = spawn('/usr/bin/docker',['run','--name',name,'-v',dir+':/run/carelink:ro',...args.slice(1)],{stdio:'inherit',env:{...process.env,...env}});
    process.once('SIGTERM',cancel);
    process.once('SIGINT',cancel);
    const [code]=await once(child,'exit');
    if (code!==0) process.exitCode=1;
  } finally {
    api.close();sql.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(()=>{console.error('Isolated E2E failed');process.exitCode=1;});
