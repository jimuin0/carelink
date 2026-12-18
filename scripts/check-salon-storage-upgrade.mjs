// Runs the actual migration's storage section against synthetic historical
// policy states. Every case rolls back. Never a production repair command.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { disposableDatabaseProblem } from './disposable-db-guard.mjs';

function main() {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.CI !== 'true'
    || !['localhost', '127.0.0.1'].includes(process.env.PGHOST)
    || process.env.PGPORT !== '5432' || process.env.PGUSER !== 'postgres'
    || !process.env.PGPASSWORD || process.env.PGSERVICE || process.env.PGSERVICEFILE || process.env.PGHOSTADDR) {
    console.error('Registration storage upgrade environment refused before database access.');
    process.exitCode = 1;
    return;
  }
  if (disposableDatabaseProblem()) throw new Error('isolated disposable database required');
  const source = readFileSync(new URL('../supabase/migrations/20261011054500_salon_signed_upload_cutover.sql', import.meta.url), 'utf8');
  const blocks = [...source.matchAll(/-- BEGIN SALON STORAGE RECONCILIATION\n([\s\S]*?)-- END SALON STORAGE RECONCILIATION/g)];
  if (blocks.length !== 1 || /\b(?:BEGIN|COMMIT|ROLLBACK)\s*;/i.test(blocks[0][1])) {
    throw new Error('migration section boundary invalid');
  }
  const validationSource = readFileSync(new URL('../supabase/migrations/20261011080147_salon_signed_upload_policy_guard.sql', import.meta.url), 'utf8');
  const validations = [...validationSource.matchAll(/-- BEGIN SALON STORAGE WRITE POLICY VALIDATION\n([\s\S]*?)-- END SALON STORAGE WRITE POLICY VALIDATION/g)];
  if (validations.length !== 1 || /\b(?:BEGIN|COMMIT|ROLLBACK)\s*;/i.test(validations[0][1])) throw new Error('write policy validation boundary invalid');
  const section = validations[0][1] + blocks[0][1];
  const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '5432',
    PGUSER: 'postgres', PGPASSWORD: process.env.PGPASSWORD, PGSSLMODE: 'disable' };
  const run = sql => execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-d', 'carelink_shadow'],
    { env, encoding: 'utf8', input: sql, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const expectRejected = (sql, expected, name) => {
    try {
      run(sql);
    } catch (error) {
      const stderr = error && typeof error === 'object' && error.stderr
        ? String(error.stderr).trim() : '';
      if (stderr.includes(expected)) return;
      throw new Error(`Storage upgrade ${name} failed for an unexpected reason: ${stderr || 'psql reported no SQL error'}`);
    }
    throw new Error(`Storage upgrade ${name} was unexpectedly accepted`);
  };
  const guard = `BEGIN;
DO $$ BEGIN
  IF current_database() <> 'carelink_shadow'
    OR EXISTS (SELECT 1 FROM public.salons)
    OR EXISTS (SELECT 1 FROM public.salon_submission_intents)
    OR EXISTS (SELECT 1 FROM storage.objects) THEN
    RAISE EXCEPTION 'empty disposable storage required';
  END IF;
END $$;
CREATE FUNCTION pg_temp.require(ok boolean, assertion text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'storage upgrade assertion failed: %', assertion; END IF;
END $$;
CREATE TEMP TABLE untouched_policies AS SELECT * FROM pg_policies
  WHERE schemaname='storage' AND tablename='objects'
  AND policyname NOT IN ('Allow anonymous upload','Allow anonymous upload images only');
DROP POLICY IF EXISTS "Allow anonymous upload" ON storage.objects;
DROP POLICY IF EXISTS "Allow anonymous upload images only" ON storage.objects;
`;
  for (const name of ['legacy', 'image-only', 'both', 'strict-bucket']) {
    const legacy = name !== 'image-only';
    const imageOnly = name === 'image-only' || name === 'both';
    const strict = name === 'strict-bucket';
    const setup = `INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('carelink-uploads','carelink-uploads',true,NULL,NULL) ON CONFLICT (id) DO NOTHING;
${legacy ? `CREATE POLICY "Allow anonymous upload" ON storage.objects FOR INSERT TO anon WITH CHECK (bucket_id='carelink-uploads');` : ''}
${imageOnly ? `CREATE POLICY "Allow anonymous upload images only" ON storage.objects FOR INSERT TO anon WITH CHECK (bucket_id='carelink-uploads' AND storage.extension(name) IN ('png','jpg'));` : ''}
UPDATE storage.buckets SET public=${strict ? 'false' : 'true'},file_size_limit=${strict ? '5242880' : 'NULL'},
  allowed_mime_types=${strict ? "ARRAY['image/png']" : 'NULL'} WHERE id='carelink-uploads';`;
    const output = run(`${guard}${setup}\n${section}
SELECT pg_temp.require((SELECT count(*)=0 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Allow anonymous upload'), 'legacy policy removed');
SELECT pg_temp.require((SELECT count(*)=0 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
  AND policyname='Allow anonymous upload images only'), 'image-only policy removed');
SELECT pg_temp.require((SELECT public=${strict ? 'false' : 'true'} AND file_size_limit=${strict ? '5242880' : '10485760'}
  AND allowed_mime_types=${strict ? "ARRAY['image/png']" : "ARRAY['image/jpeg','image/png','image/webp','image/gif']"}
  FROM storage.buckets WHERE id='carelink-uploads'), 'bucket configuration preserved safely');
SELECT pg_temp.require(NOT EXISTS (
  (SELECT * FROM untouched_policies EXCEPT SELECT * FROM pg_policies)
  UNION ALL
  (SELECT * FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
    AND policyname NOT IN ('Allow anonymous upload','Allow anonymous upload images only')
    EXCEPT SELECT * FROM untouched_policies)), 'unrelated Storage policies unchanged');
-- The shadow bootstrap does not enable Storage RLS; enable it solely within
-- this rolled-back fixture to test expressions with the actual role.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT INSERT ON storage.objects TO anon, authenticated;
-- Positive control proves the fixture table itself accepts an object before
-- switching roles. Public-role failures must be RLS denial, not broken SQL.
INSERT INTO storage.objects(bucket_id,name) VALUES ('carelink-uploads','salons/synthetic.png');
SET LOCAL ROLE anon;
DO $$ DECLARE path text; BEGIN
  FOREACH path IN ARRAY ARRAY['salons/unsigned.png','salon-intents/synthetic.png','other/synthetic.png','salons/synthetic.svg'] LOOP
    BEGIN
      INSERT INTO storage.objects(bucket_id,name) VALUES ('carelink-uploads',path);
      RAISE EXCEPTION 'forbidden upload permitted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('carelink-uploads','salons/authenticated.png');
    RAISE EXCEPTION 'authenticated bypass permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SELECT 'upgrade-ok';
ROLLBACK;`);
    if (!output.includes('upgrade-ok')) throw new Error(`Storage upgrade ${name} missing upgrade completion marker`);
    console.log(`Storage upgrade ${name}: passed and rolled back.`);
  }
  // Deliberately invalid states must fail at their explicit reconciliation
  // guard, not at a later SQL syntax, permission or connection failure.
  for (const name of ['missing-policy', 'wrong-role', 'incompatible-mime']) {
    const setup = name === 'missing-policy' ? '' : `CREATE POLICY "Allow anonymous upload" ON storage.objects FOR INSERT TO ${name === 'wrong-role' ? 'authenticated' : 'anon'} WITH CHECK (bucket_id='carelink-uploads');`;
    const mime = name === 'incompatible-mime' ? "UPDATE storage.buckets SET allowed_mime_types=ARRAY['application/pdf'] WHERE id='carelink-uploads';" : '';
    const expected = name === 'wrong-role' ? 'registration write policy set requires reconciliation'
      : name === 'incompatible-mime' ? 'registration bucket MIME configuration requires reconciliation' : 'registration upload policy requires reconciliation';
    // Execute the actual multi-statement migration section with psql and
    // require its explicit guard error. A failed psql transaction is rolled
    // back when the disposable connection closes.
    expectRejected(`${guard}INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('carelink-uploads','carelink-uploads',true,NULL,NULL) ON CONFLICT (id) DO NOTHING;
${setup}${mime}
${section}`, expected, name);
    console.log(`Storage upgrade ${name}: explicit rejection passed and rolled back.`);
  }
  for (const [name, policy] of [
    ['alternate-anonymous', `CREATE POLICY synthetic_alternate ON storage.objects FOR INSERT TO anon WITH CHECK (true);`],
    ['alternate-all', `CREATE POLICY synthetic_alternate ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true);`],
    ['nonliteral-bypass', `CREATE POLICY synthetic_alternate ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id <> 'avatars');`],
    ['changed-known-policy', `DROP POLICY photos_insert_facility_admin ON storage.objects; CREATE POLICY photos_insert_facility_admin ON storage.objects FOR INSERT TO authenticated WITH CHECK (true);`],
    ['changed-legacy-policy', `DROP POLICY "Allow anonymous upload" ON storage.objects; CREATE POLICY "Allow anonymous upload" ON storage.objects FOR INSERT TO anon WITH CHECK (true);`],
  ]) {
    expectRejected(`${guard}CREATE POLICY "Allow anonymous upload" ON storage.objects FOR INSERT TO anon WITH CHECK (bucket_id='carelink-uploads');\n${policy}\n${section}`,
      'registration write policy set requires reconciliation', name);
    console.log(`Storage upgrade ${name}: complete write-policy rejection passed and rolled back.`);
  }
}
try { main(); } catch (error) {
  const stderr = error && typeof error === 'object' && error.stderr
    ? String(error.stderr).trim() : '';
  if (stderr) console.error(stderr);
  if (error instanceof Error && error.message.startsWith('Storage upgrade ')) console.error(error.message);
  console.error('Registration storage upgrade contract failed; no production repair was authorized.');
  process.exitCode = 1;
}
