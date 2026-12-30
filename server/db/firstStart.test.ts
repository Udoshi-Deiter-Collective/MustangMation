import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stripView } from '../../src/utils/workspaceDiff';
import { createSeedWorkspace, createStarterWorkspace } from '../storage';
import { StartupRefusal } from './errors';
import { bootstrapStorage, listValidBackups } from './firstStart';
import { createTestDatabase, databaseExists, type TestDatabase } from './testDb';
import { serializeWorkspaceExport, writeWorkspaceBackup } from './workspaceExport';
import { prepareWorkspaceDocument } from './workspaceImport';
import { readSnapshot } from './workspaceRepository';

interface Env { db: TestDatabase; dataDir: string }

async function setup(): Promise<Env> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-first-start-'));
  return { db, dataDir };
}

async function teardown(env: Env): Promise<void> {
  fs.rmSync(env.dataDir, { recursive: true, force: true });
  await env.db.drop();
  assert.equal(await databaseExists(env.db.name), false);
}

function workspaceFile(env: Env): string {
  return path.join(env.dataDir, 'workspace.json');
}

function writeWorkspace(env: Env, doc: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(doc, null, 2), 'utf-8');
  fs.writeFileSync(workspaceFile(env), bytes);
  return bytes;
}

function dirNames(env: Env, prefix: string): string[] {
  return fs.readdirSync(env.dataDir).filter((n) => n.startsWith(prefix));
}

async function counts(env: Env): Promise<{ topics: number; pillars: number; runs: number }> {
  const [row] = await env.db.sql<{ t: number; p: number; r: number }[]>`select
    (select count(*) from studio.topics)::int as t, (select count(*) from studio.pillars)::int as p,
    (select count(*) from studio.runs)::int as r`;
  return { topics: row.t, pillars: row.p, runs: row.r };
}

function expectedData(raw: unknown): unknown {
  const prepared = prepareWorkspaceDocument(raw);
  assert.ok(prepared.ok);
  return JSON.parse(JSON.stringify(prepared.data));
}

function olderFormat(): Record<string, unknown> {
  const doc = JSON.parse(JSON.stringify(createSeedWorkspace())) as Record<string, any>;
  delete doc.learnedHooks;
  delete doc.abHypotheses;
  delete doc.monetization;
  for (const scene of doc.runs[13].stage3.scenes) delete scene.graphicLabels;
  doc.topics[1].legacyTopicNote = 'kept';
  doc.legacyNotes = { from: 'an older build' };
  return doc;
}

test('empty database and no workspace.json seeds once', async () => {
  const env = await setup();
  try {
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'seeded');
    const [meta] = await env.db.sql<{ value: { source: string } }[]>`select value from studio.studio_meta where key = 'workspace_initialized'`;
    assert.equal(meta.value.source, 'seed');
    const first = await readSnapshot(env.db.sql);
    assert.equal(first.workspace.topics.length, 1);
    assert.deepEqual(first.workspace.runs, {});
    assert.deepEqual(first.workspace.learnedHooks, []);
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'already-initialized');
    assert.equal((await readSnapshot(env.db.sql)).cursor, first.cursor);
  } finally {
    await teardown(env);
  }
});

test('a current-format workspace.json migrates and the original bytes are kept in the renamed file', async () => {
  const env = await setup();
  try {
    const doc = JSON.parse(JSON.stringify(createSeedWorkspace())) as Record<string, any>;
    doc.topics[0].title = 'Edited title that must survive';
    const bytes = writeWorkspace(env, doc);
    const result = await bootstrapStorage(env.db.sql, { dataDir: env.dataDir });
    assert.equal(result.outcome, 'migrated');
    assert.equal(fs.existsSync(workspaceFile(env)), false);
    const renamed = dirNames(env, 'workspace.migrated-');
    assert.equal(renamed.length, 1);
    assert.ok(fs.readFileSync(path.join(env.dataDir, renamed[0])).equals(bytes));
    const snap = await readSnapshot(env.db.sql);
    assert.deepEqual(JSON.parse(JSON.stringify(snap.workspace)), expectedData(doc));
    assert.equal(snap.workspace.topics[0].title, 'Edited title that must survive');
  } finally {
    await teardown(env);
  }
});

