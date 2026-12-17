/**
 * SEC-02-01: one hostile request must never take the studio process down. These tests start the real server.ts
 * (production mode, throwaway database) and send it bodies that used to crash it.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { CREDENTIALS } from '../src/types/admin';
import { hashPassword } from './auth/passwords';
import { createUser } from './auth/users';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MCP_TOKEN = randomBytes(24).toString('hex');
const EMAIL = `resilience-${randomBytes(3).toString('hex')}@example.test`;
const PASSWORD = randomBytes(18).toString('base64url');

let db: TestDatabase;
let workDir: string;
let child: ChildProcessWithoutNullStreams;
let output = '';
let base = '';
let cookie = '';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHealth(deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}): ${output.slice(-2000)}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.status === 200) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not become healthy: ${output.slice(-2000)}`);
}

before(async () => {
  db = await createTestDatabase();
  // Production boot refuses without a usable active admin, so one is seeded before the server starts.
  await createUser(db.sql, {
    email: EMAIL, displayName: 'Resilience Admin', role: 'admin', status: 'active', passwordHash: await hashPassword(PASSWORD),
  });
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-resilience-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const credential of Object.values(CREDENTIALS)) env[credential.env] = '';
  // Production refuses to boot with the retired single-admin variables set, so an ambient value must not leak in.
  for (const key of Object.keys(env)) if (key.startsWith('STUDIO_ADMIN_')) delete env[key];
  Object.assign(env, {
    NODE_ENV: 'production',
    PORT: String(port),
    STUDIO_BIND_HOST: '127.0.0.1',
    DATA_DIR: path.join(workDir, 'data'),
    DATABASE_URL: db.url,
    DATABASE_MIGRATION_URL: '',
    WORKSPACE_BACKUP_INTERVAL_SECONDS: '0',
    STUDIO_ORIGIN: '',
    STUDIO_SECURE_COOKIES: 'false',
    STUDIO_DEV_PROXY_AUTH: '',
    STUDIO_TRUST_PROXY: '',
    STUDIO_SETTINGS_KEY: randomBytes(32).toString('hex'),
    MCP_API_TOKEN: MCP_TOKEN,
    LOG_LEVEL: 'warn',
  });
  // cwd is a scratch directory so a developer .env is never loaded.
  child = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'server.ts')], { cwd: workDir, env, stdio: 'pipe' });
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  await waitForHealth(90_000);
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
  assert.ok(cookie.includes('='), 'expected a session cookie');
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  if (db) {
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
  }
});

const nested = (depth: number): string => '['.repeat(depth) + ']'.repeat(depth);

async function assertAlive(): Promise<void> {
  assert.equal(child.exitCode, null, `the studio process exited: ${output.slice(-2000)}`);
  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
}

for (const route of ['/api/workspace/batch', '/api/workspace/import', '/api/pipeline/script', '/api/media/transcode']) {
  test(`SEC-02-01: a deeply nested body with an Idempotency-Key to ${route} is a 400, not a crash`, async () => {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', cookie, 'X-Studio-Request': '1',
        'Idempotency-Key': `deep-${randomBytes(6).toString('hex')}`,
      },
      body: nested(5_000),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: string; code?: string; correlationId?: string };
    assert.equal(body.code, 'JSON_TOO_DEEP');
    assert.ok(body.correlationId);
    await assertAlive();
  });
}

test('SEC-02-01: the MCP endpoint refuses a deeply nested body and still answers valid calls', async () => {
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${MCP_TOKEN}` };
  const deep = await fetch(`${base}/api/mcp`, { method: 'POST', headers, body: nested(5_000) });
  assert.equal(deep.status, 400);
  assert.equal(((await deep.json()) as { jsonrpc?: string }).jsonrpc, '2.0');
  await assertAlive();
  const deepArgs = JSON.stringify({
    jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_workspace', arguments: { idempotencyKey: 'mcp-deep-0001', x: [] } },
  }).replace('"x":[]', `"x":${nested(5_000)}`);
  const deepTool = await fetch(`${base}/api/mcp`, { method: 'POST', headers, body: deepArgs });
  assert.equal(deepTool.status, 400);
  await assertAlive();
  const ping = await fetch(`${base}/api/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  assert.equal(ping.status, 200);
  assert.equal(((await ping.json()) as { id?: number }).id, 1);
});
