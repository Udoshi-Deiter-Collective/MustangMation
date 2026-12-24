import assert from 'node:assert/strict';
import test from 'node:test';
import { StartupRefusal } from '../db/errors';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createTestUser } from '../testSupport/authHarness';
import { devLoginInfo, seedDevAdmin } from './devSeed';
import { issueLink } from './oneTimeLinks';
import { hashPassword } from './passwords';
import { assertDevLoginNotExposed, assertNoProviderEndpointOverride, assertProductionAccountStartup, startupWarnings } from './startupGuards';
import { createUser } from './users';

const KEYS = ['NODE_ENV', 'STUDIO_ADMIN_USERNAME', 'STUDIO_ADMIN_PASSWORD', 'STUDIO_DEV_PROXY_AUTH'] as const;

async function withEnv(env: Partial<Record<(typeof KEYS)[number], string>>, fn: () => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    await fn();
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function withDb(fn: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}

const refusal = (re: RegExp) => (err: unknown) => err instanceof StartupRefusal && re.test(err.message);
const prod = { NODE_ENV: 'production' } as const;

test('production refuses legacy admin env vars', () =>
  withDb((db) =>
    withEnv({ ...prod, STUDIO_ADMIN_PASSWORD: 'x' }, async () => {
      await assert.rejects(
        assertProductionAccountStartup(db.sql, { oidcState: 'off' }),
        refusal(/no longer grant access in production\. Remove them from the environment\./),
      );
    })));

test('production refuses an empty users table and names the create command', () =>
  withDb((db) =>
    withEnv(prod, async () => {
      await assert.rejects(
        assertProductionAccountStartup(db.sql, { oidcState: 'off' }),
        refusal(/npm run user:create -- --admin <email> --name "<name>"/),
      );
    })));

test('production accepts an invited admin with a live link and refuses an expired one', () =>
  withDb((db) =>
    withEnv(prod, async () => {
      const user = await createUser(db.sql, { email: 'o@example.test', displayName: 'O', role: 'admin', status: 'invited' });
      await db.sql.begin((tx) => issueLink(tx, { userId: user.id, purpose: 'invite', createdBy: null }));
      await assertProductionAccountStartup(db.sql, { oidcState: 'off' });
      await db.sql`update studio.one_time_links set expires_at = now() - interval '1 minute'`;
      await assert.rejects(
        assertProductionAccountStartup(db.sql, { oidcState: 'off' }),
        refusal(/npm run user:reset -- o@example\.test/),
      );
    })));

test('production refuses an active dev-seeded account', () =>
  withDb((db) =>
    withEnv(prod, async () => {
      await createTestUser(db.sql, { role: 'admin' });
      await createUser(db.sql, {
        email: 'admin@localhost', displayName: 'Local dev admin', role: 'admin', status: 'active',
        passwordHash: await hashPassword('admin'), devSeeded: true,
      });
      await assert.rejects(
        assertProductionAccountStartup(db.sql, { oidcState: 'off' }),
        refusal(/A local development account \(admin@localhost\) is active\. Before running in production, create the real admin first with npm run user:create -- --admin <email> --name "<name>", then disable the development account with npm run user:disable -- admin@localhost\./),
      );
    })));

test('production refuses partial OIDC; healthy state passes; non-production is a no-op', () =>
  withDb((db) =>
    withEnv(prod, async () => {
      await createTestUser(db.sql, { role: 'admin' });
      await assert.rejects(
        assertProductionAccountStartup(db.sql, { oidcState: 'partial' }),
        refusal(/OIDC_DISCOVERY_URL.*OIDC_CLIENT_ID.*OIDC_CLIENT_SECRET.*OIDC_REDIRECT_URI.*STUDIO_ORIGIN/),
      );
      await assertProductionAccountStartup(db.sql, { oidcState: 'on' });
      await withEnv({ NODE_ENV: 'development', STUDIO_ADMIN_PASSWORD: 'x' }, () =>
        assertProductionAccountStartup(db.sql, { oidcState: 'partial' }));
    })));

test('startupWarnings', () =>
  withEnv({}, async () => {
    assert.deepEqual(startupWarnings({ legacyMcpTokenConfigured: false }), []);
    assert.deepEqual(startupWarnings({ legacyMcpTokenConfigured: true }), [
      'The shared MCP token (MCP_API_TOKEN) is deprecated. Issue personal MCP tokens, then remove it.',
    ]);
    await withEnv({ ...prod, STUDIO_DEV_PROXY_AUTH: 'true' }, async () => {
      assert.match(startupWarnings({ legacyMcpTokenConfigured: false })[0], /^STUDIO_DEV_PROXY_AUTH is set\./);
    });
  }));

test('seedDevAdmin seeds admin@localhost / admin when no admin exists', () =>
  withDb((db) =>
    withEnv({ NODE_ENV: 'development' }, async () => {
      await seedDevAdmin(db.sql);
      const rows = await db.sql<{ email: string; display_name: string; role: string; dev_seeded: boolean }[]>`
        select email, display_name, role, dev_seeded from studio.users`;
      assert.deepEqual(rows.map((r) => ({ ...r })), [
        { email: 'admin@localhost', display_name: 'Local dev admin', role: 'admin', dev_seeded: true },
      ]);
      assert.deepEqual(devLoginInfo(), { usesDefaultLogin: true, email: 'admin@localhost' });
    })));

test('seedDevAdmin honours a valid env override and falls back from a non-email username', async () => {
  await withDb((db) =>
    withEnv({ NODE_ENV: 'development', STUDIO_ADMIN_USERNAME: 'me@example.test', STUDIO_ADMIN_PASSWORD: 'longer-dev-password' }, async () => {
      await seedDevAdmin(db.sql);
      const rows = await db.sql<{ email: string }[]>`select email from studio.users`;
      assert.equal(rows[0].email, 'me@example.test');
      assert.deepEqual(devLoginInfo(), { usesDefaultLogin: false, email: 'me@example.test' });
    }));
  await withDb((db) =>
    withEnv({ NODE_ENV: 'development', STUDIO_ADMIN_USERNAME: 'admin', STUDIO_ADMIN_PASSWORD: 'longer-dev-password' }, async () => {
      await seedDevAdmin(db.sql);
      const rows = await db.sql<{ email: string }[]>`select email from studio.users`;
      assert.equal(rows[0].email, 'admin@localhost');
    }));
});

test('seedDevAdmin does not seed over an existing admin and never runs in production', () =>
  withDb((db) =>
    withEnv({ NODE_ENV: 'development' }, async () => {
      await createTestUser(db.sql, { role: 'admin' });
      await seedDevAdmin(db.sql);
      const rows = await db.sql`select 1 from studio.users`;
      assert.equal(rows.length, 1);
      assert.deepEqual(devLoginInfo(), { usesDefaultLogin: false, email: null });
      await withEnv(prod, async () => {
        await assert.rejects(seedDevAdmin(db.sql), /must never run in production/);
        assert.deepEqual(devLoginInfo(), { usesDefaultLogin: false, email: null });
      });
    })));

test('outside production, the default dev login refuses a non-loopback bind (WR-B06)', () => {
  const saved = process.env.NODE_ENV;
  try {
    delete process.env.NODE_ENV;
    for (const host of ['127.0.0.1', '127.0.0.2', '::1', 'localhost', '[::1]']) {
      assert.doesNotThrow(() => assertDevLoginNotExposed({ bindHost: host, usesDefaultLogin: true }), host);
    }
    for (const host of ['0.0.0.0', '::', '192.168.1.20', 'studio.lan']) {
      assert.throws(
        () => assertDevLoginNotExposed({ bindHost: host, usesDefaultLogin: true }),
        (e: Error) => e instanceof StartupRefusal && /STUDIO_BIND_HOST/.test(e.message) && /127\.0\.0\.1/.test(e.message),
        host,
      );
    }
    assert.doesNotThrow(() => assertDevLoginNotExposed({ bindHost: '0.0.0.0', usesDefaultLogin: false }), 'password changed');
    process.env.NODE_ENV = 'production';
    assert.doesNotThrow(() => assertDevLoginNotExposed({ bindHost: '0.0.0.0', usesDefaultLogin: true }), 'production never seeds');
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;
  }
});

test('production refuses the Gemini SDK base-URL overrides', () => {
  for (const name of ['GOOGLE_GEMINI_BASE_URL', 'GOOGLE_VERTEX_BASE_URL']) {
    assert.throws(
      () => assertNoProviderEndpointOverride({ NODE_ENV: 'production', [name]: 'http://127.0.0.1:9' }),
      (err: unknown) => err instanceof StartupRefusal && err.message.includes(`${name} is set`),
    );
    assert.doesNotThrow(() => assertNoProviderEndpointOverride({ NODE_ENV: 'development', [name]: 'http://127.0.0.1:9' }));
    assert.doesNotThrow(() => assertNoProviderEndpointOverride({ NODE_ENV: 'production', [name]: '' }));
  }
  assert.doesNotThrow(() => assertNoProviderEndpointOverride({ NODE_ENV: 'production' }));
});
