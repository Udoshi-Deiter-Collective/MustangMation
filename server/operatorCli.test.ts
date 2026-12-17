import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { AccountError } from './auth/errors';
import { createMcpToken } from './auth/mcpTokens';
import { createSession } from './auth/sessions';
import { disableUser, hasUsableAdmin } from './auth/users';
import { createTestUser } from './testSupport/authHarness';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import {
  operatorCreateUser,
  operatorDisableUser,
  operatorListUsers,
  operatorResetUser,
  resolveLinkOrigin,
} from './operatorCli';

const run = promisify(execFile);
const ORIGIN = 'https://studio.example.net';

async function withDb(fn: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}

async function cli(db: TestDatabase | null, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_MIGRATION_URL: '', DATABASE_URL: db?.url ?? '' };
  try {
    const { stdout, stderr } = await run(process.execPath, ['--import', 'tsx', 'scripts/user-admin.ts', ...args], { env });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

test('operatorCreateUser issues an invite link and audits as the operator CLI', () =>
  withDb(async (db) => {
    const { user, link } = await operatorCreateUser(db.sql, { email: 'Owner@Example.test', name: 'Owner', role: 'admin', origin: ORIGIN });
    assert.equal(user.email, 'owner@example.test');
    assert.equal(user.status, 'invited');
    assert.equal(user.role, 'admin');
    assert.match(link.url, /^https:\/\/studio\.example\.net\/invite\/[A-Za-z0-9_-]{43}$/);
    const audit = await db.sql<{ actor_role: string; actor_label: string; method: string; action: string }[]>`
      select actor_role, actor_label, method, action from studio.audit_events`;
    assert.deepEqual(audit.map((r) => ({ ...r })), [{ actor_role: "operator", actor_label: "Operator CLI", method: "cli", action: "user.invited" }]);
    await assert.rejects(
      operatorCreateUser(db.sql, { email: 'owner@example.test', name: 'Owner', role: 'admin', origin: ORIGIN }),
      (err: unknown) => err instanceof AccountError && err.code === 'DUPLICATE_EMAIL',
    );
  }));

test('operatorResetUser re-enables, revokes sessions and links, and issues a fresh link', () =>
  withDb(async (db) => {
    await createTestUser(db.sql, { role: 'admin' });
    const { user } = await createTestUser(db.sql, { email: 'ed@example.test' });
    await createSession(db.sql, { userId: user.id, method: 'password' });
    await createSession(db.sql, { userId: user.id, method: 'password' });
    const minted = await createMcpToken(db.sql, user.id, 'possibly attacker-minted');
    await db.sql`update studio.users set status = 'disabled', disabled_at = now() where id = ${user.id}`;
    const first = await operatorResetUser(db.sql, { email: 'ED@example.test', origin: ORIGIN });
    // IN-A09: recovery also ends personal MCP tokens by default.
    assert.equal(first.mcpTokensRevoked, 1);
    const [tok] = await db.sql<{ reason: string | null }[]>`select revoked_reason as reason from studio.mcp_tokens where id = ${minted.token.id}`;
    assert.equal(tok.reason, 'operator');
    assert.equal(first.purpose, 'reset');
    assert.equal(first.user.status, 'active');
    assert.match(first.link.url, /\/reset\//);
    const live = await db.sql`select 1 from studio.sessions where user_id = ${user.id} and revoked_at is null`;
    assert.equal(live.length, 0);
    const second = await operatorResetUser(db.sql, { email: 'ed@example.test', origin: ORIGIN });
    assert.notEqual(second.link.url, first.link.url);
    const pending = await db.sql`select 1 from studio.one_time_links where user_id = ${user.id} and used_at is null and revoked_at is null`;
    assert.equal(pending.length, 1);
    const [rec] = await db.sql<{ details: Record<string, unknown> }[]>`
      select details from studio.audit_events where action = 'operator.recovery' order by id limit 1`;
    assert.deepEqual(rec.details, { command: 'reset', promoted: false, mcpRevoked: 1 });
    const kept = await createMcpToken(db.sql, user.id, 'keep me');
    const third = await operatorResetUser(db.sql, { email: 'ed@example.test', origin: ORIGIN, keepMcpTokens: true });
    assert.equal(third.mcpTokensRevoked, 0);
    const [k] = await db.sql<{ revoked: boolean }[]>`select revoked_at is not null as revoked from studio.mcp_tokens where id = ${kept.token.id}`;
    assert.equal(k.revoked, false);
  }));

test('operatorResetUser on a never-activated user issues an invite; --promote-admin promotes', () =>
  withDb(async (db) => {
    const { user } = await operatorCreateUser(db.sql, { email: 'new@example.test', name: 'New', role: 'editor', origin: ORIGIN });
    const res = await operatorResetUser(db.sql, { email: 'new@example.test', origin: ORIGIN, promoteAdmin: true });
    assert.equal(res.purpose, 'invite');
    assert.equal(res.user.role, 'admin');
    assert.equal(res.user.id, user.id);
    const rows = await db.sql<{ details: Record<string, unknown> }[]>`
      select details from studio.audit_events where action = 'operator.recovery'`;
    assert.equal(rows[0].details.promoted, true);
    await assert.rejects(operatorResetUser(db.sql, { email: 'nobody@example.test', origin: ORIGIN }), /No account with that email\./);
  }));

test('operatorDisableUser protects the last admin and audits other disables', () =>
  withDb(async (db) => {
    const { user: admin } = await createTestUser(db.sql, { role: 'admin', email: 'a@example.test' });
    const { user: editor } = await createTestUser(db.sql, { email: 'e@example.test' });
    await assert.rejects(operatorDisableUser(db.sql, admin.email), (err: unknown) => err instanceof AccountError && err.code === 'LAST_ADMIN');
    const disabled = await operatorDisableUser(db.sql, editor.email);
    assert.equal(disabled.status, 'disabled');
    const rows = await db.sql<{ actor_role: string }[]>`select actor_role from studio.audit_events where action = 'user.disabled'`;
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ actor_role: "operator" }]);
  }));

