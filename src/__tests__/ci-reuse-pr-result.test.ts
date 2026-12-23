/**
 * @jest-environment node
 *
 * main への push で検査を省く判定（scripts/ci-reuse-pr-result.mjs）の試験。
 * 実際のスクリプトを別プロセスで起動し、手元の偽の GitHub API に対して判定させる。
 * 省けるのは「PR で合格した中身と同じ」と確かめられたときだけで、他は必ず全部流す。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(__dirname, '../..');
const repo = 'example/app';
const sha = (c: string) => c.repeat(40);
const [BEFORE, AFTER, HEAD, TREE, OTHER] = ['a', 'b', 'c', 'd', 'e'].map(sha);

type Json = Record<string, unknown>;

/** 省いてよい状態の一式。各試験はここから1か所だけ崩す。 */
function good() {
  return {
    eventName: 'push',
    event: { ref: 'refs/heads/main', before: BEFORE, after: AFTER, forced: false } as Json,
    merged: { sha: AFTER, commit: { tree: { sha: TREE } }, parents: [{ sha: BEFORE }, { sha: HEAD }] } as Json,
    pulls: [
      {
        number: 7,
        merged_at: '2026-01-01T00:00:00Z',
        merge_commit_sha: AFTER,
        base: { ref: 'main' },
        head: { sha: HEAD, repo: { full_name: repo } },
      },
    ] as Json[],
    head: { sha: HEAD, commit: { tree: { sha: TREE } } } as Json,
    compare: { behind_by: 0, merge_base_commit: { sha: BEFORE } } as Json,
    runs: [
      {
        id: 5,
        run_number: 5,
        event: 'pull_request',
        head_sha: HEAD,
        head_repository: { full_name: repo },
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://example.invalid/run/5',
      },
    ] as Json[],
    jobs: [{ name: 'verify', conclusion: 'success' }] as Json[],
    failing: '' as string,
  };
}
type State = ReturnType<typeof good>;

