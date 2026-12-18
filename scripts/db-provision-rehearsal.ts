/**
 * Local proof that deploy/postgres/provision.sql gives the studio runtime role DML but no DDL, no setval/ALTER on
 * sequences and no writes to the migration bookkeeping, and that re-running it after migrations keeps it that way.
 * Runs against the local test PostgreSQL (TEST_DATABASE_ADMIN_URL, default claude_dev on localhost) only,
 * using a throwaway database and two throwaway roles that are dropped (and verified gone) at the end.
 * Never point TEST_DATABASE_ADMIN_URL at a production server.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import postgres from 'postgres';
import { getSchemaStatus, runMigrations } from '../server/db/migrate';
import { replaceWorkspaceData } from '../server/db/replaceWorkspace';
import { applyWriteBatch, recordRenderArtifact } from '../server/db/workspaceRepository';
import { TEST_DB_NAME_RE, dropTestDatabase, sweepStaleTestDatabases, testAdminUrl } from '../server/db/testDb';
import { createSeedWorkspace } from '../server/storage';
import { stripView } from '../src/utils/workspaceDiff';
import type { MasterRenderResult } from '../src/types/media';

const run = promisify(execFile);
const ROLE_RE = /^mm_rehearse_(\d{10})_([a-f0-9]{8})_(owner|app)$/;
const STALE_MS = 6 * 60 * 60 * 1000;
const PROVISION_SQL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../deploy/postgres/provision.sql');

let failures = 0;
function report(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

async function expectSqlState(name: string, code: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    report(name, false, 'statement succeeded');
  } catch (err) {
    const state = (err as { code?: string }).code;
    report(name, state === code, `SQLSTATE ${state ?? 'none'}`);
  }
}

function urlAs(role: string, password: string, db: string): string {
  const url = new URL(testAdminUrl());
  url.username = role;
  url.password = password;
  url.pathname = '/' + db;
  return url.toString();
}

async function sweepStaleRoles(): Promise<void> {
  const admin = postgres(testAdminUrl(), { max: 1, onnotice: () => {} });
  try {
    const rows = await admin<{ rolname: string }[]>`select rolname from pg_roles where rolname like 'mm\\_rehearse\\_%'`;
    for (const { rolname } of rows) {
      const m = ROLE_RE.exec(rolname);
      if (!m || Number(m[1]) * 1000 >= Date.now() - STALE_MS) continue;
      try {
        await admin.unsafe(`drop role if exists "${rolname}"`);
        console.log(`swept stale rehearsal role ${rolname}`);
      } catch {
        console.log(`could not drop stale rehearsal role ${rolname}; continuing`);
      }
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
}

async function main(): Promise<void> {
  const epoch = Math.floor(Date.now() / 1000);
  const suffix = randomBytes(4).toString('hex');
  const db = `mustangmation_test_${epoch}_${suffix}`;
  const owner = `mm_rehearse_${epoch}_${suffix}_owner`;
  const app = `mm_rehearse_${epoch}_${suffix}_app`;
  // A second, never-provisioned set of names for the "no passwords" refusal check; also cleaned up if anything leaks.
  const probeSuffix = randomBytes(4).toString('hex');
  const probeDb = `mustangmation_test_${epoch}_${probeSuffix}`;
  const probeOwner = `mm_rehearse_${epoch}_${probeSuffix}_owner`;
  const probeApp = `mm_rehearse_${epoch}_${probeSuffix}_app`;
  if (![db, probeDb].every((n) => TEST_DB_NAME_RE.test(n)) || ![owner, app, probeOwner, probeApp].every((n) => ROLE_RE.test(n))) {
    throw new Error('Generated rehearsal names failed validation.');
  }
  const ownerPassword = randomBytes(16).toString('hex');
  const appPassword = randomBytes(16).toString('hex');

  await sweepStaleTestDatabases('test');
  await sweepStaleRoles();

  let ownerSql: postgres.Sql | undefined;
  let appSql: postgres.Sql | undefined;
  try {
    // Passwords travel in the environment, never as psql arguments (A-IN-07); role and database names are not secret.
    const provision = () => run('psql', [
      testAdminUrl(), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', `db=${db}`, '-v', `owner=${owner}`, '-v', `app=${app}`,
      '-f', PROVISION_SQL,
    ], { env: { ...process.env, MM_OWNER_PASSWORD: ownerPassword, MM_APP_PASSWORD: appPassword } });
    await provision();
    report('provision.sql applies', true);

    ownerSql = postgres(urlAs(owner, ownerPassword, db), { max: 1, onnotice: () => {} });
    const { applied } = await runMigrations(ownerSql);
    report('owner role runs migrations', applied.length > 0, `${applied.length} applied`);

    appSql = postgres(urlAs(app, appPassword, db), { max: 2, onnotice: () => {} });
    const sql = appSql;

    await sql`insert into studio.studio_meta (key, value) values ('rehearsal', '{"n":1}'::jsonb)`;
    await sql`update studio.studio_meta set value = '{"n":2}'::jsonb where key = 'rehearsal'`;
    const [meta] = await sql<{ value: { n: number } }[]>`select value from studio.studio_meta where key = 'rehearsal'`;
    report('runtime role can insert/update/select studio_meta', meta?.value.n === 2);
    const [{ seq }] = await sql<{ seq: string }[]>`select nextval('studio.change_seq')::text as seq`;
    report('runtime role can use change_seq', Number(seq) > 0);

    await expectSqlState('runtime role cannot CREATE TABLE in studio', '42501', () => sql`create table studio.x (id int)`);
    await expectSqlState('runtime role cannot DROP studio.topics', '42501', () => sql`drop table studio.topics`);
    await expectSqlState('runtime role cannot ALTER studio.topics', '42501', () => sql`alter table studio.topics add column x int`);
    await expectSqlState('runtime role cannot CREATE TABLE in public', '42501', () => sql`create table public.x (id int)`);

    const assertBookkeepingDenied = async (when: string): Promise<void> => {
      await expectSqlState(`runtime role cannot setval change_seq (${when})`, '42501', () => sql`select setval('studio.change_seq', 1)`);
      await expectSqlState(`runtime role cannot ALTER change_seq (${when})`, '42501', () => sql`alter sequence studio.change_seq restart with 1`);
      await expectSqlState(`runtime role cannot insert into schema_migrations (${when})`, '42501',
        () => sql`insert into studio.schema_migrations (version, name, checksum) values ('9999', 'forged', ${'a'.repeat(64)})`);
      await expectSqlState(`runtime role cannot update schema_migrations (${when})`, '42501', () => sql`update studio.schema_migrations set name = name`);
      await expectSqlState(`runtime role cannot delete from schema_migrations (${when})`, '42501', () => sql`delete from studio.schema_migrations`);
      await sql`insert into studio.audit_events (actor_label, action, outcome) values ('rehearsal', 'auth.sign_in', 'success')`;
      report(`runtime role can append to audit_events (${when})`, true);
      const [{ n: auditRows }] = await sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events`;
      report(`runtime role reads audit_events (${when})`, auditRows >= 1, `${auditRows} rows`);
      await expectSqlState(`runtime role cannot update audit_events (${when})`, '42501', () => sql`update studio.audit_events set actor_label = actor_label`);
      await expectSqlState(`runtime role cannot delete from audit_events (${when})`, '42501', () => sql`delete from studio.audit_events`);
      await expectSqlState(`runtime role cannot truncate audit_events (${when})`, '42501', () => sql`truncate studio.audit_events`);
      await expectSqlState(`runtime role cannot update approvals (${when})`, '42501', () => sql`update studio.approvals set approved_by_label = approved_by_label`);
      await expectSqlState(`runtime role cannot delete from approvals (${when})`, '42501', () => sql`delete from studio.approvals`);
      await expectSqlState(`runtime role cannot truncate approvals (${when})`, '42501', () => sql`truncate studio.approvals`);
      const email = `rehearsal-${when.replace(/\W+/g, '-')}@example.test`;
      const [account] = await sql<{ id: string }[]>`insert into studio.users (email, display_name, role, status) values (${email}, 'Rehearsal', 'editor', 'invited') returning id`;
      await sql`update studio.users set display_name = 'Rehearsal' where id = ${account.id}`;
      report(`runtime role keeps DML on studio.users (${when})`, true);
      const status = await getSchemaStatus(sql);
      report(`runtime role reads schema_migrations and sees a current schema (${when})`, status.current);
    };
    await assertBookkeepingDenied('after migrations');

    // Phase 4: the runtime role keeps DML on jobs and artifact_versions and can append approvals.
    {
      let ok = false;
      let detail = '';
      try {
        const [job] = await sql<{ id: string }[]>`insert into studio.jobs (id, kind, topic_id, topic_code, fingerprint, serial_key, created_by_label, created_via)
          values (gen_random_uuid(), 'render', 1, 'R01', repeat('a',64), 'render:R01', 'Rehearsal', 'api') returning id`;
        await sql`update studio.jobs set state = 'running' where id = ${job.id}`;
        await sql`delete from studio.jobs where id = ${job.id}`;
        ok = true;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      report('runtime role keeps DML on studio.jobs', ok, detail);
      ok = false;
      detail = '';
      try {
        await sql`insert into studio.artifact_versions (topic_code, kind, version, filename, status, created_by_label)
          values ('R01', 'master', 1, 'rehearsal.mp4', 'pending', 'Rehearsal')`;
        ok = true;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      report('runtime role can insert studio.artifact_versions', ok, detail);
      ok = false;
      detail = '';
      try {
        await sql`insert into studio.approvals (topic_id, stage, revision, approved_by_label, source)
          values (1, 'storyboard', repeat('b',64), 'Rehearsal', 'user')`;
        const rows = await sql`select 1 from studio.approvals`;
        ok = rows.length >= 1;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      report('runtime role can append and read studio.approvals', ok, detail);
    }

    // Re-running provision.sql after migrations re-grants table DML; the schema_migrations and sequence limits must survive.
    await provision();
    report('provision.sql re-runs after migrations', true);
    await assertBookkeepingDenied('after re-provisioning');

    {
      const env = { ...process.env };
      delete env.MM_OWNER_PASSWORD;
      delete env.MM_APP_PASSWORD;
      let refused = false;
      try {
        await run('psql', [
          testAdminUrl(), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', `db=${probeDb}`, '-v', `owner=${probeOwner}`, '-v', `app=${probeApp}`,
          '-f', PROVISION_SQL,
        ], { env });
      } catch {
        refused = true;
      }
      const admin = postgres(testAdminUrl(), { max: 1, onnotice: () => {} });
      try {
        const leaked = await admin`select 1 from pg_roles where rolname in ${admin([probeOwner, probeApp])}`;
        report('provision.sql refuses to create roles without passwords in the environment', refused && leaked.length === 0);
      } finally {
        await admin.end({ timeout: 5 });
      }
    }

    const seed = stripView(createSeedWorkspace());
    await sql.begin((tx) => replaceWorkspaceData(tx, seed));
    report('runtime role seeds the workspace', true);

    const topic13 = seed.topics.find((t) => t.id === 13);
    if (!topic13) throw new Error('Seed workspace has no topic 13.');
    const batch = await applyWriteBatch(sql, [
      { op: 'update', kind: 'topic', id: 13, baseVersion: 1, changes: [{ field: 'title', base: topic13.title, next: 'Rehearsal title' }] },
    ]);
    report('runtime role applies a write batch', batch.results[0]?.status === 'applied', batch.results[0]?.status);

    const result = {
      filename: 'master_013.mp4', downloadUrl: '/x', narration: 'local-synthesis',
      report: { checks: [], passedAllHardChecks: true },
    } as unknown as MasterRenderResult;
    await recordRenderArtifact(sql, { topicCode: '013', source: 'studio-render', result });
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from studio.render_artifacts`;
    report('runtime role records a render artifact (identity sequence)', n === 1);
  } catch (err) {
    report('rehearsal ran to completion', false, err instanceof Error ? err.message : 'unknown error');
  } finally {
    await appSql?.end({ timeout: 5 }).catch(() => undefined);
    await ownerSql?.end({ timeout: 5 }).catch(() => undefined);
    const admin = postgres(testAdminUrl(), { max: 1, onnotice: () => {} });
    try {
      await dropTestDatabase(db);
      await dropTestDatabase(probeDb);
      for (const role of [owner, app, probeOwner, probeApp]) {
        if (!ROLE_RE.test(role)) throw new Error('Refusing to drop an unexpected role name.');
        await admin.unsafe(`drop role if exists "${role}"`);
      }
      const dbs = await admin`select 1 from pg_database where datname in ${admin([db, probeDb])}`;
      const roles = await admin`select 1 from pg_roles where rolname in ${admin([owner, app, probeOwner, probeApp])}`;
      report('throwaway database and roles are gone', dbs.length === 0 && roles.length === 0);
    } catch (err) {
      report('cleanup', false, err instanceof Error ? err.message : 'unknown error');
    } finally {
      await admin.end({ timeout: 5 });
    }
  }
  process.exit(failures === 0 ? 0 : 1);
}

await main();