test('a sole dev-seeded admin can be retired once a real admin has been invited (WR-A04)', () =>
  withDb(async (db) => {
    const { user: dev } = await createTestUser(db.sql, { role: 'admin', email: 'admin@localhost' });
    await db.sql`update studio.users set dev_seeded = true where id = ${dev.id}`;
    // No replacement yet: the operator is still refused, so the studio never ends up with no way in.
    await assert.rejects(operatorDisableUser(db.sql, dev.email), (err: unknown) => err instanceof AccountError && err.code === 'LAST_ADMIN');
    // The sequence the boot refusal prints: invite the real admin, then disable the development account.
    await operatorCreateUser(db.sql, { email: 'real@example.test', name: 'Real Admin', role: 'admin', origin: ORIGIN });
    const disabled = await operatorDisableUser(db.sql, dev.email);
    assert.equal(disabled.status, 'disabled');
    assert.equal(await hasUsableAdmin(db.sql), true, 'the invited admin keeps the studio bootable');
    // An expired invite does not count as a replacement.
    const { user: dev2 } = await createTestUser(db.sql, { role: 'admin', email: 'dev2@localhost' });
    await db.sql`update studio.one_time_links set expires_at = now() - interval '1 minute'`;
    await assert.rejects(operatorDisableUser(db.sql, dev2.email), (err: unknown) => err instanceof AccountError && err.code === 'LAST_ADMIN');
  }));

test('the admin UI rule is unchanged: an invited admin does not replace the last active admin', () =>
  withDb(async (db) => {
    const { user: admin } = await createTestUser(db.sql, { role: 'admin', email: 'only@example.test' });
    await operatorCreateUser(db.sql, { email: 'pending@example.test', name: 'Pending', role: 'admin', origin: ORIGIN });
    await assert.rejects(disableUser(db.sql, admin.id), (err: unknown) => err instanceof AccountError && err.code === 'LAST_ADMIN');
  }));

test('operatorListUsers exposes no hashes or identity subjects', () =>
  withDb(async (db) => {
    await createTestUser(db.sql, { role: 'admin' });
    const rows = await operatorListUsers(db.sql);
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['accessState', 'displayName', 'email', 'lastActiveAt', 'role']);
  }));

