// Restricted to GitHub ephemeral PG17 or the explicit local shadow container. Never use
// this as a production probe: it creates synthetic receipts and outbox rows.
import { execFileSync, spawn } from 'node:child_process';
import { disposableDatabaseProblem } from './disposable-db-guard.mjs';
import { requireDedicatedDockerHost } from './local-docker-host.mjs';

const localDocker = process.argv[2] === '--local-docker-shadow';
const binary = localDocker ? 'docker' : 'psql';
const args = [...(localDocker ? ['exec','-i','supabase_db_carelink','psql','-U','postgres'] : []), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-d', 'carelink_shadow'];
const intent = '63000000-0000-4000-8000-000000000001';
const expiringIntent = '63000000-0000-4000-8000-000000000002';
const photoIntent = '63000000-0000-4000-8000-000000000003';
const payload = JSON.stringify({
  facility_name: 'Synthetic concurrent fixture', business_type: 'ヘアサロン',
  representative_name: 'Synthetic representative', contact_name: 'Synthetic contact',
  email: 'concurrent-fixture@example.invalid', phone: '09000000000',
  features: [], photo_urls: [], has_parking: false, source: 'register',
});
async function main() {
  if (process.argv.length > 3 || (process.argv[2] && !localDocker)
    || process.env.PGSERVICE || process.env.PGSERVICEFILE || process.env.PGHOSTADDR) {
    console.error('Registration concurrency environment refused before database access.'); process.exitCode=1; return;
  }
  let dbEnv;
  if (localDocker) {
    requireDedicatedDockerHost();
    dbEnv = { PATH: process.env.PATH, DOCKER_HOST: process.env.DOCKER_HOST, DOCKER_CONFIG: process.env.DOCKER_CONFIG };
  } else {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.CI !== 'true'
      || !['localhost','127.0.0.1'].includes(process.env.PGHOST) || process.env.PGPORT !== '5432'
      || process.env.PGUSER !== 'postgres' || !process.env.PGPASSWORD) {
      console.error('Registration concurrency environment refused before database access.'); process.exitCode=1; return;
    }
    dbEnv = { PATH: process.env.PATH, PGHOST:'127.0.0.1',PGPORT:'5432',PGUSER:'postgres',PGPASSWORD:process.env.PGPASSWORD,PGSSLMODE:'disable' };
  }
  if (disposableDatabaseProblem()) throw new Error('isolated disposable database required');
  execFileSync(binary, args, { env: dbEnv, encoding: 'utf8', input: `
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'carelink_shadow' OR EXISTS (SELECT 1 FROM public.salons)
    OR EXISTS (SELECT 1 FROM public.salon_submission_intents) THEN
    RAISE EXCEPTION 'empty disposable schema required';
  END IF;
END $$;
INSERT INTO public.salon_submission_intents
  (id, proof_hash, canonical_version, hmac_scheme, prepare_expires_at)
VALUES ('${intent}',repeat('a',64),1,'proof-hkdf-sha256-v1',now()+interval '1 day'),
  ('${expiringIntent}',repeat('a',64),1,'proof-hkdf-sha256-v1',now()+interval '1 day'),
  ('${photoIntent}',repeat('a',64),1,'proof-hkdf-sha256-v1',now()+interval '1 day');
INSERT INTO public.salon_submission_photos(intent_id,selection_id,slot,mime_type,byte_size)
SELECT '${photoIntent}',gen_random_uuid(),(n%7)::smallint,'image/png',1 FROM generate_series(1,27) n;
COMMIT;`, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });

  const outcomes = await contend(dbEnv, intent, false);
  const receipts = new Set();
  let committed = 0;
  let replay = 0;
  for (const outcome of outcomes) {
    const match = /^(committed|replay)\|([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(outcome);
    if (!match) throw new Error('invalid concurrent outcome');
    receipts.add(match[2]);
    if (match[1] === 'committed') committed++;
    else replay++;
  }
  if (committed !== 1 || replay !== 19 || receipts.size !== 1) throw new Error('duplicate or missing receipt');
  const expired = await contend(dbEnv, expiringIntent, true);
  if (expired.length !== 20 || expired.some(outcome => outcome !== 'unverified|')) {
    throw new Error('capability expiration during lock wait was not enforced');
  }
  const photoOutcomes = await contend(dbEnv, photoIntent, false, true);
  if (photoOutcomes.filter(outcome => /^prepared\|[a-f0-9-]{36}$/.test(outcome)).length !== 1
    || photoOutcomes.filter(outcome => outcome === 'limit|').length !== 19) {
    throw new Error('concurrent photo selection cap was not enforced');
  }
  const counts = execFileSync(binary, args, { env: dbEnv, encoding: 'utf8', timeout: 30000,
    stdio: ['pipe', 'pipe', 'pipe'], input: `SELECT
      (SELECT count(*) FROM public.salons)::text || '|' ||
      (SELECT count(*) FROM public.webhook_retry_queue WHERE registration_id=(SELECT salon_id FROM public.salon_submission_intents WHERE id='${intent}'))::text || '|' ||
      (SELECT count(*) FROM public.salon_submission_intents WHERE id='${intent}' AND salon_id IS NOT NULL)::text || '|' ||
      (SELECT count(*) FROM public.salon_submission_intents WHERE id='${expiringIntent}' AND salon_id IS NULL)::text || '|' ||
      (SELECT count(*) FROM public.salon_submission_photos WHERE intent_id='${photoIntent}')::text;` }).trim();
  if (counts !== '1|2|1|1|28') throw new Error('atomic receipt/outbox/photo count mismatch');
  console.log('Registration concurrency passed: 20 lock-waiting calls, 1 receipt, 2 distinct logical notifications; 20 calls rejected after capability expiry during lock wait; 20 competing selections respect the photo cap. Disposable CI data only.');
}

async function contend(dbEnv, targetIntent, expireWhileWaiting, preparePhotos = false) {
  const sql = `SET ROLE service_role;
SELECT outcome || '|' || coalesce(receipt_id::text, '') FROM public.commit_salon_submission_with_consent(
  '${targetIntent}', repeat('a',64), 1::smallint, 'proof-hkdf-sha256-v1', repeat('b',64),
  $registration$${payload}$registration$::jsonb,'7680f8bffe58b63041fb8afd0c9e81e69dbe5dabafdbe7a73bbc9d2c86f8f04a');`;
  // Hold the intent row until all 20 clients are actually waiting for a lock.
  // Merely spawning 20 processes does not prove overlapping database work.
  let announceReady;
  const ready = new Promise(resolve => { announceReady = resolve; });
  const coordinator = spawn(binary, args, { env: dbEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  let coordinatorOutput = '';
  const coordinated = new Promise(resolve => {
    const timer = setTimeout(() => { coordinator.kill('SIGTERM'); announceReady(false); resolve(false); }, 30000);
    coordinator.stdout.on('data', chunk => {
      coordinatorOutput += chunk;
      if (coordinatorOutput.length > 4096) coordinator.kill('SIGTERM');
      if (coordinatorOutput.includes('intent-locked\n')) announceReady(true);
    });
    coordinator.stderr.resume();
    coordinator.on('error', () => { clearTimeout(timer); announceReady(false); resolve(false); });
    coordinator.on('close', code => {
      clearTimeout(timer);
      announceReady(false);
      resolve(code === 0 && coordinatorOutput.includes('contention-observed'));
    });
    coordinator.stdin.on('error', () => { coordinator.kill('SIGTERM'); announceReady(false); });
  });
  coordinator.stdin.end(`BEGIN;
SELECT id FROM public.salon_submission_intents WHERE id='${targetIntent}' FOR UPDATE;
SELECT 'intent-locked';
DO $$ DECLARE deadline timestamptz := clock_timestamp() + interval '20 seconds'; BEGIN
  LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN (SELECT count(*) FROM pg_stat_activity
      WHERE datname = current_database() AND application_name = 'carelink-intent-client'
        AND state = 'active' AND wait_event_type = 'Lock') = 20;
    IF clock_timestamp() > deadline THEN RAISE EXCEPTION 'twenty blocked clients not observed'; END IF;
    PERFORM pg_sleep(0.05);
  END LOOP;
END $$;
SELECT 'contention-observed';
${expireWhileWaiting ? `
-- Move this synthetic row's deadline just beyond all observed call starts,
-- then let real time cross it while the lock remains held. Using now() in the
-- RPC would incorrectly authorize these already-started transactions.
UPDATE public.salon_submission_intents
  SET created_at=clock_timestamp()-interval '72 hours'+interval '1 second'
  WHERE id='${targetIntent}';
SELECT pg_sleep(1.1);
` : ''}
COMMIT;`);
  if (!await ready) { await coordinated; throw new Error('coordinator did not acquire intent lock'); }

  const outcomes = await Promise.all(Array.from({ length: 20 }, (_, index) => new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env: { ...dbEnv, PGAPPNAME: 'carelink-intent-client' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let size = 0;
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('concurrent query timeout')); }, 30000);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 4096) { child.kill('SIGTERM'); reject(new Error('unexpected query output')); }
      else output += chunk;
    });
    // Synthetic fixture errors are reported by a fixed label, never raw SQL or credentials.
    child.stderr.resume();
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error('concurrent query failed'));
      else resolve(output.trim());
    });
    child.stdin.on('error', error => { clearTimeout(timer); reject(error); });
    child.stdin.end("SET application_name='carelink-intent-client';\n" + (preparePhotos ? `SET ROLE service_role;
SELECT outcome || '|' || coalesce(photo_id::text, '') FROM public.prepare_salon_photo(
  '${targetIntent}',repeat('a',64),'66000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}',
  0::smallint,'image/png',1::bigint);` : sql));
  })));
  if (!await coordinated) throw new Error('database contention was not observed');
  return outcomes;
}

main().catch(error => {
  if (localDocker && process.env.CARELINK_CONCURRENCY_DIAGNOSTIC === '1') console.error(error.message);
  console.error('Registration concurrency contract failed; no production probe was authorized.');
  process.exitCode = 1;
});
