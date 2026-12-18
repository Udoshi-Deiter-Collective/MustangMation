import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test, { after } from 'node:test';
import postgres from 'postgres';
import { restrictApprovalsAppendOnly, runMigrations } from '../db/migrate';
import { createTestDatabase, createdTestDatabaseNames, databaseExists, databaseUrlFor, testAdminUrl } from '../db/testDb';

const ROLE_RE = /^mm_test_app_[a-f0-9]{16}$/;
const REV = 'b'.repeat(64);

after(async () => {
  for (const name of createdTestDatabaseNames()) {
    assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
  }
});

test('approvals are append-only for the runtime role (grants) and the owner (trigger)', async () => {
  const db = await createTestDatabase();
  const role = `mm_test_app_${randomBytes(8).toString('hex')}`;
  assert.match(role, ROLE_RE);
  const password = randomBytes(16).toString('hex');
  let roleSql: postgres.Sql | undefined;
  try {
    // Owner: the trigger refuses update, delete and truncate.
    await db.sql`insert into studio.approvals (topic_id, stage, revision, approved_by_label, source) values (1, 'storyboard', ${REV}, 'Owner', 'user')`;
    const trigger = (err: unknown) => (err as { code?: string; message?: string }).code === '42501' && /append-only/.test((err as Error).message);
    await assert.rejects(() => db.sql`update studio.approvals set approved_by_label = 'x'`, trigger);
    await assert.rejects(() => db.sql`delete from studio.approvals`, trigger);
    await assert.rejects(() => db.sql`truncate studio.approvals`, trigger);

    await db.sql.unsafe(`create role "${role}" login password '${password}'`);
    await db.sql.unsafe(`grant usage on schema studio to "${role}"`);
    await db.sql.unsafe(`grant select, insert, update, delete, truncate on all tables in schema studio to "${role}"`);
    await db.sql.unsafe(`grant usage on all sequences in schema studio to "${role}"`);
    await db.sql.begin((tx) => restrictApprovalsAppendOnly(tx));
    await runMigrations(db.sql);

    const url = new URL(databaseUrlFor(db.name));
    url.username = role;
    url.password = password;
    roleSql = postgres(url.toString(), { max: 1, onnotice: () => {} });
    const sql = roleSql;
    const denied = (err: unknown) => {
      const e = err as { code?: string; message?: string };
      return e.code === '42501' && /permission denied/i.test(e.message ?? '');
    };
    await sql`insert into studio.approvals (topic_id, stage, revision, approved_by_label, source) values (2, 'voiceover', ${REV}, 'App', 'user')`;
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 2);
    await assert.rejects(() => sql`update studio.approvals set approved_by_label = 'x'`, denied);
    await assert.rejects(() => sql`delete from studio.approvals`, denied);
    await assert.rejects(() => sql`truncate studio.approvals`, denied);
  } finally {
    await roleSql?.end({ timeout: 5 }).catch(() => undefined);
    await db.drop();
    const admin = postgres(testAdminUrl(), { max: 1, onnotice: () => {} });
    try {
      if (!ROLE_RE.test(role)) throw new Error('Refusing to drop an unexpected role name.');
      await admin.unsafe(`drop role if exists "${role}"`);
      const left = await admin`select 1 from pg_roles where rolname = ${role}`;
      assert.equal(left.length, 0);
    } finally {
      await admin.end({ timeout: 5 });
    }
  }
});