test('resolveLinkOrigin precedence and validation', () => {
  const saved = { o: process.env.STUDIO_ORIGIN, p: process.env.PORT };
  try {
    delete process.env.STUDIO_ORIGIN;
    delete process.env.PORT;
    assert.equal(resolveLinkOrigin(), 'http://localhost:3000');
    process.env.PORT = '4000';
    assert.equal(resolveLinkOrigin(), 'http://localhost:4000');
    process.env.STUDIO_ORIGIN = 'https://env.example.net';
    assert.equal(resolveLinkOrigin(), 'https://env.example.net');
    assert.equal(resolveLinkOrigin('https://flag.example.net'), 'https://flag.example.net');
    assert.throws(() => resolveLinkOrigin('ftp://x.example.net'));
    assert.throws(() => resolveLinkOrigin('https://x.example.net/path'));
    assert.throws(() => resolveLinkOrigin('not a url'));
    // IN-A07: production never silently prints a localhost link.
    delete process.env.STUDIO_ORIGIN;
    const savedEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      assert.throws(() => resolveLinkOrigin(), /--origin/);
      assert.equal(resolveLinkOrigin('https://flag.example.net'), 'https://flag.example.net');
    } finally {
      if (savedEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedEnv;
    }
  } finally {
    if (saved.o === undefined) delete process.env.STUDIO_ORIGIN; else process.env.STUDIO_ORIGIN = saved.o;
    if (saved.p === undefined) delete process.env.PORT; else process.env.PORT = saved.p;
  }
});

test('CLI create/reset/disable/list end to end against a scratch database', () =>
  withDb(async (db) => {
    const created = await cli(db, ['create', '--admin', 'owner@example.test', '--name', 'Owner', '--origin', ORIGIN]);
    assert.equal(created.code, 0, created.stderr);
    // IN-A07: the target database is named (never the password) before anything changes.
    const target = new URL(db.url);
    assert.ok(created.stderr.includes(`Target: ${target.hostname}:${target.port || '5432'}/${db.name} as ${target.username} (from DATABASE_URL)`), created.stderr);
    if (target.password) {
      assert.equal(created.stderr.includes(`:${target.password}@`), false);
      // The bare check only means something when the password is not also the user/database name (CI: postgres/postgres).
      const ids = [target.username, target.hostname, db.name, 'postgres'];
      if (!ids.some((id) => id.includes(target.password) || target.password.includes(id))) {
        assert.equal(created.stderr.includes(target.password), false);
      }
    }
    const lines = created.stdout.trim().split('\n');
    assert.match(lines[0], /^One-time setup link \(expires \d{4}-.*\):$/);
    assert.match(lines[1], /^https:\/\/studio\.example\.net\/invite\/[A-Za-z0-9_-]{43}$/);

    const dup = await cli(db, ['create', '--admin', 'owner@example.test', '--name', 'Owner']);
    assert.equal(dup.code, 2);
    assert.match(dup.stderr, /npm run user:reset -- owner@example\.test/);

    const reset = await cli(db, ['reset', 'owner@example.test', '--origin', ORIGIN]);
    assert.equal(reset.code, 0, reset.stderr);
    assert.match(reset.stdout, /One-time setup link/);
    assert.equal((await cli(db, ['reset', 'ghost@example.test'])).code, 2);

    await db.sql`update studio.users set status = 'active', activated_at = now() where email = 'owner@example.test'`;
    const last = await cli(db, ['disable', 'owner@example.test']);
    assert.equal(last.code, 1);
    assert.match(last.stderr, /last active admin/);

    const list = await cli(db, ['list']);
    assert.equal(list.code, 0);
    assert.match(list.stdout, /EMAIL/);
    assert.match(list.stdout, /owner@example\.test/);
    assert.doesNotMatch(list.stdout, /argon|scrypt|\$/i);

    const help = await cli(null, ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage:/);
  }));

test('CLI without a database URL exits 1 with guidance', async () => {
  const res = await cli(null, ['list']);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /Set DATABASE_MIGRATION_URL \(or DATABASE_URL\)/);
});
