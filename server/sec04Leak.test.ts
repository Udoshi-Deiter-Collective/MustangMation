/**
 * SEC-04: a stored credential value leaves the studio only through the explicit, audited reveal. The canary is saved as
 * the gemini and mcp credentials, then every output channel is searched for it.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import express from 'express';
import { decryptCredential } from './adminSettings';
import { initAdminSettings, resetAdminSettingsCacheForTests } from './adminSettingsStore';
import { resetLoginLimits } from './adminAuth';
import { ROUTE_POLICY } from './auth/routePolicy';
import { createBackup } from './backup/backupArchive';
import { resolvePgTool } from './backup/pgTools';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { setSqlForTests, type Sql } from './db/pool';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { setLogDestination } from './logger';
import { createStudioApp, installApi } from './registerRoutes';
import { correlationMiddleware } from './requestContext';
import { createTestUser } from './testSupport/authHarness';

const CANARY = `sec04-canary-${randomBytes(12).toString('hex')}`;
const SETTINGS_KEY = randomBytes(32).toString('hex');
const ENV_KEYS = ['DATA_DIR', 'STUDIO_SETTINGS_KEY', 'GEMINI_API_KEY', 'MCP_API_TOKEN', 'OIDC_DISCOVERY_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI'] as const;
const saved: Record<string, string | undefined> = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

let db: TestDatabase;
let sql: Sql;
let dataDir: string;
let server: ReturnType<ReturnType<typeof express>['listen']>;
let base = '';
let admin: { cookie: string; email: string; password: string; id: string };
let editor: { cookie: string; id: string };
const logLines: string[] = [];

function leaks(label: string, text: string): string | null {
  return text.includes(CANARY) || text.includes(SETTINGS_KEY) ? label : null;
}

function assertNoCanary(label: string, text: string): void {
  assert.equal(leaks(label, text), null, `credential value leaked through: ${label}`);
}

async function signIn(email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
}

async function call(method: string, url: string, opts: { cookie?: string; body?: unknown; bearer?: string } = {}): Promise<{ status: number; text: string; headers: string }> {
  const headers: Record<string, string> = { 'X-Studio-Request': '1' };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${url}`, {
    method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, text: await res.text(), headers: JSON.stringify([...res.headers.entries()]) };
}

async function callWithHeaders(
  method: string, url: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> },
): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'X-Studio-Request': '1', 'content-type': 'application/json', ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
    body: JSON.stringify(opts.body), signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, text: await res.text() };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-sec04-'));
  process.env.DATA_DIR = dataDir;
  process.env.STUDIO_SETTINGS_KEY = SETTINGS_KEY;
  for (const k of ['GEMINI_API_KEY', 'MCP_API_TOKEN', 'OIDC_DISCOVERY_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI']) delete process.env[k];
  db = await createTestDatabase();
  sql = db.sql;
  setSqlForTests(sql);
  await bootstrapFixture(sql, { dataDir });
  await initAdminSettings(sql, { refreshMs: 0 });
  setLogDestination({ write: (m) => { logLines.push(String(m)); } }, 'debug');
  resetLoginLimits();

  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const a = await createTestUser(sql, { role: 'admin' });
  const e = await createTestUser(sql, { role: 'editor' });
  admin = { cookie: await signIn(a.user.email, a.password as string), email: a.user.email, password: a.password as string, id: a.user.id };
  editor = { cookie: await signIn(e.user.email, e.password as string), id: e.user.id };
  for (const credential of ['gemini', 'mcp']) {
    const res = await call('PUT', `/api/admin/keys/${credential}`, { cookie: admin.cookie, body: { value: CANARY } });
    assert.equal(res.status, 200);
    assertNoCanary(`PUT /api/admin/keys/${credential} response`, res.text);
  }
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  resetAdminSettingsCacheForTests();
  setSqlForTests(null);
  setLogDestination('stdout');
  if (db) await db.drop();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const SAMPLES: Record<string, string> = {
  topicCode: '013', filename: 'master.mp4', sceneNumber: '1', provider: 'openai', credential: 'gemini', platform: 'youtube', kind: 'topic', id: 'x',
};

function fill(routePath: string, userId: string): string {
  return routePath.replace(/:(\w+)/g, (_m, name: string) => (name === 'userId' ? userId : SAMPLES[name] ?? 'sample'));
}

test('no GET route returns the credential value to an admin or an editor', async () => {
  const gets = ROUTE_POLICY.filter((r) => r.method === 'GET' && !r.optional);
  assert.ok(gets.length > 15);
  for (const route of gets) {
    for (const [who, cookie] of [['admin', admin.cookie], ['editor', editor.cookie]] as const) {
      const res = await call('GET', fill(route.path, editor.id), { cookie });
      assertNoCanary(`GET ${route.path} as ${who} (${res.status}) body`, res.text);
      assertNoCanary(`GET ${route.path} as ${who} headers`, res.headers);
    }
  }
});

// IN-B04 / CR-A01: the same sweep with other spellings of each path (case, doubled and trailing slashes), for an
// anonymous caller and an editor. None may reach a handler that returns the value, and anonymous callers get no 2xx.
function variantsOf(url: string): string[] {
  const upperPrefix = url.replace(/^\/api\//, '/API/');
  const mixed = url.replace(/\/([a-z])/g, (_m, c: string) => `/${c.toUpperCase()}`);
  return [upperPrefix, mixed, url.toUpperCase(), url.replace(/^\/api\//, '/api//'), `${url}/`];
}

test('no spelling variant of a GET route leaks the credential or admits an anonymous caller', async () => {
  const gets = ROUTE_POLICY.filter((r) => r.method === 'GET' && !r.optional && r.access !== 'public');
  for (const route of gets) {
    for (const url of variantsOf(fill(route.path, editor.id))) {
      const anon = await call('GET', url);
      assert.ok(anon.status === 401 || anon.status === 404, `anonymous GET ${url} gave ${anon.status}`);
      assertNoCanary(`anonymous GET ${url} body`, anon.text);
      const asEditor = await call('GET', url, { cookie: editor.cookie });
      assertNoCanary(`editor GET ${url} (${asEditor.status}) body`, asEditor.text);
      assertNoCanary(`editor GET ${url} headers`, asEditor.headers);
      if (route.access === 'admin') assert.ok(asEditor.status === 403 || asEditor.status === 404, `editor GET ${url} gave ${asEditor.status}`);
    }
  }
  // The explicit reveal under other spellings is refused for an editor even with the editor's own password.
  for (const url of ['/api/ADMIN/keys/gemini/reveal', '/api/Admin/keys/gemini/reveal', '/API/admin/keys/gemini/reveal', '/api//admin/keys/gemini/reveal']) {
    const res = await call('POST', url, { cookie: editor.cookie, body: { password: 'irrelevant-password' } });
    assert.ok(res.status === 403 || res.status === 404, `editor POST ${url} gave ${res.status}`);
    assertNoCanary(`editor POST ${url}`, res.text);
  }
});

test('error paths do not echo the credential', async () => {
  const bad = await call('PUT', '/api/admin/keys/gemini', { cookie: admin.cookie, body: { value: `${CANARY} with spaces` } });
  assert.equal(bad.status, 400);
  assertNoCanary('invalid key save', bad.text);

  const wrong = await call('POST', '/api/admin/keys/gemini/reveal', { cookie: admin.cookie, body: { password: `${CANARY}-wrong` } });
  assert.equal(wrong.status, 401);
  assertNoCanary('reveal with wrong password', wrong.text);

  const login = await call('POST', '/api/auth/login', { body: { email: admin.email, password: CANARY } });
  assert.equal(login.status, 401);
  assertNoCanary('login with the canary as password', login.text);

  const rpc = await call('POST', '/api/mcp', {
    bearer: CANARY, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_topics', arguments: { status: CANARY } } },
  });
  assertNoCanary('MCP tools/call with the canary as an argument', rpc.text);
  const unknown = await call('POST', '/api/mcp', {
    bearer: CANARY, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'no_such_tool', arguments: { value: CANARY } } },
  });
  assertNoCanary('MCP unknown tool', unknown.text);
});

test('MCP responses never carry the credential', async () => {
  const rpc = async (id: number, method: string, params?: unknown) => call('POST', '/api/mcp', { bearer: CANARY, body: { jsonrpc: '2.0', id, method, params } });
  const init = await rpc(1, 'initialize', {});
  assert.equal(init.status, 200, 'the saved shared MCP credential should authenticate the bearer');
  assertNoCanary('initialize', init.text);
  assertNoCanary('tools/list', (await rpc(2, 'tools/list')).text);
  const list = await rpc(3, 'resources/list');
  assertNoCanary('resources/list', list.text);
  const resources = (JSON.parse(list.text) as { result: { resources: { uri: string }[] } }).result.resources;
  assert.ok(resources.length >= 4);
  for (const r of resources) assertNoCanary(`resources/read ${r.uri}`, (await rpc(4, 'resources/read', { uri: r.uri })).text);
});

test('workspace export does not carry the credential', async () => {
  const res = await call('GET', '/api/workspace/export', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  assertNoCanary('workspace export', res.text);
});

test('the explicit reveal returns the value and its audit row does not', async () => {
  const res = await call('POST', '/api/admin/keys/gemini/reveal', { cookie: admin.cookie, body: { password: admin.password } });
  assert.equal(res.status, 200);
  assert.equal((JSON.parse(res.text) as { value: string }).value, CANARY);
  const rows = await sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'credential.revealed' and outcome = 'success'`;
  assert.equal(rows[0].n, 1);
});

test('logs, audit, idempotency, sessions and settings tables never hold the credential in plaintext', async () => {
  // A valid, idempotent batch whose request body carries the canary: it must record an idempotency row (so the check
  // below exercises something), and that row must hold only the request hash and the response, never the body (IN-B04).
  const batch = await callWithHeaders('POST', '/api/workspace/batch', {
    cookie: editor.cookie,
    headers: { 'Idempotency-Key': 'sec04-batch-key-0001' },
    body: { writes: [{ op: 'update', kind: 'topic', id: 999_999, baseVersion: 0, changes: [], expect: [{ field: 'title', base: CANARY }] }] },
  });
  assert.equal(batch.status, 200, batch.text);
  const [idem] = await sql<{ n: number }[]>`select count(*)::int as n from studio.idempotency_keys where scope like '%workspace.batch%' and state = 'completed'`;
  assert.ok(idem.n >= 1, 'the batch should have stored an idempotency row');
  for (const line of logLines) assertNoCanary(`captured log line: ${line.slice(0, 600)}`, line);
  assert.ok(logLines.length > 0, 'expected captured log lines');
  for (const table of ['audit_events', 'idempotency_keys', 'sessions', 'admin_settings', 'users', 'one_time_links']) {
    const rows = await sql<{ doc: string }[]>`select to_jsonb(t)::text as doc from ${sql(`studio.${table}`)} t`;
    for (const row of rows) assertNoCanary(`studio.${table}`, row.doc);
  }
  const creds = await sql<{ credential_id: string; ciphertext: string }[]>`select credential_id, ciphertext from studio.admin_credentials`;
  assert.ok(creds.length >= 2);
  for (const c of creds) {
    assertNoCanary(`ciphertext of ${c.credential_id}`, c.ciphertext);
    assert.equal(decryptCredential(c.credential_id, c.ciphertext, Buffer.from(SETTINGS_KEY, 'hex')), CANARY);
  }
});

function pgDumpAvailable(): boolean {
  try {
    execFileSync(resolvePgTool('pg_dump'), ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    assert.notEqual(process.env.CI, 'true', 'pg_dump must be installed in CI');
    return false;
  }
}

test('backup archives contain neither the credential nor the settings key', { skip: pgDumpAvailable() ? false : 'pg_dump is not available on this machine' }, async () => {
  fs.writeFileSync(path.join(dataDir, 'note.txt'), 'plain data file');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-sec04-bk-'));
  const outDir = path.join(parent, 'archive');
  try {
    await createBackup({ databaseUrl: db.url, dataDir, outDir, settingsKey: Buffer.from(SETTINGS_KEY, 'hex') });
    const needles = [Buffer.from(CANARY), Buffer.from(SETTINGS_KEY)];
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    const files = walk(outDir);
    assert.ok(files.some((f) => f.endsWith('database.dump')) && files.some((f) => f.endsWith('manifest.json')));
    for (const file of files) {
      const buf = fs.readFileSync(file);
      for (const needle of needles) assert.equal(buf.includes(needle), false, `credential material found in backup file ${path.relative(outDir, file)}`);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
