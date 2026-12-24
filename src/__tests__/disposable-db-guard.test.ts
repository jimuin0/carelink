/** @jest-environment node */
// 使い捨て DB の検査が、Mac・自己ホスト・共有 Docker など所有を確かめられない環境で始まらないこと。
// 実物の psql / docker は使わず、呼ばれたら印を残す偽物を PATH に置いて「触る前に止まる」ことを見る。
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(__dirname, '../..');
const scriptsDir = join(root, 'scripts');
const ROUTE = 'Iface\tDestination\tGateway\n';
const V6_LO = `${'0'.repeat(32)} 00 ${'0'.repeat(32)} 00 ${'0'.repeat(32)} ffffffff 00000001 00000000 00200200       lo\n`;
const hosted = { CI: 'true', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', PGHOST: 'localhost' };
const runner = ['/opt/hostedtoolcache'];
const sealed = { files: ['/.dockerenv'], route: ROUTE, route6: V6_LO };

type Case = { name: string; ok: boolean; platform?: string; env?: Record<string, string>;
  files?: string[]; route?: string | null; route6?: string };
const cases: Case[] = [
  { name: 'GitHub hosted Linux', ok: true, env: hosted, files: runner },
  { name: 'ランナーの種類が不明', ok: false, env: { ...hosted, RUNNER_ENVIRONMENT: '' }, files: runner },
  { name: 'Linux コンテナでの GitHub Actions の偽装', ok: false, ...sealed, env: hosted, files: ['/.dockerenv', ...runner] },
  { name: 'Podman コンテナでの偽装', ok: false, env: hosted, files: ['/run/.containerenv', ...runner] },
  { name: 'Linux VM での偽装', ok: false, env: hosted },
  { name: '外部経路の無い隔離コンテナ', ok: true, ...sealed },
  { name: '隔離コンテナ内の Unix ソケット', ok: true, ...sealed, env: { PGHOST: '/tmp/pg' } },
  { name: '通常の Mac', ok: false, platform: 'darwin' },
  { name: 'Mac での GitHub Actions の偽装', ok: false, platform: 'darwin', env: hosted },
  { name: 'Mac での隔離コンテナの偽装', ok: false, platform: 'darwin', ...sealed },
  { name: '自己ホストのランナー', ok: false, env: { ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' }, files: runner },
  { name: 'CI の指定が無い偽装', ok: false, env: { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }, files: runner },
  { name: 'GITHUB_ACTIONS の値が不正', ok: false, ...sealed, env: { GITHUB_ACTIONS: '', CI: 'true' } },
  { name: 'コンテナではない Linux', ok: false, ...sealed, files: [] },
  { name: 'Docker ソケットの共有', ok: false, ...sealed, files: ['/.dockerenv', '/var/run/docker.sock'] },
  { name: 'Docker ソケットの共有（/run）', ok: false, ...sealed, files: ['/.dockerenv', '/run/docker.sock'] },
  { name: '外部への IPv4 経路', ok: false, ...sealed, route: `${ROUTE}eth0\t00000000\t010011AC\n` },
  { name: '外部への IPv6 経路', ok: false, ...sealed, route6: V6_LO.replace(/lo\n$/, 'eth0\n') },
  { name: '経路を読めない', ok: false, ...sealed, route: null },
  { name: '外部の DB', ok: false, env: { ...hosted, PGHOST: 'db.production.invalid' }, files: runner },
  { name: 'localhost に似せた外部の DB', ok: false, ...sealed, env: { PGHOST: 'localhost.production.invalid' } },
  ...['PGSERVICE', 'PGSERVICEFILE', 'PGHOSTADDR'].map(key => (
    { name: `${key} による別経路`, ok: false, env: { ...hosted, [key]: 'other' }, files: runner })),
];

const runJs = `
import { readFileSync } from 'node:fs';
const { disposableDatabaseProblem: check } = await import(process.argv[1]);
console.log(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(c => check(c.env ?? {}, {
  platform: c.platform ?? 'linux', exists: p => (c.files ?? []).includes(p),
  read: p => { const v = p.endsWith('ipv6_route') ? c.route6 : c.route; if (typeof v !== 'string') throw Error(); return v; },
}))));`;
const runPy = `
import json, sys
sys.path.insert(0, sys.argv[1])
from disposable_db_guard import disposable_database_problem as check
def reader(c):
    def read(p):
        v = c.get('route6' if p.endswith('ipv6_route') else 'route')
        if not isinstance(v, str): raise OSError()
        return v
    return read
print(json.dumps([check(c.get('env', {}), c.get('platform', 'linux'), lambda p, c=c: p in c.get('files', []), reader(c)) for c in json.load(sys.stdin)]))`;

function evaluate(command: string, args: string[]): (string | null)[] {
  const result = spawnSync(command, args, { input: JSON.stringify(cases), encoding: 'utf8' });
  expect(result.stderr).toBe('');
  return JSON.parse(result.stdout);
}

test('許可する環境と拒否する環境（JavaScript と Python で同じ判定）', () => {
  const js = evaluate(process.execPath, ['--input-type=module', '-e', runJs, pathToFileURL(join(scriptsDir, 'disposable-db-guard.mjs')).href]);
  const py = evaluate('python3', ['-c', runPy, scriptsDir]);
  expect(cases.map((c, i) => [c.name, js[i] === null])).toEqual(cases.map(c => [c.name, c.ok]));
  expect(py).toEqual(js);
});

// DB や共有 Docker に触る手動・CI 用スクリプト。新しく足したものも自動で対象になる。
const DB_CLIENT = /\bpsql\b|\binitdb\b|\bpg_ctl\b|supabase_db_carelink|bin\/docker\b|\bdocker['", ]+(run|exec|compose|start|inspect)\b|\bsupabase['", ]+(start|db)\b/;
// 独自の入口確認を持つもの（理由が無いものは足さない）。
const OWN_GUARD: Record<string, string> = {
  'ci-isolation.mjs': 'hosted Linux と起動引数を自分で検査し、専用の試験がある',
  'gen-stub-schema.mjs': 'SQL を出力するだけで DB へ接続しない（使い方の説明に psql が出る）',
  'test-review-count-private-local.sh': 'Mac では共通 db-test へ渡すだけで、直接は initdb しない（下の試験で確かめる）',
};
const targets = readdirSync(scriptsDir)
  .filter(file => /\.(mjs|py|sh)$/.test(file) && !/\.test\./.test(file) && !(file in OWN_GUARD))
  .filter(file => DB_CLIENT.test(readFileSync(join(scriptsDir, file), 'utf8')));

test('scripts/ 直下以外に、DB・Docker を起動するファイルを置かない（E2E は playwright.config.ts が止める）', () => {
  const walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry =>
    entry.name === 'node_modules' ? [] : entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
  const files = ['scripts', 'tools', 'load-tests', 'tests'].flatMap(walk)
    .filter(file => /\.([cm]?[jt]s|py|sh)$/.test(file) && !/\.test\./.test(file))
    .filter(file => dirname(file) !== 'scripts' || !/\.(mjs|py|sh)$/.test(file));
  expect(files.length).toBeGreaterThan(5);
  expect(files.filter(file => DB_CLIENT.test(readFileSync(join(root, file), 'utf8')))).toEqual([]);
});

test('対象の走査が空振りしていない', () => {
  expect(targets.length).toBeGreaterThanOrEqual(35);
  expect(targets).toEqual(expect.arrayContaining([
    'gen-schema-fingerprint.sh', 'verify-booking-points-concurrency.mjs', 'check-local-postgrest-head.py',
    'check-inquiry-reply-abandon.py', 'check-salon-intent-concurrency.mjs', 'check-salon-storage-upgrade.mjs',
  ]));
});

describe('許可されない環境では DB・Docker に触る前に止まる', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'carelink-guard-'));
    for (const tool of ['psql', 'docker']) {
      writeFileSync(join(dir, tool), `#!/bin/sh\necho ${tool} >> "${dir}/touched"\nexit 1\n`);
      chmodSync(join(dir, tool), 0o755);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const modes = [[], ['--local-docker'], ['--local-docker-shadow'], ['--local-shadow'], ['--local-auth-shadow'], ['/tmp/other']];
  test.each(targets)('%s', file => {
    const command = file.endsWith('.mjs') ? process.execPath : file.endsWith('.py') ? 'python3' : 'bash';
    for (const mode of file.endsWith('.sh') ? [[]] : modes) {
      const result = spawnSync(command, [join(scriptsDir, file), ...mode], {
        encoding: 'utf8', timeout: 20000,
        env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, USER: 'guard',
          NODE_ENV: 'test', CI: 'true', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted',
          PGHOST: 'localhost', PGPORT: '5432', PGUSER: 'postgres', PGPASSWORD: 'synthetic-fixture-only',
          CARELINK_LOCAL_PSQL: join(dir, 'psql'), CARELINK_POINTS_TEST_DB: 'carelink_shadow',
          CARELINK_LOCAL_DOCKER_HOST: 'unix:///opt/other/docker.sock', DOCKER_HOST: 'unix:///opt/other/docker.sock' },
      });
      expect([mode, result.status]).not.toEqual([mode, 0]);
      expect([mode, result.status]).not.toEqual([mode, null]);
      expect([mode, existsSync(join(dir, 'touched'))]).toEqual([mode, false]);
    }
  }, 60000);
});

test('口コミ件数の検査は、共通 db-test が無い Mac では initdb せずに保留する', () => {
  const dir = mkdtempSync(join(tmpdir(), 'carelink-guard-'));
  try {
    for (const tool of ['initdb', 'pg_ctl', 'psql']) {
      writeFileSync(join(dir, tool), `#!/bin/sh\necho ${tool} >> "${dir}/touched"\nexit 1\n`);
      chmodSync(join(dir, tool), 0o755);
    }
    const result = spawnSync('bash', [join(scriptsDir, 'test-review-count-private-local.sh')], { encoding: 'utf8', timeout: 20000,
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, NODE_ENV: 'test', OSTYPE: 'darwin25', PG_BIN: dir } });
    expect(result.status).toBe(75);
    expect(existsSync(join(dir, 'touched'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('E2E は所有を確かめられない環境では始まらず、一覧の取得だけができる', () => {
  const cli = join(root, 'node_modules/@playwright/test/cli.js');
  const env = { PATH: process.env.PATH!, HOME: homedir(), NODE_ENV: 'test' as const, CI: 'true',
    GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted', PLAYWRIGHT_BASE_URL: 'https://localhost:3000' };
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'test', 'e2e/security.spec.ts', ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  const refused = run();
  expect(refused.status).not.toBe(0);
  expect(refused.stdout + refused.stderr).toContain('E2E は隔離環境でだけ実行できます');
  const listed = run('--list');
  expect(listed.stdout).toMatch(/Total: \d+ tests? in 1 file/);
  expect(listed.status).toBe(0);
}, 130000);
