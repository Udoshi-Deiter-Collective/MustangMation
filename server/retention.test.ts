import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTestDatabase, type TestDatabase } from './db/testDb';
import { RETENTION_LOCK } from './db/locks';
import { runRetentionPurge, startRetentionScheduler } from './retention';

const DAY = 24 * 60 * 60 * 1000;
const CONFIG = { failedDays: 7, supersededDays: 30, jobDays: 90, intervalHours: 24 };
const NOW = new Date('2026-12-18T12:00:00Z');
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY);

async function withEnv(fn: (db: TestDatabase, dataDir: string) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ret-'));
  try { await fn(db, dataDir); } finally {
    await db.drop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

let seq = 0;
async function version(db: TestDatabase, dataDir: string, status: string, over: { created?: Date; superseded?: Date; published?: Date; file?: boolean; jobId?: string } = {}): Promise<{ id: string; file: string }> {
  seq += 1;
  const filename = `VID_013_test_v${seq}.mp4`;
  const dir = path.join(dataDir, 'renders', 'topic_013');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, filename);
  if (over.file !== false) fs.writeFileSync(file, 'x'.repeat(100));
  const created = over.created ?? NOW;
  const [row] = await db.sql<{ id: string }[]>`
    insert into studio.artifact_versions (topic_code, kind, version, filename, status, created_by_label, created_at, superseded_at, published_at, job_id)
    values ('013', 'voiceover', ${seq}, ${filename}, ${status}, 'T', ${created}, ${over.superseded ?? null}, ${over.published ?? null}, ${over.jobId ?? null})
    returning id`;
  return { id: row.id, file };
}

async function statusOf(db: TestDatabase, id: string): Promise<string> {
  const [row] = await db.sql<{ status: string }[]>`select status from studio.artifact_versions where id = ${id}`;
  return row.status;
}

async function job(db: TestDatabase, state: string, finished: Date | null): Promise<string> {
  seq += 1;
  const fp = String(seq).padStart(64, 'a');
  const [row] = await db.sql<{ id: string }[]>`
    insert into studio.jobs (id, kind, topic_id, topic_code, state, fingerprint, serial_key, finished_at, started_at, created_by_label, created_via)
    values (gen_random_uuid(), 'render', 1, '013', ${state}, ${fp}, ${'render:' + seq}, ${finished}, ${state === 'running' ? NOW : null}, 'T', 'api')
    returning id`;
  return row.id;
}

test('version purge honours the failed and superseded windows and never touches active or published', async () => {
  await withEnv(async (db, dataDir) => {
    const failedOld = await version(db, dataDir, 'failed', { created: ago(8) });
    const failedNew = await version(db, dataDir, 'failed', { created: ago(6) });
    const cancelled = await version(db, dataDir, 'cancelled', { created: ago(8) });
    const pending = await version(db, dataDir, 'pending', { created: ago(8) });
    const supOld = await version(db, dataDir, 'superseded', { created: ago(40), superseded: ago(31) });
    const supPub = await version(db, dataDir, 'superseded', { created: ago(40), superseded: ago(31), published: ago(35) });
    const supNew = await version(db, dataDir, 'superseded', { created: ago(40), superseded: ago(29) });
    const active = await version(db, dataDir, 'active', { created: ago(400) });
    const missing = await version(db, dataDir, 'failed', { created: ago(9), file: false });

    const report = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
    assert.equal(report.versions, 5);
    assert.equal(report.filesDeleted, 4);
    assert.equal(report.bytesFreed, 400);
    for (const v of [failedOld, cancelled, pending, supOld, missing]) assert.equal(await statusOf(db, v.id), 'purged');
    for (const v of [failedNew, supPub, supNew, active]) assert.notEqual(await statusOf(db, v.id), 'purged');
    for (const v of [failedOld, cancelled, pending, supOld]) assert.equal(fs.existsSync(v.file), false);
    for (const v of [failedNew, supPub, supNew, active]) assert.equal(fs.existsSync(v.file), true);
  });
});

test('a pending version owned by a live job is kept', async () => {
  await withEnv(async (db, dataDir) => {
    const jobId = await job(db, 'running', null);
    const live = await version(db, dataDir, 'pending', { created: ago(30), jobId });
    await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
    assert.equal(await statusOf(db, live.id), 'pending');
    assert.equal(fs.existsSync(live.file), true);
  });
});

test('a tampered filename cannot delete outside the data dir', async () => {
  await withEnv(async (db, dataDir) => {
    const outside = path.join(path.dirname(dataDir), `outside-${path.basename(dataDir)}.txt`);
    fs.writeFileSync(outside, 'keep');
    try {
      // The column check blocks slashes, so simulate a hostile row by dropping the constraint on this scratch DB.
      await db.sql`alter table studio.artifact_versions drop constraint artifact_versions_filename_check`;
      await db.sql`insert into studio.artifact_versions (topic_code, kind, version, filename, status, created_by_label, created_at)
        values ('013', 'voiceover', 99, ${'../../' + path.basename(outside)}, 'failed', 'T', ${ago(10)})`;
      await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
      assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });
});

test('jobs: old finished jobs are deleted, live and recent ones kept, version rows survive', async () => {
  await withEnv(async (db, dataDir) => {
    const old = await job(db, 'succeeded', ago(91));
    const recent = await job(db, 'failed', ago(89));
    const queued = await job(db, 'queued', null);
    const running = await job(db, 'running', null);
    const v = await version(db, dataDir, 'active', { jobId: old });
    const report = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
    assert.equal(report.jobs, 1);
    const ids = (await db.sql<{ id: string }[]>`select id from studio.jobs`).map((r) => r.id).sort();
    assert.deepEqual(ids, [recent, queued, running].sort());
    const [row] = await db.sql<{ job_id: string | null; status: string }[]>`select job_id, status from studio.artifact_versions where id = ${v.id}`;
    assert.equal(row.job_id, null);
    assert.equal(row.status, 'active');
  });
});

test('temp sweep removes only stale temp entries inside topic dirs', async () => {
  await withEnv(async (db, dataDir) => {
    const topic = path.join(dataDir, 'renders', 'topic_013');
    const clips = path.join(topic, '.clips');
    fs.mkdirSync(clips, { recursive: true });
    const other = path.join(dataDir, 'renders', 'not_a_topic');
    fs.mkdirSync(other, { recursive: true });
    const set = (p: string, days: number): void => { fs.utimesSync(p, ago(days), ago(days)); };

    const oldDir = path.join(topic, '.render-abc'); fs.mkdirSync(oldDir); fs.writeFileSync(path.join(oldDir, 'f'), 'x'); set(oldDir, 8);
    const newDir = path.join(topic, '.render-new'); fs.mkdirSync(newDir); set(newDir, 1);
    const oldTmp = path.join(topic, 'x.mp4.1234.tmp'); fs.writeFileSync(oldTmp, 'x'); set(oldTmp, 8);
    const clipTmp = path.join(clips, 'scene-2.json.abcd.tmp'); fs.writeFileSync(clipTmp, 'x'); set(clipTmp, 8);
    const master = path.join(topic, 'VID_013_1080x1920_30fps_master_v1.mp4'); fs.writeFileSync(master, 'x'); set(master, 400);
    const foreignTmp = path.join(other, 'y.tmp'); fs.writeFileSync(foreignTmp, 'x'); set(foreignTmp, 30);

    const report = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
    assert.equal(report.tempEntries, 3);
    assert.equal(fs.existsSync(oldDir), false);
    assert.equal(fs.existsSync(oldTmp), false);
    assert.equal(fs.existsSync(clipTmp), false);
    assert.equal(fs.existsSync(newDir), true);
    assert.equal(fs.existsSync(master), true);
    assert.equal(fs.existsSync(foreignTmp), true);
  });
});

test('audit row is written once when something was purged and not at all otherwise; marker gates reruns', async () => {
  await withEnv(async (db, dataDir) => {
    const empty = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
    assert.equal(empty.versions + empty.jobs + empty.tempEntries, 0);
    assert.equal((await db.sql`select 1 from studio.audit_events where action = 'retention.purged'`).length, 0);
    const [marker] = await db.sql`select 1 from studio.studio_meta where key = 'retention_last_run'`;
    assert.ok(marker);

    await version(db, dataDir, 'failed', { created: ago(10) });
    const again = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: new Date(NOW.getTime() + HOUR) });
    assert.equal(again.skipped, 'recent');

    const later = new Date(NOW.getTime() + 25 * HOUR);
    const run = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: later });
    assert.equal(run.versions, 1);
    const rows = await db.sql<{ actor_label: string; details: Record<string, unknown> }[]>`
      select actor_label, details from studio.audit_events where action = 'retention.purged'`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor_label, 'Retention policy');
    assert.equal(rows[0].details.versions, 1);
    assert.ok('filesDeleted' in rows[0].details && 'jobs' in rows[0].details && 'tempEntries' in rows[0].details && 'bytesFreed' in rows[0].details);
  });
});

const HOUR = 60 * 60 * 1000;

test('a concurrent run while the lock is held is skipped', async () => {
  await withEnv(async (db, dataDir) => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let acquired!: () => void;
    const ready = new Promise<void>((r) => { acquired = r; });
    const holder = db.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${RETENTION_LOCK})`;
      acquired();
      await held;
    });
    await ready;
    const report = await runRetentionPurge(db.sql, { dataDir, config: CONFIG, now: NOW });
    assert.equal(report.skipped, 'locked');
    release();
    await holder;
  });
});

test('intervalHours 0 disables the scheduler and the purge', async () => {
  await withEnv(async (db, dataDir) => {
    const stop = startRetentionScheduler(db.sql, dataDir, { ...CONFIG, intervalHours: 0 });
    stop();
    const report = await runRetentionPurge(db.sql, { dataDir, config: { ...CONFIG, intervalHours: 0 }, now: NOW });
    assert.equal(report.skipped, 'disabled');
  });
});
