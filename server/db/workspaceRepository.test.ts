import assert from 'node:assert/strict';
import test from 'node:test';
import type { MasterRenderResult } from '../../src/types/media';
import type { PublishReceipt } from '../../src/types/pipeline';
import type { ItemWrite } from '../../src/types/storage';
import { diffItem } from '../../src/utils/itemFields';
import { parseItemValue } from '../../src/utils/workspaceSchema';
import { stripView } from '../../src/utils/workspaceDiff';
import { formatApiError } from '../pipelineService';
import { createSeedWorkspace } from '../storage';
import { ConflictError } from './conflicts';
import { setSqlForTests } from './pool';
import { replaceWorkspaceData } from './replaceWorkspace';
import {
  applyWriteBatch, commitWorkspaceEdit, listChangesSince, readItem, readSnapshot, recordPublishReceipts,
  recordRenderArtifact, reserveId,
} from './workspaceRepository';
import { createTestDatabase, databaseExists, type TestDatabase } from './testDb';

async function seeded(): Promise<TestDatabase> {
  const db = await createTestDatabase();
  setSqlForTests(db.sql);
  await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
  return db;
}

async function done(db: TestDatabase): Promise<void> {
  setSqlForTests(null);
  await db.drop();
  assert.equal(await databaseExists(db.name), false);
}

const titleWrite = (version: number, base: unknown, next: string, field = 'title'): ItemWrite => ({
  op: 'update', kind: 'topic', id: 13, baseVersion: version, changes: [{ field, base, next }],
});

test('seed round-trips through snapshot with versions and cursor', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    assert.equal(snap.workspace.topics.length, 144);
    assert.equal(snap.workspace.pillars.length, 12);
    assert.ok(snap.workspace.runs[13]);
    assert.ok(Array.isArray(snap.workspace.banList));
    assert.equal(snap.versions.topic[13], 1);
    assert.equal(snap.versions.section.banList, 1);
    assert.ok(BigInt(snap.cursor) > 0n);
    assert.deepEqual(snap.workspace.runs[13], stripView(createSeedWorkspace()).runs[13]);
  } finally { await done(db); }
});

test('update applies, bumps version and appears in the change feed', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const topic = snap.workspace.topics.find((t) => t.id === 13)!;
    const res = await applyWriteBatch(db.sql, [titleWrite(1, topic.title, 'New title')]);
    assert.equal(res.results[0].status, 'applied');
    assert.equal((res.results[0] as { version: number }).version, 2);
    const after = await readSnapshot(db.sql);
    assert.equal(after.workspace.topics.find((t) => t.id === 13)!.title, 'New title');
    const feed = await listChangesSince(db.sql, snap.cursor);
    assert.equal(feed.changes.length, 1);
    assert.equal(feed.changes[0].id, 13);
    assert.equal(feed.changes[0].version, 2);
    await assert.rejects(() => listChangesSince(db.sql, '1; drop'), /Invalid change cursor/);
  } finally { await done(db); }
});

test('stale base on another field merges; same field conflicts', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const topic = snap.workspace.topics.find((t) => t.id === 13)!;
    await applyWriteBatch(db.sql, [titleWrite(1, topic.title, 'A')]);
    const merged = await applyWriteBatch(db.sql, [titleWrite(1, topic.learningPearl, 'Pearl B', 'learningPearl')]);
    assert.equal(merged.results[0].status, 'applied');
    const clash = await applyWriteBatch(db.sql, [titleWrite(1, topic.title, 'B')]);
    const r = clash.results[0];
    assert.equal(r.status, 'conflict');
    if (r.status === 'conflict') {
      assert.equal(r.conflicts[0].yours, 'B');
      assert.equal(r.conflicts[0].theirs, 'A');
    }
    const item = await readItem(db.sql, 'topic', 13);
    assert.equal((item!.value as { title: string }).title, 'A');
    assert.equal((item!.value as { learningPearl: string }).learningPearl, 'Pearl B');
  } finally { await done(db); }
});

