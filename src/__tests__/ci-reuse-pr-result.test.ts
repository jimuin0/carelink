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
import { load } from 'js-yaml';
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
        head: { ref: 'feature', sha: HEAD, repo: { full_name: repo } },
      },
    ] as Json[],
    head: { sha: HEAD, commit: { tree: { sha: TREE } } } as Json,
    compare: { behind_by: 0, merge_base_commit: { sha: BEFORE } } as Json,
    runs: [
      {
        id: 5,
        run_number: 50,
        run_attempt: 1,
        path: '.github/workflows/schema-fingerprint.yml',
        event: 'pull_request',
        head_sha: HEAD,
        head_branch: 'feature',
        head_repository: { full_name: repo },
        status: 'completed',
        conclusion: 'success',
      },
    ] as Json[],
    jobs: [{ id: 500, name: 'verify', status: 'completed', conclusion: 'success', head_sha: HEAD }] as Json[],
    /** 一覧の全件数と、返ってきた件数の差。 */
    missingRuns: 0,
    missingJobs: 0,
    failing: '' as string,
  };
}
type State = ReturnType<typeof good>;

function judge(state: State, jobs = ['verify']) {
  const routes: Record<string, unknown> = {
    [`commits/${AFTER}/pulls`]: state.pulls,
    [`commits/${AFTER}`]: state.merged,
    [`commits/${HEAD}`]: state.head,
    [`compare/${BEFORE}...${HEAD}`]: state.compare,
    'actions/workflows/schema-fingerprint.yml/runs': { workflow_runs: state.runs, total_count: (state.runs?.length ?? 0) + state.missingRuns },
    'actions/runs/5/jobs': { jobs: state.jobs, total_count: state.jobs.length + state.missingJobs },
    'actions/runs/6/jobs': { jobs: state.jobs, total_count: state.jobs.length },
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
    jobs,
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
    ['別のリポジトリからの PR', (s) => (s.pulls[0].head = { ref: 'feature', sha: HEAD, repo: { full_name: 'other/app' } }), '同じリポジトリの枝からの PR ではない'],
    ['PR の検査の記録が無い', (s) => (s.runs = []), '記録が無い'],
    ['PR の検査が失敗', (s) => (s.runs[0].conclusion = 'failure'), '1回目で合格していない'],
    ['PR の検査が実行中', (s) => Object.assign(s.runs[0], { status: 'in_progress', conclusion: null }), '1回目で合格していない'],
    ['同じ先頭の新しい検査が失敗', (s) => s.runs.unshift({ ...s.runs[0], id: 6, run_number: 60, conclusion: 'failure' }), '1回目で合格していない'],
    ['同じ先頭の古い検査が失敗', (s) => s.runs.push({ ...s.runs[0], id: 6, run_number: 60, conclusion: 'failure' }), '1回目で合格していない'],
    ['同じ先頭の検査が取り消し', (s) => s.runs.push({ ...s.runs[0], id: 6, run_number: 60, conclusion: 'cancelled' }), '1回目で合格していない'],
    ['やり直して合格した', (s) => (s.runs[0].run_attempt = 2), '1回目で合格していない'],
    ['やり直しの回数が分からない', (s) => delete s.runs[0].run_attempt, '1回目で合格していない'],
    ['別の枝の検査', (s) => (s.runs[0].head_branch = 'other'), 'この PR のものと確かめられない'],
    ['別のリポジトリの検査', (s) => (s.runs[0].head_repository = { full_name: 'other/app' }), 'この PR のものと確かめられない'],
    ['別のワークフローの検査', (s) => (s.runs[0].path = '.github/workflows/ci.yml'), 'この PR のものと確かめられない'],
    ['別の先頭の検査', (s) => (s.runs[0].head_sha = OTHER), 'この PR のものと確かめられない'],
    ['枝の名前が両方とも欠けている', (s) => { delete (s.pulls[0].head as Json).ref; delete s.runs[0].head_branch; }, '同じリポジトリの枝からの PR ではない'],
    ['中身の値が両方とも欠けている', (s) => { s.merged.commit = {}; s.head.commit = {}; }, '取り込み後の中身を確かめられない'],
    ['別のコミットを取り込んだ PR だけがある', (s) => (s.pulls[0].merge_commit_sha = OTHER), 'PR を1件に決められない'],
    ['main 以外へ取り込んだ PR', (s) => (s.pulls[0].base = { ref: 'dev' }), 'PR を1件に決められない'],
    ['取り込まれていない PR と同じ中身の直接の push', (s) => (s.pulls[0].merged_at = null), 'PR を1件に決められない'],
    ['PR の一覧が途切れている', (s) => (s.pulls = Array(100).fill(s.pulls[0])), 'PR の一覧を全件確かめられない'],
    ['検査の一覧が途切れている', (s) => (s.missingRuns = 1), '一覧が全件ではない'],
    ['ジョブの一覧が途切れている', (s) => (s.missingJobs = 1), '一覧が全件ではない'],
    ['検査の一覧で同じ記録が重複している', (s) => s.runs.push({ ...s.runs[0] }), '一覧に重複か番号の欠けがある'],
    ['検査の一覧で実行の番号が重複している', (s) => s.runs.push({ ...s.runs[0], id: 6 }), '一覧に重複か番号の欠けがある'],
    ['検査の番号が欠けている', (s) => delete s.runs[0].id, '一覧に重複か番号の欠けがある'],
    ['ジョブの一覧で同じ記録が重複している', (s) => s.jobs.push({ ...s.jobs[0], name: 'other' }), '一覧に重複か番号の欠けがある'],
    ['取り込みの日時が日時ではない', (s) => (s.pulls[0].merged_at = 'yes'), 'PR を1件に決められない'],
    ['取り込みの日時が実在しない', (s) => (s.pulls[0].merged_at = '2026-02-30T00:00:00Z'), 'PR を1件に決められない'],
    ['取り込みの日時に時差が無い', (s) => (s.pulls[0].merged_at = '2026-01-01T00:00:00'), 'PR を1件に決められない'],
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

  it('対象のジョブが複数のときは、全部の合格を確かめられたときだけ省く', async () => {
    const names = ['Lint', 'Unit', 'E2E'];
    const state = good();
    state.jobs = names.map((name, i) => ({ ...state.jobs[0], id: 500 + i, name }));
    expect((await judge(state, names)).reuse).toBe(true);
    for (const [i, name] of names.entries()) {
      const broken = { ...state, jobs: state.jobs.map((job, j) => (i === j ? { ...job, conclusion: 'skipped' } : job)) };
      const result = await judge(broken, names);
      expect(result.reuse).toBe(false);
      expect(result.reason).toContain(`「${name}」の合格を確かめられない`);
    }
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

  // ジョブの合格だけを見て省くので、検査の段が飛ばされたまま合格にならないことを固定する。
  it('verify の段は、失敗したときの後始末を除いて条件つきにしない', () => {
    const verify = workflow.slice(workflow.indexOf('\n  verify:\n'));
    const conditions = [...verify.matchAll(/^ {6,}(?:- )?if: (.*)$/gm)].map((m) => m[1]);
    expect(conditions).toHaveLength(3);
    expect(new Set(conditions)).toEqual(new Set(["failure() && steps.check.outcome == 'failure'"]));
    expect(verify).not.toMatch(/continue-on-error/);
  });


  it('PR と main の両方で起動し、判定が true のときだけ verify を省く', () => {
    expect(workflow).toMatch(/\non:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n {4}branches: \[main\]\n/);
    expect(workflow).toContain("if: ${{ !cancelled() && needs.reuse.outputs.reuse != 'true' }}");
    expect(workflow).toContain("if: github.event_name == 'push'");
    expect(workflow).toContain('reuse: ${{ steps.decide.outputs.reuse }}');
    expect(workflow).toContain('REUSE_JOBS: verify\n');
    // 判定の job が失敗・時間切れでも、ワークフローを赤にせず verify を流す。
    const reuse = workflow.slice(workflow.indexOf('\n  reuse:\n'), workflow.indexOf('\n  verify:\n'));
    expect(reuse).toMatch(/\n {4}timeout-minutes: 5\n/);
    expect(reuse).toMatch(/\n {4}continue-on-error: true\n/);
  });
});

describe('ci.yml の配線', () => {
  type Step = { if?: string; 'continue-on-error'?: unknown; run?: string; env?: Record<string, string> };
  type Job = { name: string; needs?: string[]; if?: string; 'continue-on-error'?: unknown; 'timeout-minutes'?: number; permissions?: unknown; outputs?: unknown; steps: Step[] };
  const { jobs, on } = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, Job>; on: unknown };
  const skipped = ['lint-typecheck', 'unit-test', 'e2e-test'];

  it('PR と main の両方で起動し、判定は main への push だけで動く', () => {
    expect(on).toEqual({ push: { branches: ['main'] }, pull_request: { branches: ['main'] } });
    const { reuse } = jobs;
    expect(reuse.if).toBe("github.event_name == 'push'");
    expect(reuse['continue-on-error']).toBe(true);
    expect(reuse['timeout-minutes']).toBe(5);
    expect(reuse.permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' });
    expect(reuse.outputs).toEqual({ reuse: '${{ steps.decide.outputs.reuse }}' });
    expect(reuse.steps.at(-1)?.env?.REUSE_WORKFLOW).toBe('ci.yml');
  });

  it('省く検査と、PR での合格を確かめる検査が一致する', () => {
    const checked = jobs.reuse.steps.at(-1)?.env?.REUSE_JOBS.trim().split('\n');
    expect(checked).toEqual(skipped.map((id) => jobs[id].name));
    expect(Object.keys(jobs).filter((id) => jobs[id].needs?.includes('reuse'))).toEqual(skipped);
    const notReused = "needs.reuse.outputs.reuse != 'true'";
    expect(jobs['lint-typecheck'].if).toBe(`\${{ !cancelled() && ${notReused} }}`);
    expect(jobs['unit-test'].if).toBe(`\${{ !cancelled() && ${notReused} }}`);
    expect(jobs['e2e-test'].if).toBe(`\${{ !cancelled() && needs.lint-typecheck.result == 'success' && ${notReused} }}`);
  });

  it('秘密情報の検査・npm audit・外部の環境を読む検査は毎回流す', () => {
    for (const id of ['security-scan', 'contract-test']) {
      expect(jobs[id].needs).toBeUndefined();
      expect(jobs[id].if).toBeUndefined();
    }
  });

  it('PR のコメントは、判定の job が飛ばされても unit-test の合格後に動く', () => {
    expect(jobs['pr-comment'].needs).toEqual(['unit-test']);
    expect(jobs['pr-comment'].if).toBe("${{ !cancelled() && github.event_name == 'pull_request' && needs.unit-test.result == 'success' }}");
  });

  // ジョブの合格だけを見て省くので、検査の段が飛ばされたまま合格にならないことを固定する。
  it('省く検査の段は、後始末と結果の保存を除いて条件つきにしない', () => {
    for (const id of skipped) {
      expect(jobs[id]['continue-on-error']).toBeUndefined();
      expect(jobs[id].steps.filter((step) => step['continue-on-error'] !== undefined)).toEqual([]);
      expect(jobs[id].steps.filter((step) => step.if !== undefined && step.if !== 'always()')).toEqual([]);
    }
  });
});
