import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import type { BatchResponse, ChangeFeed, IdReservation, ImportResponse, ItemWrite, WorkspaceSnapshot } from '../src/types/storage';
import { parseItemValue, parseWorkspacePayload } from '../src/utils/workspaceSchema';
import { stripView } from '../src/utils/workspaceDiff';
import { setSqlForTests } from './db/pool';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { apiErrorHandler } from './errorHandler';
import { correlationMiddleware } from './requestContext';
import { createSeedWorkspace } from './storage';
import { registerWorkspaceRoutes } from './workspaceRoutes';

interface Harness { base: string; db: TestDatabase; dataDir: string }

async function withHarness(run: (h: Harness) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
  await db.sql`insert into studio.studio_meta (key, value) values ('workspace_initialized', '{"source":"test"}'::jsonb)`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-wsroutes-'));
  const app = express();
  app.use(correlationMiddleware);
  app.use(express.json({ limit: '10mb' }));
  registerWorkspaceRoutes(app, { dataDir });
  app.use(apiErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, db, dataDir });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    setSqlForTests(null);
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function send(h: Harness, method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(h.base + route, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const titleUpdate = (baseVersion: number, base: unknown, next: string): ItemWrite => ({
  op: 'update', kind: 'topic', id: 13, baseVersion, changes: [{ field: 'title', base, next }],
});

async function snapshot(h: Harness): Promise<WorkspaceSnapshot> {
  return (await (await send(h, 'GET', '/api/workspace')).json()) as WorkspaceSnapshot;
}

test('GET /api/workspace returns the snapshot with versions and cursor', async () => {
  await withHarness(async (h) => {
    const res = await send(h, 'GET', '/api/workspace');
    assert.equal(res.status, 200);
    const snap = (await res.json()) as WorkspaceSnapshot;
    assert.equal(snap.workspace.topics.length, 144);
    assert.equal(snap.versions.topic[13], 1);
    assert.match(snap.cursor, /^\d+$/);
  });
});

test('GET /changes validates the cursor and returns a feed', async () => {
  await withHarness(async (h) => {
    const bad = await send(h, 'GET', '/api/workspace/changes?since=abc');
    assert.equal(bad.status, 400);
    assert.ok(((await bad.json()) as { correlationId: string }).correlationId);
    const snap = await snapshot(h);
    const topic = snap.workspace.topics.find((t) => t.id === 13)!;
    await send(h, 'POST', '/api/workspace/batch', { writes: [titleUpdate(1, topic.title, 'Feed title')] });
    const feed = (await (await send(h, 'GET', `/api/workspace/changes?since=${snap.cursor}`)).json()) as ChangeFeed;
    assert.equal(feed.changes.length, 1);
    assert.equal(feed.changes[0].id, 13);
  });
});

test('POST /batch rejects oversize and unknown-kind batches', async () => {
  await withHarness(async (h) => {
    const many = Array.from({ length: 501 }, () => titleUpdate(1, 'a', 'b'));
    const big = await send(h, 'POST', '/api/workspace/batch', { writes: many });
    assert.equal(big.status, 400);
    const bigBody = (await big.json()) as { error: string; correlationId: string };
    assert.ok(bigBody.error.includes('A batch can contain at most 500 writes.'), bigBody.error);
    assert.ok(bigBody.correlationId);
    const unknown = await send(h, 'POST', '/api/workspace/batch', {
      writes: [{ op: 'update', kind: 'banana', id: 1, baseVersion: 1, changes: [] }],
    });
    assert.equal(unknown.status, 400);
    assert.match(((await unknown.json()) as { error: string }).error, /not valid/);
  });
});

test('POST /batch applies independent writes and reports a clash per item', async () => {
  await withHarness(async (h) => {
    const snap = await snapshot(h);
    const original = snap.workspace.topics.find((t) => t.id === 13)!.title;
    const first = await send(h, 'POST', '/api/workspace/batch', { writes: [titleUpdate(1, original, 'Winner')] });
    assert.equal(first.status, 200);
    const other = snap.workspace.topics.find((t) => t.id === 14)!;
    const res = await send(h, 'POST', '/api/workspace/batch', {
      writes: [
        titleUpdate(1, original, 'Loser'),
        { op: 'update', kind: 'topic', id: 14, baseVersion: 1, changes: [{ field: 'title', base: other.title, next: 'Fine' }] },
      ],
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as BatchResponse;
    assert.deepEqual(body.results.map((r) => r.status), ['conflict', 'applied']);
  });
});

test('a replayed batch with the same Idempotency-Key applies nothing twice', async () => {
  await withHarness(async (h) => {
    const snap = await snapshot(h);
    const original = snap.workspace.topics.find((t) => t.id === 13)!.title;
    const payload = { writes: [titleUpdate(1, original, 'Once')] };
    const headers = { 'Idempotency-Key': 'batch-key-0001' };
    const a = await send(h, 'POST', '/api/workspace/batch', payload, headers);
    const aBody = await a.json();
    const b = await send(h, 'POST', '/api/workspace/batch', payload, headers);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(await b.json(), aBody);
    assert.equal((await snapshot(h)).versions.topic[13], 2);
  });
});

test('PATCH returns 409 EDIT_CONFLICT on a same-field clash and 400 on a bad id', async () => {
  await withHarness(async (h) => {
    const snap = await snapshot(h);
    const original = snap.workspace.topics.find((t) => t.id === 13)!.title;
    const ok = await send(h, 'PATCH', '/api/workspace/items/topic/13', {
      baseVersion: 1, changes: [{ field: 'title', base: original, next: 'Mine' }],
    });
    assert.equal(ok.status, 200);
    const clash = await send(h, 'PATCH', '/api/workspace/items/topic/13', {
      baseVersion: 1, changes: [{ field: 'title', base: original, next: 'Theirs' }],
    });
    assert.equal(clash.status, 409);
    const body = (await clash.json()) as { code: string; details: { conflicts: { field: string }[] }; correlationId: string };
    assert.equal(body.code, 'EDIT_CONFLICT');
    assert.equal(body.details.conflicts[0].field, 'title');
    assert.ok(body.correlationId);
    const badId = await send(h, 'PATCH', '/api/workspace/items/topic/abc', { baseVersion: 1, changes: [] });
    assert.equal(badId.status, 400);
  });
});

test('PATCH updates a workspace section', async () => {
  await withHarness(async (h) => {
    const snap = await snapshot(h);
    const banList = snap.workspace.banList;
    const res = await send(h, 'PATCH', '/api/workspace/items/section/banList', {
      baseVersion: snap.versions.section.banList,
      changes: [{ field: 'has:zz new banned', next: true, after: banList[banList.length - 1] }],
    });
    assert.equal(res.status, 200);
    assert.ok((await snapshot(h)).workspace.banList.includes('zz new banned'));
  });
});

test('POST /ids hands out distinct ids', async () => {
  await withHarness(async (h) => {
    const a = (await (await send(h, 'POST', '/api/workspace/ids', { kind: 'topic' })).json()) as IdReservation;
    const b = (await (await send(h, 'POST', '/api/workspace/ids', { kind: 'topic' })).json()) as IdReservation;
    assert.notEqual(a.id, b.id);
    const bad = await send(h, 'POST', '/api/workspace/ids', { kind: 'run' });
    assert.equal(bad.status, 400);
  });
});

test('GET /export returns an attachment that round-trips through the schema', async () => {
  await withHarness(async (h) => {
    const res = await send(h, 'GET', '/api/workspace/export?activeTopicId=13&activeStage=4');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename="mustangmation-workspace-\d{4}-\d{2}-\d{2}\.json"/);
    const doc = JSON.parse(await res.text()) as { activeTopicId: number; activeStage: number };
    assert.equal(doc.activeTopicId, 13);
    assert.equal(doc.activeStage, 4);
    assert.equal(parseWorkspacePayload(doc).ok, true);
  });
});

test('POST /import needs confirmation, validates, snapshots and replaces', async () => {
  await withHarness(async (h) => {
    const exported = JSON.parse(await (await send(h, 'GET', '/api/workspace/export')).text()) as Record<string, unknown>;
    const noConfirm = await send(h, 'POST', '/api/workspace/import', { workspace: exported });
    assert.equal(noConfirm.status, 428);
    assert.ok(((await noConfirm.json()) as { correlationId: string }).correlationId);
    const backups = path.join(h.dataDir, 'backups');
    const invalid = await send(h, 'POST', '/api/workspace/import', { confirm: 'replace-all', workspace: { topics: 'nope' } });
    assert.equal(invalid.status, 400);
    assert.equal(fs.existsSync(backups) ? fs.readdirSync(backups).length : 0, 0);
    const ok = await send(h, 'POST', '/api/workspace/import', { confirm: 'replace-all', workspace: exported });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as ImportResponse;
    assert.equal(body.snapshot.workspace.topics.length, 144);
    assert.ok(fs.readdirSync(backups).some((f) => /^workspace-preimport-.*\.json$/.test(f)));
  });
});

test('a replayed import error returns the original error body, not a compacted snapshot', async () => {
  await withHarness(async (h) => {
    const key = { 'Idempotency-Key': 'import-error-key-01' };
    const first = await send(h, 'POST', '/api/workspace/import', { workspace: {} }, key);
    assert.equal(first.status, 428);
    const firstBody = (await first.json()) as Record<string, unknown>;
    const again = await send(h, 'POST', '/api/workspace/import', { workspace: {} }, key);
    assert.equal(again.status, 428);
    assert.equal(again.headers.get('Idempotent-Replayed'), 'true');
    const againBody = (await again.json()) as Record<string, unknown>;
    assert.equal(againBody.error, firstBody.error);
    assert.equal('snapshot' in againBody, false);

    const badKey = { 'Idempotency-Key': 'import-error-key-02' };
    const invalid = await send(h, 'POST', '/api/workspace/import', { confirm: 'replace-all', workspace: { topics: 'nope' } }, badKey);
    assert.equal(invalid.status, 400);
    const invalidBody = (await invalid.json()) as { error: string };
    const replayed = await send(h, 'POST', '/api/workspace/import', { confirm: 'replace-all', workspace: { topics: 'nope' } }, badKey);
    assert.equal(replayed.status, 400);
    assert.equal(((await replayed.json()) as { error: string }).error, invalidBody.error);
  });
});

test('PUT /api/workspace is gone', async () => {
  await withHarness(async (h) => {
    const res = await send(h, 'PUT', '/api/workspace', {});
    assert.equal(res.status, 410);
    const body = (await res.json()) as { error: string; correlationId: string };
    assert.match(body.error, /item by item/);
    assert.ok(body.correlationId);
  });
});

test('SEC-02-02: batch, patch and create refuse prototype-bearing field names; valid writes still apply', async () => {
  await withHarness(async (h) => {
    const snap = await snapshot(h);
    const topic = snap.workspace.topics.find((t) => t.id === 13)!;
    const assertRefused = async (res: Response) => {
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string; correlationId: string };
      assert.match(body.error, /not allowed/);
      assert.ok(body.correlationId);
    };
    for (const field of ['__proto__', 'constructor', 'prototype', 'stage2.__proto__', 'id:__proto__']) {
      await assertRefused(await send(h, 'POST', '/api/workspace/batch', {
        writes: [{ op: 'update', kind: 'topic', id: 13, baseVersion: 1, changes: [{ field, next: { ...topic } }, { field: 'title', base: topic.title }] }],
      }));
    }
    await assertRefused(await send(h, 'PATCH', '/api/workspace/items/topic/13', {
      baseVersion: 1, changes: [{ field: 'title', base: topic.title, next: 'x' }], expect: [{ field: 'constructor' }],
    }));
    // A literal "__proto__" key can only be sent as raw JSON (JSON.stringify drops it from object literals).
    const created = { ...topic, id: 900, topicCode: '900' };
    const rawCreate = JSON.stringify({ writes: [{ op: 'create', kind: 'topic', id: 900, value: created }] })
      .replace('"value":{', '"value":{"__proto__":{"title":"inherited"},');
    assert.match(rawCreate, /"__proto__"/);
    await assertRefused(await fetch(`${h.base}/api/workspace/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: rawCreate }));

    const after = await snapshot(h);
    const stored = after.workspace.topics.find((t) => t.id === 13)!;
    assert.equal(stored.title, topic.title);
    assert.equal(after.versions.topic[13], 1);
    assert.equal(parseItemValue('topic', 13, stored).ok, true);

    const ok = await send(h, 'POST', '/api/workspace/batch', { writes: [titleUpdate(1, topic.title, 'Still writable')] });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as BatchResponse).results[0].status, 'applied');
  });
});
