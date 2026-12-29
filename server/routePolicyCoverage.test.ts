import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import express, { type Express } from 'express';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { policyFor, ROUTE_POLICY } from './auth/routePolicy';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { setSqlForTests, type Sql } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { setLogDestination } from './logger';
import { createStudioApp, installApi } from './registerRoutes';
import { correlationMiddleware } from './requestContext';
import { createTestUser } from './testSupport/authHarness';

interface Layer { route?: { path: unknown; methods: Record<string, boolean> } }

let db: TestDatabase;
let sql: Sql;
let dataDir: string;
const OIDC_VARS = ['OIDC_DISCOVERY_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI'] as const;
const saved: Record<string, string | undefined> = Object.fromEntries(
  ['DATA_DIR', 'STUDIO_SETTINGS_KEY', ...OIDC_VARS].map((k) => [k, process.env[k]]),
);

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-policy-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = 'b'.repeat(64);
  for (const key of OIDC_VARS) delete process.env[key];
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  await bootstrapFixture(sql, { dataDir });
  await initAdminSettings(sql, { refreshMs: 0 });
  setLogDestination({ write: () => undefined }, 'error');
});

after(async () => {
  resetAdminSettingsCacheForTests();
  setSqlForTests(null);
  setLogDestination('stdout');
  await db.drop();
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function buildApp(): Express {
  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql });
  return app;
}

function registeredRoutes(app: Express): { method: string; path: string }[] {
  const stack = (app as unknown as { _router: { stack: Layer[] } })._router.stack;
  const found: { method: string; path: string }[] = [];
  for (const layer of stack) {
    if (!layer.route || typeof layer.route.path !== 'string') continue;
    for (const method of Object.keys(layer.route.methods)) found.push({ method: method.toUpperCase(), path: layer.route.path });
  }
  return found.filter((r) => r.path.startsWith('/api/'));
}

function checkCoverage(oidcOn: boolean): void {
  const routes = registeredRoutes(buildApp());
  assert.ok(routes.length > 40, `expected the full API, found ${routes.length} routes`);
  for (const { method, path: routePath } of routes) {
    assert.ok(policyFor(method, routePath), `${method} ${routePath} has no route policy entry`);
  }
  const keys = new Set(routes.map((r) => `${r.method} ${r.path}`));
  for (const entry of ROUTE_POLICY) {
    if (entry.optional && !oidcOn) continue;
    assert.ok(keys.has(`${entry.method} ${entry.path}`), `policy entry ${entry.method} ${entry.path} has no route`);
  }
}

test('every registered /api route has a policy entry and every policy entry has a route (OIDC off)', () => {
  for (const key of OIDC_VARS) delete process.env[key];
  checkCoverage(false);
});

test('coverage also holds with OIDC configured, including the optional routes', () => {
  process.env.OIDC_DISCOVERY_URL = 'https://idp.example.test/.well-known/openid-configuration';
  process.env.OIDC_CLIENT_ID = 'studio';
  process.env.OIDC_CLIENT_SECRET = 'fake-secret-for-coverage';
  process.env.OIDC_REDIRECT_URI = 'https://studio.example.test/api/auth/oidc/callback';
  try {
    checkCoverage(true);
  } finally {
    for (const key of OIDC_VARS) delete process.env[key];
  }
});

