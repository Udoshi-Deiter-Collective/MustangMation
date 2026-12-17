import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import postgres from 'postgres';
import { runMigrations } from './migrate';
import { createTestDatabase, databaseUrlFor, testAdminUrl } from './testDb';

const ROLE_RE = /^mm_rehearse_(\d{10})_([a-f0-9]{8})_(owner|app)$/;

test('D-20: a role with table DML keeps only INSERT and SELECT on studio.audit_events after runMigrations', async () => {
  const db = await createTestDatabase();
  const role = `mm_rehearse_${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString('hex')}_app`;
  assert.match(role, ROLE_RE);
  const password = randomBytes(16).toString('hex');
  let roleSql: postgres.Sql | undefined;
  try {
    await db.sql.unsafe(`create role "${role}" login password '${password}'`);
    await db.sql.unsafe(`grant usage on schema studio to "${role}"`);
    await db.sql.unsafe(`grant select, insert, update, delete, truncate on all tables in schema studio to "${role}"`);
    await db.sql.unsafe(`grant usage on all sequences in schema studio to "${role}"`);
    await runMigrations(db.sql);

    const url = new URL(databaseUrlFor(db.name));
    url.username = role;
    url.password = password;
    roleSql = postgres(url.toString(), { max: 1, onnotice: () => {} });
    const sql = roleSql;
    // The trigger raises 42501 too, so the SQLSTATE alone cannot tell a revoked privilege from the trigger. Assert the
    // privileges themselves, and that the refusal is PostgreSQL's permission check rather than the trigger (WR-A06).
    const [privileges] = await db.sql<{ u: boolean; d: boolean; t: boolean; i: boolean; s: boolean }[]>`
      select has_table_privilege(${role}, 'studio.audit_events', 'UPDATE') as u,
             has_table_privilege(${role}, 'studio.audit_events', 'DELETE') as d,
             has_table_privilege(${role}, 'studio.audit_events', 'TRUNCATE') as t,
             has_table_privilege(${role}, 'studio.audit_events', 'INSERT') as i,
             has_table_privilege(${role}, 'studio.audit_events', 'SELECT') as s`;
    assert.deepEqual({ ...privileges }, { u: false, d: false, t: false, i: true, s: true });
    const denied = (err: unknown) => {
      const e = err as { code?: string; message?: string };
      return e.code === '42501' && /permission denied/i.test(e.message ?? '') && !/append-only/.test(e.message ?? '');
    };

    await sql`insert into studio.audit_events (actor_label, action, outcome) values ('t', 'auth.sign_in', 'success')`;
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events`;
    assert.equal(n, 1);
    await assert.rejects(() => sql`update studio.audit_events set actor_label = 'x'`, denied);
    await assert.rejects(() => sql`delete from studio.audit_events`, denied);
    await assert.rejects(() => sql`truncate studio.audit_events`, denied);

    const [user] = await sql<{ id: string }[]>`insert into studio.users (email, display_name, role, status) values ('a@b.c', 'A', 'editor', 'invited') returning id`;
    await sql`update studio.users set display_name = 'B' where id = ${user.id}`;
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
