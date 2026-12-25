/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const script = join(__dirname, '../../scripts/check-salon-storage-upgrade.mjs');
const isolated = { CI: 'true', GITHUB_ACTIONS: 'true', PGHOST: 'localhost', PGPORT: '5432',
  PGUSER: 'postgres', PGPASSWORD: 'synthetic-fixture-only', PATH: '/nonexistent-fixture-tools' };
test.each([
  { CI: '' }, { GITHUB_ACTIONS: '' }, { PGHOST: 'production.invalid' },
  { PGHOST: 'localhost.production.invalid' }, { PGHOST: '' }, { PGPORT: '5433' },
  { PGUSER: 'other' }, { PGPASSWORD: '' }, { PGSERVICE: 'other' },
  { PGSERVICEFILE: '/other' }, { PGHOSTADDR: '192.0.2.1' },
])('storage upgrade refuses an unapproved environment before database access %#', overrides => {
  const result = spawnSync(process.execPath, [script], { env: { ...isolated, ...overrides }, encoding: 'utf8' });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('Registration storage upgrade environment refused before database access.\n');
});
test('valid environment with no database tool is a distinct failure, never a passing rejection', () => {
  const result = spawnSync(process.execPath, [script], { env: isolated, encoding: 'utf8' });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('Registration storage upgrade contract failed; no production repair was authorized.\n');
});
test('upgrade fixture executes the actual migration section and is wired before nonempty concurrency fixtures', () => {
  const additive = readFileSync(join(process.cwd(), 'supabase/migrations/20260930075129_salon_photo_manifest.sql'), 'utf8');
  expect(additive).not.toMatch(/(?:INSERT INTO|UPDATE|ON)\s+storage\./i);
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261011054500_salon_signed_upload_cutover.sql'), 'utf8');
  expect(sql.match(/-- BEGIN SALON STORAGE RECONCILIATION/g)).toHaveLength(1);
  expect(sql.match(/-- END SALON STORAGE RECONCILIATION/g)).toHaveLength(1);
  expect(sql).toContain('AS allowed_mime(mime)');
  expect(sql).toContain('WHERE allowed_mime.mime IN');
  const code = readFileSync(script, 'utf8');
  expect(code).toContain('20261011054500_salon_signed_upload_cutover.sql');
  expect(code).toContain('20261011080147_salon_signed_upload_policy_guard.sql');
  expect(code).toContain('alternate-anonymous');
  expect(code).toContain('alternate-all');
  expect(code).toContain('nonliteral-bypass');
  expect(code).toContain('changed-known-policy');
  expect(code).toContain('changed-legacy-policy');
  expect(code).not.toContain('salon_legacy_authenticated_image_insert');
  expect(code).toContain("current_database() <> 'carelink_shadow'");
  expect(code).toContain('const expectRejected = (sql, expected, name)');
  expect(code).toContain('expectRejected(`${guard}INSERT INTO storage.buckets');
  expect(code).not.toContain('EXECUTE $migration$');
  expect(code).toContain('missing upgrade completion marker');
  expect(code).toContain("'bucket configuration preserved safely'");
  expect(code).toContain("'unrelated Storage policies unchanged'");
  expect(code).toContain("INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)");
  expect(code).toContain('expectRejected(`${guard}INSERT INTO storage.buckets');
  expect(code).toContain('ROLLBACK;');
  expect(code).not.toMatch(/\bCOMMIT;/);
  const ci = readFileSync(join(process.cwd(), '.github/workflows/schema-fingerprint.yml'), 'utf8');
  const upgrade = ci.indexOf('run: node scripts/check-salon-storage-upgrade.mjs');
  expect(upgrade).toBeGreaterThan(0);
  expect(upgrade).toBeLessThan(ci.indexOf('run: node scripts/check-salon-intent-concurrency.mjs'));
});
test('forward signed-upload cutover is replayed once by supabase start without the former deferred overlay', () => {
  const activeMigrations = readdirSync(join(process.cwd(), 'supabase/migrations'));
  expect(activeMigrations.filter(name => name.includes('salon_signed_upload_cutover'))).toEqual(['20261011054500_salon_signed_upload_cutover.sql']);
  const active = readFileSync(join(process.cwd(), 'supabase/migrations/20261011054500_salon_signed_upload_cutover.sql'), 'utf8');
  const frozen = readFileSync(join(process.cwd(), 'supabase/deferred-migrations/20260927000001_salon_signed_upload_cutover.sql'), 'utf8');
  const section = (sql: string) => sql.split('-- BEGIN SALON STORAGE RECONCILIATION\n')[1].split('-- END SALON STORAGE RECONCILIATION')[0];
  expect(section(active)).toBe(section(frozen));
  const validation = readFileSync(join(process.cwd(), 'supabase/migrations/20261011080147_salon_signed_upload_policy_guard.sql'), 'utf8');
  expect(validation).toContain("p.cmd IN ('INSERT','ALL')");
  expect(validation.indexOf('registration write policy set requires reconciliation')).toBeLessThan(validation.indexOf('DROP POLICY'));
  expect(validation).toContain("'with_check',p.with_check");
  expect(active).not.toMatch(/DELETE\s+FROM\s+storage\.objects/i);
  const workflow = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
  // The start step retries across image registries (2026-10-23), so it is a multi-line run
  // that invokes `supabase start`; it must still come before the E2E run.
  const start = workflow.indexOf('name: Start Supabase (fresh-apply gate)');
  const e2e = workflow.indexOf('- name: Production Build and HTTPS E2E Tests');
  const executed = e2eInvocations(workflow);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(e2e).toBeGreaterThan(start);
  expect(executed).toHaveLength(1);
  expect(workflow.slice(start, e2e)).toMatch(/\bsupabase start\b/);
  expect(workflow).not.toContain('Apply deferred signed-upload cutover');
  expect(workflow).not.toContain('< supabase/deferred-migrations/20260927000001_salon_signed_upload_cutover.sql');
  expect(workflow).not.toContain('supabase db query --linked');
});