test('the real stack enforces the editor/admin matrix', async () => {
  const app = buildApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const login = async (role: 'editor' | 'admin'): Promise<string> => {
      const { user, password } = await createTestUser(sql, { role });
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ email: user.email, password }),
      });
      assert.equal(res.status, 200);
      return (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
    };
    const editor = await login('editor');
    const admin = await login('admin');
    const send = async (method: string, url: string, cookie?: string): Promise<{ status: number; code?: string }> => {
      const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', ...(cookie ? { Cookie: cookie } : {}) },
        body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
      });
      const text = await res.text();
      let code: string | undefined;
      try { code = (JSON.parse(text) as { code?: string }).code; } catch { /* not JSON */ }
      return { status: res.status, code };
    };

    assert.equal((await send('GET', '/api/workspace')).status, 401);
    assert.equal((await send('GET', '/api/workspace', editor)).status, 200);
    for (const [method, url] of [
      ['GET', '/api/workspace/export'], ['POST', '/api/workspace/import'], ['DELETE', '/api/media/artifacts/101'],
      ['PUT', '/api/admin/keys/gemini'], ['GET', '/api/admin/users'],
    ] as const) {
      const res = await send(method, url, editor);
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(res.code, 'FORBIDDEN', `${method} ${url}`);
    }
    assert.equal((await send('GET', '/api/settings/summary', editor)).status, 200);
    assert.notEqual((await send('POST', '/api/publish/youtube', editor)).status, 403);
    assert.equal((await send('GET', '/api/workspace/export', admin)).status, 200);

    // CR-A01/CR-B01: no spelling of a path (case, doubled or trailing slashes) may reach a handler it could not reach
    // in canonical form. Anonymous callers never get a 2xx; editors never get past an admin-only route.
    const adminOnly = [
      ['GET', '/API/workspace/export'], ['GET', '/Api/Workspace/Export'], ['GET', '/api/Workspace/export'],
      ['GET', '/api/workspace/EXPORT'], ['POST', '/API/workspace/import'], ['GET', '/API/admin/settings'],
      ['PUT', '/API/admin/settings'], ['GET', '/api/Admin/settings'], ['PUT', '/api/Admin/settings'],
      ['POST', '/api/ADMIN/keys/gemini/reveal'], ['POST', '/api/admin/KEYS/gemini/reveal'], ['POST', '/Api/admin/invites'],
      ['POST', '/api/Admin/invites'], ['GET', '/api//admin/settings'], ['GET', '/api//admin//users'],
      ['POST', '/api//admin/invites'], ['GET', '/api/admin/settings/'], ['GET', '/api/workspace/export/'],
      ['GET', '/api/workspace/export//'], ['GET', '//api/workspace/export'], ['DELETE', '/API/media/artifacts/101'],
      ['DELETE', '/api/Media/artifacts/101'], ['GET', '/api/Admin/unlisted'],
    ] as const;
    const editorRoutes = [
      ['POST', '/API/publish/all'], ['POST', '/Api/Publish/all'], ['POST', '/API/pipeline/script'], ['GET', '/API/workspace'],
      ['GET', '/api/Account/tokens'], ['GET', '/api//workspace'],
    ] as const;
    for (const [method, url] of [...adminOnly, ...editorRoutes]) {
      const anon = await send(method, url);
      assert.ok(anon.status === 401 || anon.status === 404, `anonymous ${method} ${url} gave ${anon.status}`);
    }
    for (const [method, url] of adminOnly) {
      const res = await send(method, url, editor);
      assert.ok(res.status === 403 || res.status === 404, `editor ${method} ${url} gave ${res.status}`);
      if (res.status === 403) assert.equal(res.code, 'FORBIDDEN', `editor ${method} ${url}`);
    }
    // Case variants of editor routes reach no handler for a signed-in editor either: routing is case-sensitive.
    assert.equal((await send('GET', '/API/workspace', editor)).status, 404);
    assert.equal((await send('GET', '/api/Workspace', editor)).status, 404);
    // The canonical admin path with a trailing slash still works for an admin.
    assert.equal((await send('GET', '/api/workspace/export/', admin)).status, 200);
    assert.equal((await send('GET', '/api/Workspace/export', admin)).status, 404);

    // IN-B02: /api/mcp checks its bearer token before any body is parsed.
    const garbled = await fetch(`${base}/api/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
    assert.equal(garbled.status, 401, 'an anonymous malformed body is refused by the bearer check, not the JSON parser');
    const cookieOnly = await fetch(`${base}/api/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(cookieOnly.status, 401, 'a session cookie is not an MCP credential');

    // WR-C01 on the real stack (authenticate mounted at /api): a stale X-Studio-User is refused, sign-in is not.
    const stale = await fetch(`${base}/api/workspace`, { headers: { Cookie: editor, 'X-Studio-User': '00000000-0000-4000-8000-000000000000' } });
    assert.equal(stale.status, 401);
    assert.equal(((await stale.json()) as { code: string }).code, 'SESSION_USER_CHANGED');
    const { user: again, password: againPassword } = await createTestUser(sql, { role: 'editor' });
    const relogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1', Cookie: editor, 'X-Studio-User': 'stale-tab-user' },
      body: JSON.stringify({ email: again.email, password: againPassword }),
    });
    assert.equal(relogin.status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('installApi refuses an app without case-sensitive routing', () => {
  assert.throws(() => installApi(express(), { dataDir, sql }), /case-sensitive routing/);
  const late = express();
  late.use(correlationMiddleware); // the router now exists with the default (case-insensitive) setting
  late.set('case sensitive routing', true);
  assert.throws(() => installApi(late, { dataDir, sql }), /case-sensitive routing/);
});