test('an older-format file migrates with defaults, backfilled labels and unknown keys preserved', async () => {
  const env = await setup();
  try {
    writeWorkspace(env, olderFormat());
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'migrated');
    const snap = await readSnapshot(env.db.sql);
    const seed = createStarterWorkspace();
    assert.deepEqual(snap.workspace.learnedHooks, JSON.parse(JSON.stringify(seed.learnedHooks)));
    assert.deepEqual(snap.workspace.monetization, JSON.parse(JSON.stringify(seed.monetization)));
    const scenes = snap.workspace.runs[13].stage3!.scenes;
    assert.ok(scenes.some((s) => s.graphicLabels));
    assert.equal((snap.workspace.topics[1] as unknown as Record<string, unknown>).legacyTopicNote, 'kept');
    const [extras] = await env.db.sql<{ value: Record<string, unknown> }[]>`select value from studio.studio_meta where key = 'unknown_top_level_keys'`;
    assert.deepEqual(extras.value, { legacyNotes: { from: 'an older build' } });
  } finally {
    await teardown(env);
  }
});

test('a backups/ copy placed as workspace.json migrates', async () => {
  const env = await setup();
  try {
    const source = await createTestDatabase();
    try {
      await bootstrapStorage(source.sql, { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mm-first-start-src-')) });
      const backup = await writeWorkspaceBackup(source.sql, env.dataDir, 'scheduled');
      fs.copyFileSync(backup.path, workspaceFile(env));
    } finally {
      await source.drop();
    }
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'migrated');
    assert.equal((await counts(env)).topics, 1);
  } finally {
    await teardown(env);
  }
});

test('a corrupt workspace.json refuses startup, lists valid backups and leaves the file untouched', async () => {
  const env = await setup();
  try {
    const good = await createTestDatabase();
    try {
      await bootstrapStorage(good.sql, { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mm-first-start-src-')) });
      await writeWorkspaceBackup(good.sql, env.dataDir, 'scheduled', { now: new Date('2026-01-01T00:00:00Z') });
      await writeWorkspaceBackup(good.sql, env.dataDir, 'pre-import', { now: new Date('2026-01-02T00:00:00Z') });
    } finally {
      await good.drop();
    }
    const backups = path.join(env.dataDir, 'backups');
    fs.writeFileSync(path.join(backups, 'workspace-2026-01-03T00-00-00-000Z-0000.json'), '{ not json');
    const corrupt = Buffer.from('{ "topics": [ truncated', 'utf-8');
    fs.writeFileSync(workspaceFile(env), corrupt);
    await assert.rejects(bootstrapStorage(env.db.sql, { dataDir: env.dataDir }), (err: unknown) => {
      assert.ok(err instanceof StartupRefusal);
      assert.match(err.message, /npm run db:import -- --replace-all --file/);
      assert.match(err.message, /workspace-preimport-/);
      assert.match(err.message, /workspace-2026-01-01/);
      assert.doesNotMatch(err.message, /2026-01-03/);
      assert.ok(!err.message.includes(env.dataDir));
      return true;
    });
    assert.equal((await counts(env)).topics, 0);
    assert.ok(fs.readFileSync(workspaceFile(env)).equals(corrupt));
    assert.equal(listValidBackups(env.dataDir, 1).length, 1);
  } finally {
    await teardown(env);
  }
});

test('a schema-invalid run refuses startup naming the run and a correlation id', async () => {
  const env = await setup();
  try {
    const doc = JSON.parse(JSON.stringify(createSeedWorkspace())) as Record<string, any>;
    doc.runs[13].format = 'vertical';
    const bytes = writeWorkspace(env, doc);
    await assert.rejects(bootstrapStorage(env.db.sql, { dataDir: env.dataDir }), (err: unknown) => {
      assert.ok(err instanceof StartupRefusal);
      assert.match(err.message, /runs\.13/);
      assert.match(err.message, /Correlation id: [0-9a-f-]{36}/);
      return true;
    });
    assert.equal((await counts(env)).topics, 0);
    assert.ok(fs.readFileSync(workspaceFile(env)).equals(bytes));
  } finally {
    await teardown(env);
  }
});

test('a NUL character rejected by PostgreSQL rolls back everything and names the run', async () => {
  const env = await setup();
  try {
    const doc = JSON.parse(JSON.stringify(createSeedWorkspace())) as Record<string, any>;
    doc.runs[13].stage2.payoffStatement = 'broken\u0000text';
    const bytes = writeWorkspace(env, doc);
    await assert.rejects(bootstrapStorage(env.db.sql, { dataDir: env.dataDir }), (err: unknown) => {
      assert.ok(err instanceof StartupRefusal);
      assert.match(err.message, /run id 13/);
      assert.match(err.message, /Correlation id/);
      return true;
    });
    assert.deepEqual(await counts(env), { topics: 0, pillars: 0, runs: 0 });
    assert.ok(fs.readFileSync(workspaceFile(env)).equals(bytes));
    assert.equal(dirNames(env, 'workspace.migrated-').length, 0);
  } finally {
    await teardown(env);
  }
});

test('a crash between commit and rename finishes the rename on the next boot without writing rows', async () => {
  const env = await setup();
  try {
    const bytes = writeWorkspace(env, createSeedWorkspace());
    await bootstrapStorage(env.db.sql, { dataDir: env.dataDir });
    const [renamed] = dirNames(env, 'workspace.migrated-');
    fs.renameSync(path.join(env.dataDir, renamed), workspaceFile(env));
    const before = (await readSnapshot(env.db.sql)).cursor;
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'already-initialized');
    assert.equal(fs.existsSync(workspaceFile(env)), false);
    const [again] = dirNames(env, 'workspace.migrated-');
    assert.ok(fs.readFileSync(path.join(env.dataDir, again)).equals(bytes));
    assert.equal((await readSnapshot(env.db.sql)).cursor, before);
  } finally {
    await teardown(env);
  }
});

test('a different workspace.json after initialization is set aside as superseded, not loaded', async () => {
  const env = await setup();
  try {
    await bootstrapStorage(env.db.sql, { dataDir: env.dataDir });
    const doc = JSON.parse(JSON.stringify(createSeedWorkspace())) as Record<string, any>;
    doc.topics[0].title = 'Should never be loaded';
    const bytes = writeWorkspace(env, doc);
    const before = (await readSnapshot(env.db.sql)).workspace.topics[0].title;
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'already-initialized');
    assert.equal(fs.existsSync(workspaceFile(env)), false);
    const [superseded] = dirNames(env, 'workspace.superseded-');
    assert.ok(fs.readFileSync(path.join(env.dataDir, superseded)).equals(bytes));
    assert.equal((await readSnapshot(env.db.sql)).workspace.topics[0].title, before);
  } finally {
    await teardown(env);
  }
});

test('admin-settings.json is migrated before the workspace even when the workspace is seeded', async () => {
  const env = await setup();
  try {
    fs.writeFileSync(path.join(env.dataDir, 'admin-settings.json'), JSON.stringify({ providerNote: 'x', encryptedKeys: {} }));
    assert.equal((await bootstrapStorage(env.db.sql, { dataDir: env.dataDir })).outcome, 'seeded');
    const rows = await env.db.sql`select 1 from studio.admin_settings where id = 1`;
    assert.equal(rows.length, 1);
    assert.equal(dirNames(env, 'admin-settings.migrated-').length, 1);
  } finally {
    await teardown(env);
  }
});

test('two concurrent bootstraps perform exactly one migration', async () => {
  const env = await setup();
  try {
    writeWorkspace(env, olderFormat());
    const results = await Promise.all([
      bootstrapStorage(env.db.sql, { dataDir: env.dataDir }),
      bootstrapStorage(env.db.sql, { dataDir: env.dataDir }),
    ]);
    assert.deepEqual(results.map((r) => r.outcome).sort(), ['already-initialized', 'migrated']);
    assert.equal((await counts(env)).topics, 144);
    assert.equal(dirNames(env, 'workspace.migrated-').length, 1);
    assert.equal(dirNames(env, 'workspace.superseded-').length, 0);
    assert.equal(fs.existsSync(workspaceFile(env)), false);
    const exportBytes = serializeWorkspaceExport({ ...(await readSnapshot(env.db.sql)).workspace });
    assert.ok(exportBytes.length > 0);
  } finally {
    await teardown(env);
  }
});

test('stripView is not applied to the migrated view fields (the database never stores them)', async () => {
  const env = await setup();
  try {
    writeWorkspace(env, createSeedWorkspace());
    await bootstrapStorage(env.db.sql, { dataDir: env.dataDir });
    const snap = await readSnapshot(env.db.sql);
    assert.deepEqual(Object.keys(snap.workspace).sort(), Object.keys(stripView(createSeedWorkspace())).sort());
  } finally {
    await teardown(env);
  }
});
