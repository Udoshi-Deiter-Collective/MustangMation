/**
 * AUTH-03 / AUTH-04 at the process level: a session survives a real server restart and is ended by revocation.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createTestUser } from './testSupport/authHarness';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { startStudioProcess, type StudioProcess } from './testSupport/studioProcess';

let db: TestDatabase;
let dataDir: string;
let proc: StudioProcess | null = null;
const settingsKey = randomBytes(32).toString('hex');

before(async () => {
  db = await createTestDatabase();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-restart-'));
});

after(async () => {
  if (proc) await proc.stop();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  if (db) {
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
  }
});

async function login(base: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Studio-Request': '1' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '').split(';')[0];
  assert.ok(cookie.includes('='));
  return cookie;
}

test('AUTH-03: a session survives a server restart and stops working once revoked', async () => {
  const { user: admin, password: adminPassword } = await createTestUser(db.sql, { role: 'admin' });
  const start = () => startStudioProcess({ dbUrl: db.url, dataDir, env: { STUDIO_SETTINGS_KEY: settingsKey } });
  proc = await start();
  const cookieA = await login(proc.base, admin.email, adminPassword as string);
  assert.equal((await fetch(`${proc.base}/api/account`, { headers: { cookie: cookieA } })).status, 200);

  await proc.stop();
  proc = await start();
  assert.equal((await fetch(`${proc.base}/api/account`, { headers: { cookie: cookieA } })).status, 200, 'session lost across restart');

  const cookieB = await login(proc.base, admin.email, adminPassword as string);
  const list = await fetch(`${proc.base}/api/account/sessions`, { headers: { cookie: cookieB } });
  assert.equal(list.status, 200);
  const sessions = (await list.json()) as { id: string; current: boolean }[];
  const other = sessions.find((s) => !s.current);
  assert.ok(other, 'expected a second session to revoke');
  const revoke = await fetch(`${proc.base}/api/account/sessions/${other.id}`, {
    method: 'DELETE', headers: { cookie: cookieB, 'X-Studio-Request': '1' },
  });
  assert.equal(revoke.status, 204);

  const after = await fetch(`${proc.base}/api/account`, { headers: { cookie: cookieA } });
  assert.equal(after.status, 401);
  assert.equal(((await after.json()) as { code?: string }).code, 'SESSION_ENDED');
  assert.equal((await fetch(`${proc.base}/api/account`, { headers: { cookie: cookieB } })).status, 200);
});
