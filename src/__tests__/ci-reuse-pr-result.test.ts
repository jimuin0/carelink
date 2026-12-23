/**
 * @jest-environment node
 *
 * main への push で検査を省く判定（scripts/ci-reuse-pr-result.mjs）の試験。
 * 判定は偽の GitHub API の応答に対して行い、出力までの配線は別プロセスで起動して確かめる。
 * 省けるのは「PR で合格した中身と同じ」と確かめられたときだけで、他は必ず全部流す。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide } from '../../scripts/ci-reuse-pr-result.mjs';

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

function judge(state: State) {
  const routes: Record<string, unknown> = {
    [`commits/${AFTER}/pulls`]: state.pulls,
    [`commits/${AFTER}`]: state.merged,
    [`commits/${HEAD}`]: state.head,
    [`compare/${BEFORE}...${HEAD}`]: state.compare,
    'actions/workflows/schema-fingerprint.yml/runs': { workflow_runs: state.runs },
    'actions/runs/5/jobs': { jobs: state.jobs },
  };
  return decide({
    api: async (url: string) => {
      const path = url.split('?')[0];
      if (!(path in routes) || (state.failing && path.includes(state.failing))) throw new Error('GitHub API 500');
      return routes[path];
    },
    eventName: state.eventName,
    event: state.event,
    repo,
    workflow: 'schema-fingerprint.yml',
    jobs: ['verify'],
  });
}

describe('PR の合格を使って main の検査を省く判定', () => {
  it('同じ中身が PR で合格していれば省く（取り込みコミットと、まとめた1コミットの両方）', async () => {
    const merge = await judge(good());
    expect(merge.reuse).toBe(true);
    expect(merge.reason).toContain('PR #7');
    const squash = good();
    squash.merged.parents = [{ sha: BEFORE }];
    expect((await judge(squash)).reuse).toBe(true);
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
    ['コミットの API が失敗', (s) => (s.failing = `commits/${AFTER}`), 'GitHub API 500'],
    ['比較の API が失敗', (s) => (s.failing = 'compare/'), 'GitHub API 500'],
    ['検査の一覧の API が失敗', (s) => (s.failing = 'actions/workflows/'), 'GitHub API 500'],
    ['ジョブの API が失敗', (s) => (s.failing = '/jobs'), 'GitHub API 500'],
    ['応答の形が違う', (s) => (s.runs = null as unknown as Json[]), '確かめられなかった'],
  ];
  it.each(cases)('%s なら全部流す', async (_name, breakIt, reason) => {
    const state = good();
    breakIt(state);
    const result = await judge(state);
    expect(result.reuse).toBe(false);
    expect(result.reason).toContain(reason);
  });

  it('直接の push（PR が無い）なら全部流す', async () => {
    const state = good();
    state.pulls = [];
    const result = await judge(state);
    expect(result.reuse).toBe(false);
    expect(result.reason).toContain('直接の push');
  });

  it('実際に起動し、GitHub に届かないときは reuse=false を出力して正常終了する', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-reuse-'));
    try {
      writeFileSync(join(dir, 'event.json'), JSON.stringify(good().event));
      const child = spawnSync(process.execPath, [join(root, 'scripts/ci-reuse-pr-result.mjs')], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          GITHUB_API_URL: 'http://127.0.0.1:1',
          GITHUB_REPOSITORY: repo,
          GITHUB_EVENT_NAME: 'push',
          GITHUB_EVENT_PATH: join(dir, 'event.json'),
          GITHUB_OUTPUT: join(dir, 'output'),
          GH_TOKEN: 'dummy',
          REUSE_WORKFLOW: 'schema-fingerprint.yml',
          REUSE_JOBS: 'verify',
        },
      });
      expect(child.status).toBe(0);
      expect(child.stdout).toContain('全部流す：確かめられなかった');
      expect(readFileSync(join(dir, 'output'), 'utf8')).toBe('reuse=false\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
