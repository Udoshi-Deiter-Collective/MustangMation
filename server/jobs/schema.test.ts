import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import type { Sql } from 'postgres';
import { createTestDatabase, createdTestDatabaseNames, databaseExists } from '../db/testDb';

const FP = 'a'.repeat(64);

after(async () => {
  for (const name of createdTestDatabaseNames()) {
    assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
  }
});

function code(expected: string) {
  return (err: unknown) => (err as { code?: string }).code === expected;
}

async function insertJob(sql: Sql, o: { fingerprint?: string; kind?: string; scene?: number | null; state?: string; finished?: boolean } = {}): Promise<string> {
  const kind = o.kind ?? 'render';
  const scene = o.scene === undefined ? (kind === 'scene_clip' ? 1 : null) : o.scene;
  const state = o.state ?? 'queued';
  const [row] = await sql<{ id: string }[]>`
    insert into studio.jobs (id, kind, topic_id, topic_code, scene_number, state, fingerprint, serial_key, finished_at, created_by_label, created_via)
    values (gen_random_uuid(), ${kind}, 1, '013', ${scene}, ${state}, ${o.fingerprint ?? FP}, 'render:013', ${o.finished ? new Date() : null}, 'Test', 'api')
    returning id`;
  return row.id;
}

async function insertVersion(sql: Sql, o: { status: string; version: number; filename: string; purgedAt?: Date | null }): Promise<void> {
  await sql`
    insert into studio.artifact_versions (topic_code, kind, version, filename, status, purged_at, created_by_label)
    values ('013', 'master', ${o.version}, ${o.filename}, ${o.status}, ${o.purgedAt ?? null}, 'Test')`;
}

test('jobs: at most one queued or running job per fingerprint', async () => {
  const db = await createTestDatabase();
  try {
    const first = await insertJob(db.sql);
    await assert.rejects(() => insertJob(db.sql), code('23505'));
    await assert.rejects(() => insertJob(db.sql, { state: 'running' }), code('23505'));
    await db.sql`update studio.jobs set state = 'succeeded', finished_at = now() where id = ${first}`;
    await insertJob(db.sql);
  } finally {
    await db.drop();
  }
});

test('jobs: state and kind consistency checks', async () => {
  const db = await createTestDatabase();
  try {
    await assert.rejects(() => insertJob(db.sql, { state: 'succeeded', fingerprint: 'b'.repeat(64) }), code('23514'));
    await assert.rejects(() => insertJob(db.sql, { kind: 'scene_clip', scene: null, fingerprint: 'c'.repeat(64) }), code('23514'));
    await assert.rejects(() => insertJob(db.sql, { fingerprint: 'not-a-hash' }), code('23514'));
    await insertJob(db.sql, { kind: 'scene_clip', fingerprint: 'd'.repeat(64) });
  } finally {
    await db.drop();
  }
});

test('artifact_versions: one active per scope, unique filename, purged needs purged_at', async () => {
  const db = await createTestDatabase();
  try {
    await insertVersion(db.sql, { status: 'active', version: 1, filename: 'a_v1.mp4' });
    await assert.rejects(() => insertVersion(db.sql, { status: 'active', version: 2, filename: 'a_v2.mp4' }), code('23505'));
    await insertVersion(db.sql, { status: 'superseded', version: 3, filename: 'a_v3.mp4' });
    await assert.rejects(() => insertVersion(db.sql, { status: 'superseded', version: 4, filename: 'a_v3.mp4' }), code('23505'));
    await assert.rejects(() => insertVersion(db.sql, { status: 'purged', version: 5, filename: 'a_v5.mp4' }), code('23514'));
    await insertVersion(db.sql, { status: 'purged', version: 5, filename: 'a_v5.mp4', purgedAt: new Date() });
    await assert.rejects(() => insertVersion(db.sql, { status: 'superseded', version: 6, filename: '../evil.mp4' }), code('23514'));
  } finally {
    await db.drop();
  }
});