// E2E runs inside the Playwright container (2026-12-06). Returns the lines that really run
// the E2E script as the container command of one continued `docker run`.
function e2eInvocations(workflow: string): string[] {
  const e2e = workflow.indexOf('- name: Production Build and HTTPS E2E Tests');
  const nextStep = workflow.indexOf('\n      - name:', e2e + 1);
  const e2eStep = workflow.slice(e2e, nextStep < 0 ? undefined : nextStep);
  // The container is given the script directly as its command (no shell). Check the raw
  // lines (no trimming, no comment removal): from `docker run` to the script, every line
  // must be a non-comment line ending in exactly ` \\` (nothing after the backslash), so a
  // commented or broken continuation, an echo, or a disabled `docker run` cannot pass.
  // Neither the E2E job, the Supabase start step it depends on, nor the E2E step itself may
  // be conditional: an `if:` on any of them could skip the E2E run. The one exception is the
  // pinned job condition below: it skips E2E on main only when the same tree already passed on
  // the pull request (scripts/ci-reuse-pr-result.mjs). It must match exactly.
  const jobStart = workflow.indexOf('\n  e2e-test:\n');
  const jobEnd = workflow.indexOf('\n  security-scan:', jobStart + 1);
  if (jobStart < 0 || jobEnd < 0) return [];
  const jobGates = workflow.slice(jobStart, jobEnd).split('\n').filter(line => /^ {4}(if|needs):/.test(line));
  if (jobGates.length !== E2E_JOB_GATES.length || jobGates.some((line, i) => line !== E2E_JOB_GATES[i])) return [];
  const supabaseStep = workflow.indexOf('- name: Start Supabase (fresh-apply gate)');
  const supabaseEnd = workflow.indexOf('\n      - name:', supabaseStep + 1);
  if (supabaseStep < 0 || /^ {8}if:/m.test(workflow.slice(supabaseStep, supabaseEnd))) return [];
  if (/^ {8}if:/m.test(e2eStep)) return [];
  const raw = e2eStep.split('\n');
  // The run block may hold only comments and that one command: any other shell line
  // (e.g. a leftover `exit 0` before it) could end the step before the container starts.
  const runAt = raw.findIndex(line => line === '        run: |');
  const envAt = raw.findIndex((line, i) => i > runAt && /^ {8}\S/.test(line));
  if (runAt < 0) return [];
  const commands = raw.slice(runAt + 1, envAt < 0 ? undefined : envAt).filter(line => line.trim() && !line.trim().startsWith('#'));
  // Pin the whole command line by line. Any change to its flags (e.g. `--detach`, which would
  // let the step finish before the tests do) must be a deliberate edit of this expectation.
  if (commands.length !== E2E_DOCKER_RUN.length || commands.some((line, i) => line !== E2E_DOCKER_RUN[i])) return [];
  // The pinned lines must also be contiguous in the raw block: a comment line inside the
  // continued command ends it early in bash, even though it is filtered out above.
  const startAt = raw.indexOf(E2E_DOCKER_RUN[0]);
  if (startAt < 0 || E2E_DOCKER_RUN.some((line, i) => raw[startAt + i] !== line)) return [];
  return [commands[commands.length - 1]];
}