test('create at start, delete tombstones, last topic cannot be removed', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const base = snap.workspace.topics[0];
    const reservation = await reserveId(db.sql, 'topic');
    const value = { ...base, id: reservation.id, topicCode: reservation.topicCode, title: 'Brand new' };
    const created = await applyWriteBatch(db.sql, [{ op: 'create', kind: 'topic', id: reservation.id, value, placement: 'start' }]);
    assert.equal(created.results[0].status, 'applied');
    const after = await readSnapshot(db.sql);
    assert.equal(after.workspace.topics[0].id, reservation.id);

    const del = await applyWriteBatch(db.sql, [{ op: 'delete', kind: 'topic', id: reservation.id, baseVersion: 1 }]);
    assert.equal(del.results[0].status, 'applied');
    const gone = await readSnapshot(db.sql);
    assert.ok(!gone.workspace.topics.some((t) => t.id === reservation.id));
    const [row] = await db.sql<{ deleted_at: Date | null }[]>`select deleted_at from studio.topics where id = ${reservation.id}`;
    assert.ok(row.deleted_at);
    const feed = await listChangesSince(db.sql, snap.cursor);
    assert.ok(feed.changes.some((c) => c.id === reservation.id && c.deleted));

    // delete all but one then try the last
    const ids = gone.workspace.topics.map((t) => t.id);
    await db.sql`update studio.topics set deleted_at = now() where id <> ${ids[0]}`;
    const last = await applyWriteBatch(db.sql, [{ op: 'delete', kind: 'topic', id: ids[0], baseVersion: 1 }]);
    const lr = last.results[0];
    assert.equal(lr.status, 'rejected');
    if (lr.status === 'rejected') assert.equal(lr.error, 'At least one topic must remain.');
  } finally { await done(db); }
});

test('an invalid merged value is rejected without blocking other writes', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const t13 = snap.workspace.topics.find((t) => t.id === 13)!;
    const t14 = snap.workspace.topics.find((t) => t.id === 14)!;
    const res = await applyWriteBatch(db.sql, [
      titleWrite(1, t13.title, 123 as unknown as string),
      { op: 'update', kind: 'topic', id: 14, baseVersion: 1, changes: [{ field: 'title', base: t14.title, next: 'ok title' }] },
    ]);
    assert.equal(res.results[0].status, 'rejected');
    assert.equal(res.results[1].status, 'applied');
  } finally { await done(db); }
});

test('run writes drop embedded audio and keep telemetry rows in order', async () => {
  const db = await seeded();
  try {
    const seed = stripView(createSeedWorkspace());
    const withAudio = JSON.parse(JSON.stringify(seed)) as typeof seed;
    (withAudio.runs[13] as any).stage4 = { ...((withAudio.runs[13] as any).stage4 ?? {}), ttsAudioBase64: 'AAAA' };
    await db.sql.begin((tx) => replaceWorkspaceData(tx, withAudio));
    const [{ has }] = await db.sql<{ has: boolean }[]>`select coalesce(value->'stage4' ? 'ttsAudioBase64', false) as has from studio.runs where topic_id = 13`;
    assert.equal(has, false);

    const run = (await readItem(db.sql, 'run', 13))!;
    const value = JSON.parse(JSON.stringify(run.value)) as Record<string, any>;
    const tel = value.stage5.telemetry[0];
    value.stage5.telemetry = [0, 1, 2, 3].map((i) => ({ ...tel, views: 100 + i }));
    const changes = diffItem('run', 13, run.value, value);
    assert.ok(changes.length > 0);
    const res = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'run', id: 13, baseVersion: run.version, changes }]);
    assert.equal(res.results[0].status, 'applied');
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.run_telemetry where topic_id = 13`;
    assert.equal(n, 4);
    const back = (await readItem(db.sql, 'run', 13))!.value as { stage5: { telemetry: Array<{ views: number }> } };
    assert.deepEqual(back.stage5.telemetry.map((t) => t.views), [100, 101, 102, 103]);
  } finally { await done(db); }
});

test('replace-all tombstones items that are no longer present and keeps receipts server-side', async () => {
  const db = await seeded();
  try {
    const seed = stripView(createSeedWorkspace());
    const smaller = { ...seed, topics: seed.topics.slice(0, 10), runs: {} };
    const counts = await db.sql.begin((tx) => replaceWorkspaceData(tx, smaller));
    assert.equal(counts.topics, 10);
    const snap = await readSnapshot(db.sql);
    assert.equal(snap.workspace.topics.length, 10);
    assert.equal(Object.keys(snap.workspace.runs).length, 0);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.topics where deleted_at is not null`;
    assert.equal(n, 134);
  } finally { await done(db); }
});

test('a pillar delete is rejected when it is the last pillar and an empty database is not initialized', async () => {
  const db = await createTestDatabase();
  try {
    await assert.rejects(() => readSnapshot(db.sql), /not been initialized/);
  } finally { await db.drop(); assert.equal(await databaseExists(db.name), false); }
  const db2 = await seeded();
  try {
    await db2.sql`update studio.pillars set deleted_at = now() where id <> 1`;
    const res = await applyWriteBatch(db2.sql, [{ op: 'delete', kind: 'pillar', id: 1, baseVersion: 1 }]);
    const r = res.results[0];
    assert.equal(r.status, 'rejected');
    if (r.status === 'rejected') assert.equal(r.error, 'At least one pillar must remain.');
  } finally { await done(db2); }
});

