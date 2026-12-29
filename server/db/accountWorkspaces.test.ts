import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { WorkspaceSnapshot } from '../../src/types/storage';
import { stripView } from '../../src/utils/workspaceDiff';
import { runScheduledBackup } from '../backupScheduler';
import { createMcpToken } from '../auth/mcpTokens';
import { createSession } from '../auth/sessions';
import { createStudioApp, installApi } from '../registerRoutes';
import { correlationMiddleware } from '../requestContext';
import { createSeedWorkspace, resolveArtifactFilePath } from '../storage';
import { createTestUser, principalFor } from '../testSupport/authHarness';
import { withAccountWorkspace } from './accountWorkspaces';
import { MIGRATIONS_DIR, runMigrations } from './migrate';
import { LEGACY_WORKSPACE_ID } from './workspaceScope';
import { setSqlForTests } from './pool';
import { json } from './runRows';
import { replaceWorkspaceData } from './replaceWorkspace';
import { createTestDatabase } from './testDb';
import { readSnapshot } from './workspaceRepository';

test('new accounts receive independent starter libraries through HTTP and MCP; the original library stays intact', async () => {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-account-workspace-'));
  const previousDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  setSqlForTests(db.sql);
  const app = createStudioApp();
  app.use(correlationMiddleware);
  installApi(app, { dataDir, sql: db.sql });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
    const adminBefore = await readSnapshot(db.sql);
    const admin = (await createTestUser(db.sql, { role: 'admin', password: null })).user;
    const first = (await createTestUser(db.sql, { password: null })).user;
    const second = (await createTestUser(db.sql, { password: null })).user;
    const session = async (userId: string) => `mm_session=${(await createSession(db.sql, { userId, method: 'password' })).token}`;
    const [adminCookie, firstCookie, secondCookie] = await Promise.all([admin.id, first.id, second.id].map(session));
    const request = (cookie: string, url: string, body?: unknown) => fetch(base + url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, 'content-type': 'application/json', 'X-Studio-Request': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const snapshot = async (cookie: string): Promise<WorkspaceSnapshot> => {
      const response = await request(cookie, '/api/workspace');
      assert.equal(response.status, 200);
      return response.json();
    };
    const [a, retry, b] = await Promise.all([snapshot(firstCookie), snapshot(firstCookie), snapshot(secondCookie)]);
    assert.deepEqual(a, retry);
    for (const value of [a, b]) {
      assert.equal(value.workspace.pillars.length, 1);
      assert.equal(value.workspace.topics.length, 1);
      assert.deepEqual(Object.keys(value.workspace.runs), []);
      assert.ok(!value.workspace.topics[0].isSampleRun);
      assert.equal(value.workspace.topics[0].learningPearl, '');
    }
    const title = a.workspace.topics[0].title;
    const edit = await request(firstCookie, '/api/workspace/batch', { writes: [{
      op: 'update', kind: 'topic', id: 1, baseVersion: a.versions.topic[1], changes: [{ field: 'title', base: title, next: 'Private title' }],
    }] });
    assert.equal(edit.status, 200);
    assert.equal((await edit.json()).results[0].status, 'applied');
    assert.equal((await snapshot(firstCookie)).workspace.topics[0].title, 'Private title');
    assert.equal((await snapshot(secondCookie)).workspace.topics[0].title, title);
    assert.deepEqual(await snapshot(adminCookie), adminBefore);
    const adminSession = await (await request(adminCookie, '/api/auth/session')).json();
    assert.equal(adminSession.user.legacyWorkspace, true);
    const newAdmin = (await createTestUser(db.sql, { role: 'admin', password: null })).user;
    const newAdminCookie = await session(newAdmin.id);
    const newAdminSession = await (await request(newAdminCookie, '/api/auth/session')).json();
    assert.equal(newAdminSession.user.legacyWorkspace, false);
    assert.equal((await snapshot(newAdminCookie)).workspace.topics.length, 1);
    const feed = await request(secondCookie, `/api/workspace/changes?since=${b.cursor}`);
    assert.deepEqual((await feed.json()).changes, []);
    const token = await createMcpToken(db.sql, first.id, 'Private library');
    const rpc = await fetch(base + '/api/mcp', {
      method: 'POST', headers: { authorization: `Bearer ${token.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_topics', arguments: {} } }),
    });
    const result = JSON.stringify(await rpc.json());
    assert.match(result, /Private title/);
    assert.doesNotMatch(result, /How Rainbows Form/);
    fs.writeFileSync(resolveArtifactFilePath('013', 'sample.mp4', dataDir), 'admin media');
    const firstPrincipal = principalFor(first);
    assert.equal(firstPrincipal.kind, 'user');
    await withAccountWorkspace(db.sql, firstPrincipal, () => fs.writeFileSync(resolveArtifactFilePath('013', 'sample.mp4', dataDir), 'private media'));
    assert.equal(await (await request(firstCookie, '/api/media/download/013/sample.mp4')).text(), 'private media');
    assert.equal((await request(secondCookie, '/api/media/download/013/sample.mp4')).status, 404);
    assert.equal(await (await request(adminCookie, '/api/media/download/013/sample.mp4')).text(), 'admin media');
    await runScheduledBackup(db.sql, dataDir);
    const firstBackups = path.join(dataDir, 'workspaces', first.id, 'backups');
    const backup = JSON.parse(fs.readFileSync(path.join(firstBackups, fs.readdirSync(firstBackups)[0]), 'utf-8'));
    assert.equal(backup.topics.length, 1);
    assert.equal(backup.topics[0].title, 'Private title');
    assert.deepEqual(await snapshot(adminCookie), adminBefore);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setSqlForTests(null);
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
    await db.drop();
  }
});


test('upgrading an existing named-account installation preserves the original admin and library records', async () => {
  const db = await createTestDatabase('test', { migrate: false });
  const priorMigrations = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-prior-migrations-'));
  try {
    for (const name of fs.readdirSync(MIGRATIONS_DIR).filter((name) => name.startsWith('000') && name < '0005')) {
      fs.copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(priorMigrations, name));
    }
    await runMigrations(db.sql, { dir: priorMigrations });
    const admin = (await createTestUser(db.sql, { role: 'admin', password: null })).user;
    const seed = createSeedWorkspace();
    await db.sql`insert into studio.pillars (id, position, value, change_seq) values (2, 0, ${json(db.sql, seed.pillars[1])}, 1)`;
    await db.sql`insert into studio.topics (id, position, value, change_seq) values (13, 0, ${json(db.sql, seed.topics[12])}, 2)`;
    const [beforeUser] = await db.sql`select to_jsonb(u) as record from studio.users u where id = ${admin.id}`;
    const [beforeTopic] = await db.sql`select to_jsonb(t) as record from studio.topics t where id = 13`;
    await runMigrations(db.sql);
    const [afterUser] = await db.sql`select to_jsonb(u) as record from studio.users u where id = ${admin.id}`;
    const [afterTopic] = await db.sql`select to_jsonb(t) - 'workspace_id' as record from studio.topics t where id = 13`;
    const [owner] = await db.sql`select workspace_id, initialized from studio.account_workspaces where user_id = ${admin.id}`;
    assert.deepEqual(afterUser, beforeUser);
    assert.deepEqual(afterTopic, beforeTopic);
    assert.deepEqual(owner, { workspace_id: LEGACY_WORKSPACE_ID, initialized: true });
  } finally {
    fs.rmSync(priorMigrations, { recursive: true, force: true });
    await db.drop();
  }
});
