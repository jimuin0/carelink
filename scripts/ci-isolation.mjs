// Hosted Linux CI only. Playwright receives two local endpoints, never a Docker handle.
import { execFileSync, spawn } from 'node:child_process';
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

async function main() {
  const args = process.argv.slice(2);
  if (process.env.CI !== 'true' || process.env.GITHUB_ACTIONS !== 'true' ||
      process.env.RUNNER_OS !== 'Linux' || process.env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:54321' ||
      args.slice(0,6).join(' ') !== 'run --rm --network none --ipc private' ||
      args.at(-1) !== 'scripts/run-ci-e2e.mjs') throw Error('CI only');
  if (args.filter(a=>a==='-v').length!==1 || args.some(a=>/docker\.sock|^--(?:privileged|mount|pid|volumes-from)/.test(a))) throw Error('Unexpected mount');
  const env = { PATH: '/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock' };
  const local = (...argv) => execFileSync('/usr/bin/docker', argv, {env,encoding:'utf8',timeout:15000}).trim();
  const rows = local('ps','--no-trunc','--filter','label=com.docker.compose.project=carelink','--format','{{.ID}} {{.Names}}').split('\n');
  const db = stackId('supabase_db_carelink',rows);
  const kong = stackId('supabase_kong_carelink',rows);
  const ports = local('port',kong,'8000/tcp').split('\n');
  if (!ports.some(p => /^(127\.0\.0\.1|0\.0\.0\.0):54321$/.test(p))) throw Error('Local API unavailable');
  const dir = mkdtempSync('/tmp/carelink-ci-');
  const api = createServer(client => {
    const upstream = connect(54321,'127.0.0.1');
    const close = () => { client.destroy(); upstream.destroy(); };
    for (const s of [client,upstream]) { s.on('error',close); s.on('close',close); }
    client.pipe(upstream).pipe(client);
  });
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
      const output = execFileSync('/usr/bin/docker',['exec','-i',db,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],{
        env,input,stdio:['pipe','pipe','pipe'],timeout:25000,maxBuffer:4194304
      });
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