test('formatApiError passes only safe code, details and retryable', () => {
  const body = formatApiError(Object.assign(new Error('bad'), { statusCode: 409, code: 'lowercase', details: { a: 1 }, retryable: false }));
  assert.equal(body.status, 409);
  assert.equal(body.code, undefined);
  assert.deepEqual(body.details, { a: 1 });
  assert.equal(body.retryable, false);
});

test('atomic batches roll back every write when one conflicts', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const t13 = snap.workspace.topics.find((t) => t.id === 13)!;
    const t14 = snap.workspace.topics.find((t) => t.id === 14)!;
    await applyWriteBatch(db.sql, [titleWrite(1, t13.title, 'Winner')]);
    const res = await applyWriteBatch(db.sql, [
      { op: 'update', kind: 'topic', id: 14, baseVersion: 1, changes: [{ field: 'title', base: t14.title, next: 'Mine' }] },
      titleWrite(1, t13.title, 'Loser'),
    ], { atomic: true });
    assert.equal(res.results[1].status, 'conflict');
    const item = await readItem(db.sql, 'topic', 14);
    assert.equal((item!.value as { title: string }).title, t14.title);
    assert.equal(item!.version, 1);
  } finally { await done(db); }
});

test('reserveId hands out increasing ids without creating rows', async () => {
  const db = await seeded();
  try {
    assert.equal((await reserveId(db.sql, 'topic')).id, 145);
    const second = await reserveId(db.sql, 'topic');
    assert.equal(second.id, 146);
    assert.equal(second.topicCode, '146');
    assert.equal((await reserveId(db.sql, 'pillar')).id, 13);
  } finally { await done(db); }
});

