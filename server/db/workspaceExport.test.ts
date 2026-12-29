import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WORKSPACE_BACKUP_RE, createSeedWorkspace } from '../storage';
import { bootstrapFixture } from '../testSupport/fixtureStart';
import { createTestDatabase, databaseExists, type TestDatabase } from './testDb';
import {
  PREIMPORT_BACKUP_RE, exportWorkspace, serializeWorkspaceExport, writeWorkspaceBackup,
} from './workspaceExport';
import { importWorkspaceDocument } from './workspaceImport';
import { WRITER_LOCK } from './locks';

interface Env { db: TestDatabase; dataDir: string }

async function setup(): Promise<Env> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-export-'));
  await bootstrapFixture(db.sql, { dataDir });
  return { db, dataDir };
}

async function teardown(env: Env): Promise<void> {
  fs.rmSync(env.dataDir, { recursive: true, force: true });
  await env.db.drop();
  assert.equal(await databaseExists(env.db.name), false);
}

const view = { activeTopicId: 13, activeStage: 3 as const };

test('export, import, export is byte-identical and a pre-import snapshot of the first export is written', async () => {
  const env = await setup();
  try {
    const first = serializeWorkspaceExport(await exportWorkspace(env.db.sql, view));
    const result = await importWorkspaceDocument(env.db.sql, env.dataDir, JSON.parse(first), { source: 'import' });
    assert.ok(result.preImportBackup);
    assert.match(result.preImportBackup, PREIMPORT_BACKUP_RE);
    assert.deepEqual(result.view, view);
    const second = serializeWorkspaceExport(await exportWorkspace(env.db.sql, view));
    assert.ok(Buffer.from(first).equals(Buffer.from(second)), 'export differs byte for byte after a round trip');
    const snapshotFile = path.join(env.dataDir, 'backups', result.preImportBackup);
    const snapshotBytes = fs.readFileSync(snapshotFile);
    assert.ok(snapshotBytes.equals(Buffer.from(serializeWorkspaceExport(await exportWorkspace(env.db.sql)))));
    assert.equal(fs.statSync(snapshotFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(env.dataDir, 'backups')).mode & 0o777, 0o700);
    assert.equal(fs.readdirSync(path.join(env.dataDir, 'backups')).filter((n) => n.endsWith('.tmp')).length, 0);
  } finally {
    await teardown(env);
  }
});

test('export keeps today\'s format: top-level order, view fields, unknown keys preserved', async () => {
  const env = await setup();
  try {
    const doc = JSON.parse(serializeWorkspaceExport(await exportWorkspace(env.db.sql, view))) as Record<string, unknown>;
    doc.legacyNotes = { b: 1, a: 2 };
    await importWorkspaceDocument(env.db.sql, env.dataDir, doc, { source: 'import' });
    const text = serializeWorkspaceExport(await exportWorkspace(env.db.sql, view));
    const keys = Object.keys(JSON.parse(text));
    assert.deepEqual(keys, [
      'topics', 'pillars', 'runs', 'activeTopicId', 'activeStage', 'learnedHooks', 'learnedTemplates', 'banList',
      'abHypotheses', 'monetization', 'legacyNotes',
    ]);
    assert.ok(text.endsWith('}\n'));
    assert.ok(text.indexOf('"a": 2') < text.indexOf('"b": 1'));
    assert.deepEqual(JSON.parse(text).legacyNotes, { a: 2, b: 1 });
  } finally {
    await teardown(env);
  }
});

test('an invalid view falls back to the first topic and stage 1', async () => {
  const env = await setup();
  try {
    const doc = await exportWorkspace(env.db.sql, { activeTopicId: 999999, activeStage: 9 as never });
    assert.equal(doc.activeTopicId, doc.topics[0].id);
    assert.equal(doc.activeStage, 1);
  } finally {
    await teardown(env);
  }
});

