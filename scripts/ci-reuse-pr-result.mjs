// main への push のとき、同じ中身が PR の検査で既に合格しているかを調べる。
//
// 省いてよい（reuse=true）のは、次をすべて GitHub の記録で確かめられたときだけ。
//   1. この push は PR 1件の取り込みだけ（push 直前の main＝取り込みコミットの1つ目の親）。
//   2. その PR は同じリポジトリの枝から main へ取り込まれ、PR の先頭が push 直前の main を含む。
//   3. 取り込み後の tree（全ファイルの中身）が PR の先頭の tree と同じ。
//   4. PR の先頭に対する同じワークフローの実行（pull_request）が、その PR の枝のものだけで、
//      すべて1回目で合格している。不合格・取り消し・やり直しが1つでもあれば省かない。
//   5. その実行の中で、指定したジョブが省略されずに合格している。
// pull_request の検査対象は「その時点の main と PR の先頭の合成」だが、main は巻き戻らないので、
// 2 が成り立てばその時点の main も PR の先頭に含まれ、合成の中身は PR の先頭と同じになる。
//
// 1つでも違う・確かめられない・API が失敗したときは reuse=false（全部流す）。
// このスクリプト自体が落ちても出力が空になり、呼び出し側は全部流す。
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const run = (reason) => ({ reuse: false, reason });

/** 一覧が全件そろっていると確かめて返す。欠け・途切れ・重複・形の違いは例外にする（全部流す）。 */
function complete(list, total, keys) {
  if (!Array.isArray(list) || !Number.isInteger(total) || list.length !== total) throw new Error('一覧が全件ではない');
  for (const key of keys) {
    // 件数が合っていても、同じ記録が2回あると別の記録（失敗など）が隠れる。
    if (!list.every((x) => Number.isInteger(x?.[key])) || new Set(list.map((x) => x[key])).size !== total) {
      throw new Error('一覧に重複か番号の欠けがある');
    }
  }
  return list;
}

/** GitHub の日時（UTC）として実在するものだけを認める。 */
function isTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value.replace('Z', '.000Z');
}

async function check({ api, eventName, event, repo, workflow, jobs, wait = async () => {} }) {
  if (eventName !== 'push') return run('push ではない');
  if (event.ref !== 'refs/heads/main') return run('main への push ではない');
  if (!workflow || !jobs.length) return run('対象のワークフローかジョブが指定されていない');
  const { before, after } = event;
  if (!SHA.test(before ?? '') || !SHA.test(after ?? '') || event.forced !== false) {
    return run('push の前後のコミットを確かめられない');
  }

  const merged = await api(`commits/${after}`);
  const tree = merged.commit?.tree?.sha;
  if (merged.sha !== after || !SHA.test(tree ?? '')) return run('取り込み後の中身を確かめられない');
  if (merged.parents?.[0]?.sha !== before) return run('PR 1件の取り込みだけの push ではない');

  // 取り込み直後は PR との対応付けが遅れることがあるので、少しだけ待って読み直す。
  let pulls = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await wait();
    const listed = await api(`commits/${after}/pulls?per_page=100`);
    if (!Array.isArray(listed) || listed.length >= 100) return run('PR の一覧を全件確かめられない');
    pulls = listed.filter((pr) => isTimestamp(pr.merged_at) && pr.merge_commit_sha === after && pr.base?.ref === 'main');
    if (pulls.length) break;
  }
  if (pulls.length !== 1) return run('この push を生んだ PR を1件に決められない（直接の push など）');
  const [pr] = pulls;
  const head = pr.head?.sha;
  const branch = pr.head?.ref;
  if (!repo || !branch || pr.head?.repo?.full_name !== repo || !SHA.test(head ?? '')) return run('同じリポジトリの枝からの PR ではない');

  const headCommit = await api(`commits/${head}`);
  if (headCommit.sha !== head || headCommit.commit?.tree?.sha !== tree) {
    return run('取り込み後の中身が PR の先頭と違う');
  }
  const compared = await api(`compare/${before}...${head}?per_page=1`);
  if (compared.behind_by !== 0 || compared.merge_base_commit?.sha !== before) {
    return run('PR の先頭が取り込み直前の main を含んでいない');
  }

  const found = await api(`actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&per_page=100`);
  const runs = complete(found.workflow_runs, found.total_count, ['id', 'run_number']);
  if (!runs.length) return run('PR の検査の記録が無い');
  for (const r of runs) {
    if (
      r.event !== 'pull_request' ||
      r.head_sha !== head ||
      r.head_branch !== branch ||
      r.head_repository?.full_name !== repo ||
      r.path !== `.github/workflows/${workflow}`
    ) {
      return run('この PR のものと確かめられない検査がある');
    }
    if (r.status !== 'completed' || r.conclusion !== 'success' || r.run_attempt !== 1) {
      return run('PR の検査に、1回目で合格していないものがある');
    }
    const listed = await api(`actions/runs/${r.id}/jobs?filter=all&per_page=100`);
    const ran = complete(listed.jobs, listed.total_count, ['id']);
    for (const name of jobs) {
      const same = ran.filter((job) => job.name === name);
      if (same.length !== 1 || same[0].status !== 'completed' || same[0].conclusion !== 'success' || same[0].head_sha !== head) {
        return run(`PR の検査で「${name}」の合格を確かめられない`);
      }
    }
  }
  return { reuse: true, reason: `PR #${pr.number}（${head.slice(0, 7)}）で同じ中身が合格済み：検査 ${runs.map((r) => r.id).join('・')}` };
}

/** 調べている途中で何が起きても、確かめられなければ省かない。 */
export async function decide(input) {
  try {
    return await check(input);
  } catch (error) {
    return run(`確かめられなかった（${error.message}）`);
  }
}

function githubApi({ repo, token, base = 'https://api.github.com' }) {
  return async (path) => {
    const res = await fetch(`${base}/repos/${repo}/${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    return res.json();
  };
}

async function main() {
  const env = process.env;
  const result = await decide({
    api: githubApi({ repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN, base: env.GITHUB_API_URL }),
    eventName: env.GITHUB_EVENT_NAME,
    event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    repo: env.GITHUB_REPOSITORY,
    workflow: env.REUSE_WORKFLOW,
    jobs: (env.REUSE_JOBS ?? '').split('\n').map((name) => name.trim()).filter(Boolean),
    wait: () => new Promise((resolve) => setTimeout(resolve, 5_000)),
  });
  const line = `${result.reuse ? '省く' : '全部流す'}：${result.reason}`;
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `reuse=${result.reuse}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