async function judge(state: State) {
  const routes: [string, unknown][] = [
    [`/commits/${AFTER}/pulls`, state.pulls],
    [`/commits/${AFTER}`, state.merged],
    [`/commits/${HEAD}`, state.head],
    [`/compare/${BEFORE}...${HEAD}`, state.compare],
    ['/actions/workflows/schema-fingerprint.yml/runs', { workflow_runs: state.runs }],
    ['/actions/runs/5/jobs', { jobs: state.jobs }],
  ];
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0].replace(`/repos/${repo}`, '');
    const hit = routes.find(([route]) => route === path);
    if (!hit || (state.failing && path.includes(state.failing))) {
      res.writeHead(500).end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(hit[1]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(join(tmpdir(), 'ci-reuse-'));
  try {
    writeFileSync(join(dir, 'event.json'), JSON.stringify(state.event));
    writeFileSync(join(dir, 'output'), '');
    const child = spawn(process.execPath, [join(root, 'scripts/ci-reuse-pr-result.mjs')], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        GITHUB_REPOSITORY: repo,
        GITHUB_EVENT_NAME: state.eventName,
        GITHUB_EVENT_PATH: join(dir, 'event.json'),
        GITHUB_OUTPUT: join(dir, 'output'),
        GH_TOKEN: 'dummy',
        REUSE_WORKFLOW: 'schema-fingerprint.yml',
        REUSE_JOBS: 'verify',
        REUSE_RETRY_MS: '1',
      },
    });
    let log = '';
    child.stdout.on('data', (chunk) => (log += chunk));
    child.stderr.on('data', (chunk) => (log += chunk));
    const code = await new Promise((resolve) => child.on('close', resolve));
    return { code, output: readFileSync(join(dir, 'output'), 'utf8'), log };
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('PR の合格を使って main の検査を省く判定', () => {
  it('同じ中身が PR で合格していれば省く（取り込みコミットと、まとめた1コミットの両方）', async () => {
    const merge = await judge(good());
    expect(merge).toMatchObject({ code: 0, output: 'reuse=true\n' });
    expect(merge.log).toContain('PR #7');
    const squash = good();
    squash.merged.parents = [{ sha: BEFORE }];
    expect(await judge(squash)).toMatchObject({ code: 0, output: 'reuse=true\n' });
  });

  const cases: [string, (s: State) => void, string][] = [
    ['取り込み後の中身が PR と違う', (s) => (s.head.commit = { tree: { sha: OTHER } }), '中身が PR の先頭と違う'],
    ['PR の後に main が進んだ', (s) => (s.compare = { behind_by: 1, merge_base_commit: { sha: OTHER } }), '取り込み直前の main を含んでいない'],
    ['複数のコミットの push', (s) => (s.merged.parents = [{ sha: OTHER }]), 'PR 1件の取り込みだけの push ではない'],
    ['強制 push', (s) => (s.event.forced = true), '前後のコミットを確かめられない'],
    ['main 以外への push', (s) => (s.event.ref = 'refs/heads/x'), 'main への push ではない'],
    ['PR の検査', (s) => (s.eventName = 'pull_request'), 'push ではない'],
    ['別のリポジトリからの PR', (s) => (s.pulls[0].head = { sha: HEAD, repo: { full_name: 'other/app' } }), '同じリポジトリの枝からの PR ではない'],
    ['PR の検査の記録が無い', (s) => (s.runs = []), '記録が無い'],
    ['PR の検査が失敗', (s) => (s.runs[0].conclusion = 'failure'), '合格していない'],
    ['PR の検査が実行中', (s) => Object.assign(s.runs[0], { status: 'in_progress', conclusion: null }), '合格していない'],
    ['合格の後にやり直した検査が失敗', (s) => s.runs.push({ ...s.runs[0], id: 6, run_number: 6, conclusion: 'failure' }), '合格していない'],
    ['PR で対象のジョブが省略された', (s) => (s.jobs[0].conclusion = 'skipped'), '「verify」の合格を確かめられない'],
    ['PR に対象のジョブが無い', (s) => (s.jobs = []), '「verify」の合格を確かめられない'],
    ['コミットの API が失敗', (s) => (s.failing = `/commits/${AFTER}`), 'GitHub API 500'],
    ['比較の API が失敗', (s) => (s.failing = '/compare/'), 'GitHub API 500'],
    ['検査の一覧の API が失敗', (s) => (s.failing = '/actions/workflows/'), 'GitHub API 500'],
    ['ジョブの API が失敗', (s) => (s.failing = '/jobs'), 'GitHub API 500'],
    ['応答の形が違う', (s) => (s.runs = null as unknown as Json[]), '確かめられなかった'],
  ];
  it.each(cases)('%s なら全部流す', async (_name, breakIt, reason) => {
    const state = good();
    breakIt(state);
    const result = await judge(state);
    expect(result).toMatchObject({ code: 0, output: 'reuse=false\n' });
    expect(result.log).toContain(reason);
  });

  it('直接の push（PR が無い）なら全部流す', async () => {
    const state = good();
    state.pulls = [];
    const result = await judge(state);
    expect(result.output).toBe('reuse=false\n');
    expect(result.log).toContain('直接の push');
  });
});

describe('schema-fingerprint.yml の配線', () => {
  const workflow = readFileSync(join(root, '.github/workflows/schema-fingerprint.yml'), 'utf8');

  it('PR と main の両方で起動し、判定が true のときだけ verify を省く', () => {
    expect(workflow).toMatch(/\non:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n {4}branches: \[main\]\n/);
    expect(workflow).toContain("if: ${{ !cancelled() && needs.reuse.outputs.reuse != 'true' }}");
    expect(workflow).toContain("if: github.event_name == 'push'");
    expect(workflow).toContain('reuse: ${{ steps.decide.outputs.reuse }}');
    expect(workflow).toContain('REUSE_JOBS: verify\n');
  });
});
