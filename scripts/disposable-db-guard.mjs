// 使い捨て DB へ接続する検査スクリプトの共通の入口確認（DB・Docker に触る前に呼ぶ）。
// 通すのは次の2つだけ。どちらも環境変数だけでは満たせないので、Mac と、Mac 上の Linux コンテナ・VM では止まる。
//   1. GitHub hosted の Linux ランナー本体（自己ホストは Mac と資源を共有し得るため不可）
//   2. 外への経路も Docker ソケットも無い Linux コンテナ（共通 db-test の隔離環境）
// 同じ判定を scripts/disposable_db_guard.py にも置き、src/__tests__/disposable-db-guard.test.ts で一致を確かめる。
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const HELD = 75;

const realHost = {
  platform: process.platform,
  exists: existsSync,
  read: path => readFileSync(path, 'utf8'),
};

function hasDefaultRoute(read) {
  // 読めないときは「経路あり」とみなして止める（呼び出し側で例外を捕捉）。
  const v4 = read('/proc/net/route').split('\n').slice(1).some(line => line.split(/\s+/)[1] === '00000000');
  const v6 = read('/proc/net/ipv6_route').split('\n').some(line => {
    const cols = line.trim().split(/\s+/);
    return cols[0] === '0'.repeat(32) && cols[1] === '00' && cols.at(-1) !== 'lo';
  });
  return v4 || v6;
}

export function disposableDatabaseProblem(env = process.env, host = realHost) {
  if (host.platform !== 'linux') return 'Linux の隔離環境ではありません';
  if (env.PGSERVICE || env.PGSERVICEFILE || env.PGHOSTADDR) return '別経路の接続指定があります';
  if (env.PGHOST && !['localhost', '127.0.0.1'].includes(env.PGHOST) && !env.PGHOST.startsWith('/')) {
    return '接続先が同じ環境の中ではありません';
  }
  if (env.GITHUB_ACTIONS !== undefined) {
    if (env.GITHUB_ACTIONS !== 'true' || env.CI !== 'true') return 'GitHub Actions の指定が不完全です';
    if (env.RUNNER_ENVIRONMENT !== 'github-hosted') return 'GitHub hosted のランナーと確認できません';
    try {
      if (['/.dockerenv', '/run/.containerenv'].some(host.exists)) return 'コンテナ内の GitHub Actions 指定は使えません';
      if (!host.exists('/opt/hostedtoolcache')) return 'GitHub hosted のランナー本体ではありません';
    } catch { return '隔離状態を確認できません'; }
    return null;
  }
  try {
    if (!host.exists('/.dockerenv')) return '共通 db-test の隔離コンテナではありません';
    if (['/var/run/docker.sock', '/run/docker.sock'].some(host.exists)) return 'Docker ソケットが見えています';
    if (hasDefaultRoute(host.read)) return '外部への経路があります';
  } catch { return '隔離状態を確認できません'; }
  return null;
}

export function requireDisposableDatabase() {
  const problem = disposableDatabaseProblem();
  if (!problem) return;
  console.error(`使い捨てDBの検査を開始しません: ${problem}。共通の db-test を通してください。`);
  process.exit(HELD);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) requireDisposableDatabase();