test('publish receipts are append-only, deduplicated and bump the run once', async () => {
  const db = await seeded();
  try {
    const receipt: PublishReceipt = {
      id: 'rcpt-test-1', platform: 'YouTube Shorts', platformId: 'youtube', externalPostId: 'abc', status: 'unlisted_checking',
      publishedAt: new Date().toISOString(),
    };
    const first = await recordPublishReceipts(db.sql, 13, [receipt]);
    const second = await recordPublishReceipts(db.sql, 13, [receipt]);
    assert.equal(first.inserted, 1);
    assert.equal(second.inserted, 0);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.publish_receipts where topic_id = 13 and receipt_id = 'rcpt-test-1'`;
    assert.equal(n, 1);
    const run = (await readItem(db.sql, 'run', 13))!;
    assert.equal(run.version, 2);
    const receipts = (run.value as { stage5: { receipts: Array<{ id: string }> } }).stage5.receipts;
    assert.equal(receipts[0].id, 'rcpt-test-1');
    const orphan = await recordPublishReceipts(db.sql, 9999, [{ ...receipt, id: 'rcpt-test-2' }]);
    assert.equal(orphan.inserted, 1);
    assert.equal(orphan.version, null);
  } finally { await done(db); }
});

test('a live receipt marks its topic published; an upload that is not public yet does not', async () => {
  const db = await seeded();
  try {
    const status = async () => ((await readItem(db.sql, 'topic', 12))!.value as { status: string }).status;
    const before = await status();
    assert.notEqual(before, 'published');
    const at = new Date().toISOString();
    const make = (id: string, over: Partial<PublishReceipt>): PublishReceipt => ({
      id, platform: 'YouTube Shorts', platformId: 'youtube', externalPostId: id, status: 'unlisted_checking', publishedAt: at, ...over,
    });
    await recordPublishReceipts(db.sql, 12, [make('r-1', {}), make('r-2', { status: 'draft' }), make('r-3', { status: 'private' }), make('r-4', { status: 'failed' })]);
    assert.equal(await status(), before);

    const { cursor } = await readSnapshot(db.sql);
    const live = make('r-5', { platform: 'Instagram Reels', platformId: 'instagram', status: 'published' });
    await recordPublishReceipts(db.sql, 12, [live]);
    assert.equal(await status(), 'published');
    const feed = await listChangesSince(db.sql, cursor);
    assert.ok(feed.changes.some((c) => c.kind === 'topic' && c.id === 12), 'open browsers are told');

    const version = (await readItem(db.sql, 'topic', 12))!.version;
    await recordPublishReceipts(db.sql, 12, [live]);
    assert.equal((await readItem(db.sql, 'topic', 12))!.version, version, 'the same receipt again changes nothing');
  } finally { await done(db); }
});

test('recordRenderArtifact stores metadata with the generated pass flag', async () => {
  const db = await seeded();
  try {
    const result = {
      filename: 'master_013.mp4', downloadUrl: '/x', narration: 'local-synthesis',
      report: { checks: [], passedAllHardChecks: true },
    } as unknown as MasterRenderResult;
    await recordRenderArtifact(db.sql, { topicCode: '013', source: 'studio-render', result });
    const rows = await db.sql<{ passed_all_hard_checks: boolean }[]>`select passed_all_hard_checks from studio.render_artifacts`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].passed_all_hard_checks, true);
    await assert.rejects(() => recordRenderArtifact(db.sql, { topicCode: '../x', source: 'studio-render', result }));
  } finally { await done(db); }
});

test('commitWorkspaceEdit throws a structured conflict and applies nothing', async () => {
  const db = await seeded();
  try {
    const before = await readSnapshot(db.sql);
    const t13 = before.workspace.topics.find((t) => t.id === 13)!;
    const t14 = before.workspace.topics.find((t) => t.id === 14)!;
    await applyWriteBatch(db.sql, [titleWrite(1, t13.title, 'Other writer')]);
    const next = {
      ...before.workspace,
      topics: before.workspace.topics.map((t) =>
        t.id === 13 ? { ...t, title: 'Mine' } : t.id === 14 ? { ...t, title: 'Also mine' } : t),
    };
    await assert.rejects(() => commitWorkspaceEdit(db.sql, before, next), (err: unknown) => {
      assert.ok(err instanceof ConflictError);
      assert.equal(err.statusCode, 409);
      assert.deepEqual(err.details.conflicts, [{ kind: 'topic', id: 13, field: 'title' }]);
      const body = formatApiError(err);
      assert.equal(body.status, 409);
      assert.equal(body.code, 'EDIT_CONFLICT');
      assert.ok(body.details);
      assert.ok(body.correlationId);
      return true;
    });
    const item = await readItem(db.sql, 'topic', 14);
    assert.equal((item!.value as { title: string }).title, t14.title);
  } finally { await done(db); }
});

test('recreating a deleted topic revives its row with a higher version', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const topic = snap.workspace.topics.find((t) => t.id === 20)!;
    await applyWriteBatch(db.sql, [{ op: 'delete', kind: 'topic', id: 20, baseVersion: 1 }]);
    const res = await applyWriteBatch(db.sql, [{ op: 'create', kind: 'topic', id: 20, value: topic as unknown as Record<string, unknown> }]);
    assert.equal(res.results[0].status, 'applied');
    const item = await readItem(db.sql, 'topic', 20);
    assert.equal(item!.deleted, false);
    assert.equal(item!.version, 3);
  } finally { await done(db); }
});

test('section writes merge by member and no-op writes report unchanged', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const ban = snap.workspace.banList;
    const added = await applyWriteBatch(db.sql, [{
      op: 'update', kind: 'section', id: 'banList', baseVersion: 1,
      changes: [{ field: 'has:zzz new phrase', next: true, after: ban[ban.length - 1] }],
    }]);
    assert.equal(added.results[0].status, 'applied');
    const same = await applyWriteBatch(db.sql, [{ op: 'update', kind: 'section', id: 'banList', baseVersion: 1, changes: [] }]);
    assert.equal(same.results[0].status, 'unchanged');
    const after = await readSnapshot(db.sql);
    assert.ok(after.workspace.banList.includes('zzz new phrase'));
  } finally { await done(db); }
});

test('SEC-02-02: the repository refuses __proto__ changes and persists only schema-validated values', async () => {
  const db = await seeded();
  try {
    const snap = await readSnapshot(db.sql);
    const topic = snap.workspace.topics.find((t) => t.id === 13)!;
    // The audit reproduction, sent straight to the repository (no route schema in front of it).
    const res = await applyWriteBatch(db.sql, [{
      op: 'update', kind: 'topic', id: 13, baseVersion: 1,
      changes: [{ field: '__proto__', next: { ...topic } }, { field: 'title', base: topic.title }],
    }]);
    assert.equal(res.results[0].status, 'rejected');
    const stored = await readItem(db.sql, 'topic', 13);
    assert.equal(parseItemValue('topic', 13, stored?.value).ok, true);
    assert.equal((stored?.value as { title?: string }).title, topic.title);

    // A value whose required field is only inherited must never be stored without it.
    const { title, ...rest } = { ...topic, id: 901, topicCode: '901' };
    const inherited = Object.assign(Object.create({ title }) as Record<string, unknown>, rest);
    const created = await applyWriteBatch(db.sql, [{ op: 'create', kind: 'topic', id: 901, value: inherited }]);
    assert.equal(created.results[0].status, 'applied');
    const row = await readItem(db.sql, 'topic', 901);
    assert.equal(parseItemValue('topic', 901, row?.value).ok, true, 'the stored item must satisfy the schema');
  } finally { await done(db); }
});