const E2E_JOB_GATES = [
  '    needs: [reuse, lint-typecheck]',
  "    if: ${{ !cancelled() && needs.lint-typecheck.result == 'success' && needs.reuse.outputs.reuse != 'true' }}",
];

const E2E_DOCKER_RUN = [
  '          node scripts/ci-isolation.mjs run --rm --network none --ipc private --shm-size=1g \\',
  '            --user "$(id -u):$(id -g)" \\',
  '            -e HOME=/tmp \\',
  '            -e CI -e GITHUB_ACTIONS -e RUNNER_ENVIRONMENT -e RUNNER_TEMP=/tmp \\',
  '            -e SALON_REGISTRATION_V2_ENABLED -e SKIP_ENV_VALIDATION -e PLAYWRIGHT_BASE_URL \\',
  '            -e NEXT_PUBLIC_SUPABASE_URL -e NEXT_PUBLIC_SUPABASE_ANON_KEY -e SUPABASE_SERVICE_ROLE_KEY \\',
  '            -v "$GITHUB_WORKSPACE:$GITHUB_WORKSPACE" \\',
  '            -w "$GITHUB_WORKSPACE" \\',
  '            "$PLAYWRIGHT_IMAGE" \\',
  '            node scripts/run-ci-e2e.mjs',
];

test('E2E invocation guard rejects commented, broken, echoed or disabled container runs', () => {
  const workflow = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
  expect(e2eInvocations(workflow)).toHaveLength(1);
  const mutations: Array<[string, string]> = [
    ['            -e HOME=/tmp \\', '            # -e HOME=/tmp \\'],
    ['            -e HOME=/tmp \\', '            -e HOME=/tmp \\ '],
    ['            node scripts/run-ci-e2e.mjs', '            # node scripts/run-ci-e2e.mjs'],
    ['            node scripts/run-ci-e2e.mjs', '            echo "a && node scripts/run-ci-e2e.mjs"'],
    ['--ipc private', '--ipc host'],
    ['--network none', '--network host'],
    ['--shm-size=1g', '--shm-size=1g -v /var/run/docker.sock:/var/run/docker.sock'],
    ['          node scripts/ci-isolation.mjs run --rm', '          # node scripts/ci-isolation.mjs run --rm'],
    ['-w "$GITHUB_WORKSPACE" \\', '-w "$GITHUB_WORKSPACE"'],
    ['            -e HOME=/tmp \\', '            -e HOME=/tmp # runner home \\'],
    ['      - name: Production Build and HTTPS E2E Tests\n', '      - name: Production Build and HTTPS E2E Tests\n        if: ${{ false }}\n'],
    ['  e2e-test:\n', '  e2e-test:\n    if: ${{ false }}\n'],
    ["needs.lint-typecheck.result == 'success' && needs.reuse.outputs.reuse != 'true'", "needs.lint-typecheck.result == 'success' && needs.reuse.outputs.reuse == 'true'"],
    ["needs.lint-typecheck.result == 'success' && needs.reuse.outputs.reuse != 'true'", "needs.lint-typecheck.result == 'success' && needs.reuse.outputs.reuse != 'true' && github.event_name == 'push'"],
    ['    needs: [reuse, lint-typecheck]\n', '    needs: [lint-typecheck]\n'],
    ['          node scripts/ci-isolation.mjs run --rm', '          exit 0\n          node scripts/ci-isolation.mjs run --rm'],
    ['          node scripts/ci-isolation.mjs run --rm --network none', '          node scripts/ci-isolation.mjs run --rm --detach --network none'],
    ['            -e HOME=/tmp \\', '            # Home directory for the runner user\n            -e HOME=/tmp \\'],
    ['            node scripts/run-ci-e2e.mjs\n', '            node scripts/run-ci-e2e.mjs\n          exit 1\n'],
    ['      - name: Start Supabase (fresh-apply gate)\n', '      - name: Start Supabase (fresh-apply gate)\n        if: ${{ false }}\n'],
  ];
  for (const [from, to] of mutations) {
    expect(workflow.split(from)).toHaveLength(2);
    expect(e2eInvocations(workflow.replace(from, to))).toHaveLength(0);
  }
});