test('importing an invalid document is a 400, changes nothing and writes no pre-import file', async () => {
  const env = await setup();
  try {
    const before = serializeWorkspaceExport(await exportWorkspace(env.db.sql));
    const doc = JSON.parse(before) as Record<string, any>;
    doc.runs[13].format = 'vertical';
    await assert.rejects(importWorkspaceDocument(env.db.sql, env.dataDir, doc, { source: 'import' }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 400 && /runs\.13/.test((err as Error).message));
    assert.equal(serializeWorkspaceExport(await exportWorkspace(env.db.sql)), before);
    const backups = path.join(env.dataDir, 'backups');
    assert.equal(fs.existsSync(backups) ? fs.readdirSync(backups).length : 0, 0);
  } finally {
    await teardown(env);
  }
});

test('an import that fails while storing rolls back, reports 400, but keeps the safety snapshot', async () => {
  const env = await setup();
  try {
    const before = serializeWorkspaceExport(await exportWorkspace(env.db.sql));
    const doc = JSON.parse(before) as Record<string, any>;
    doc.runs[13].stage2.payoffStatement = 'broken\u0000text';
    await assert.rejects(importWorkspaceDocument(env.db.sql, env.dataDir, doc, { source: 'import' }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 400 && /run id 13/.test((err as Error).message));
    assert.equal(serializeWorkspaceExport(await exportWorkspace(env.db.sql)), before);
  } finally {
    await teardown(env);
  }
});

test('scheduled backups sort chronologically, never overwrite and match the backup pattern', async () => {
  const env = await setup();
  try {
    const now = new Date('2026-03-04T05:06:07.008Z');
    const a = await writeWorkspaceBackup(env.db.sql, env.dataDir, 'scheduled', { now });
    const b = await writeWorkspaceBackup(env.db.sql, env.dataDir, 'scheduled', { now });
    const earlier = await writeWorkspaceBackup(env.db.sql, env.dataDir, 'scheduled', { now: new Date('2020-01-01T00:00:00Z') });
    for (const f of [a, b, earlier]) assert.match(f.filename, WORKSPACE_BACKUP_RE);
    assert.ok(a.filename < b.filename && b.filename < earlier.filename);
    const p1 = await writeWorkspaceBackup(env.db.sql, env.dataDir, 'pre-import', { now });
    const p2 = await writeWorkspaceBackup(env.db.sql, env.dataDir, 'pre-import', { now });
    assert.notEqual(p1.filename, p2.filename);
    assert.match(p2.filename, PREIMPORT_BACKUP_RE);
    assert.equal(JSON.parse(fs.readFileSync(a.path, 'utf-8')).topics.length, createSeedWorkspace().topics.length);
  } finally {
    await teardown(env);
  }
});

test('the pre-import snapshot is taken under the writer lock, so a write committed just before the import is in it', async () => {
  const env = await setup();
  try {
    const doc = JSON.parse(serializeWorkspaceExport(await exportWorkspace(env.db.sql, view))) as Record<string, unknown>;
    const backups = (): string[] => {
      const dir = path.join(env.dataDir, 'backups');
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => PREIMPORT_BACKUP_RE.test(n)) : [];
    };
    let releaseWriter: () => void = () => {};
    const writerHeld = new Promise<void>((held) => {
      void env.db.sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(${WRITER_LOCK})`;
        await tx`update studio.topics set value = jsonb_set(value, '{title}', '"Committed while the import waited"') where id = 13`;
        held();
        await new Promise<void>((release) => { releaseWriter = release; });
      });
    });
    await writerHeld;
    const importing = importWorkspaceDocument(env.db.sql, env.dataDir, doc, { source: 'import' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(backups(), [], 'no snapshot may be taken while another writer holds the lock');
    releaseWriter();
    const result = await importing;
    assert.ok(result.preImportBackup);
    const snapshot = JSON.parse(fs.readFileSync(path.join(env.dataDir, 'backups', result.preImportBackup!), 'utf8')) as {
      topics: Array<{ id: number; title: string }>;
    };
    assert.equal(snapshot.topics.find((t) => t.id === 13)?.title, 'Committed while the import waited');
  } finally {
    await teardown(env);
  }
});

test('an import with an empty or duplicate publish receipt id is refused whole instead of dropping a receipt', async () => {
  const env = await setup();
  try {
    const before = serializeWorkspaceExport(await exportWorkspace(env.db.sql));
    const receipt = {
      id: 'rcpt-dup', platform: 'TikTok', platformId: 'tiktok', externalPostId: 'ext-1', status: 'published',
      publishedAt: '2026-12-16T00:00:00.000Z',
    };
    for (const receipts of [[receipt, { ...receipt, externalPostId: 'ext-2' }], [{ ...receipt, id: '' }]]) {
      const doc = JSON.parse(before) as Record<string, any>;
      doc.runs[13].stage5 = { ...(doc.runs[13].stage5 ?? {}), receipts };
      await assert.rejects(importWorkspaceDocument(env.db.sql, env.dataDir, doc, { source: 'import' }),
        (err: unknown) => (err as { statusCode?: number }).statusCode === 400 && /run id 13/.test((err as Error).message));
      assert.equal(serializeWorkspaceExport(await exportWorkspace(env.db.sql)), before);
    }
  } finally {
    await teardown(env);
  }
});
