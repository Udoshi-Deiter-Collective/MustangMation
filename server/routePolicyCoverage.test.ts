import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import express, { type Express } from 'express';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { policyFor, ROUTE_POLICY } from './auth/routePolicy';
import { bootstrapStorage } from './db/firstStart';
import { setSqlForTests, type Sql } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { setLogDestination } from './logger';
import { installApi } from './registerRoutes';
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
  await bootstrapStorage(sql, { dataDir });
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
  const app = express();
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
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
