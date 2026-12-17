import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import postgres from 'postgres';
import { stripView } from '../src/utils/workspaceDiff';
import { parseWorkspacePayload } from '../src/utils/workspaceSchema';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { createTestDatabase, databaseExists, databaseUrlFor, type TestDatabase } from './db/testDb';
import { applyWriteBatch, readSnapshot } from './db/workspaceRepository';
import { pruneScheduledBackups, runScheduledBackup, startBackupScheduler } from './backupScheduler';
import { createSeedWorkspace } from './storage';

async function withDb(run: (db: TestDatabase, dataDir: string) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-backups-'));
  try {
    await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
    await run(db, dataDir);
  } finally {
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

const backupFiles = (dataDir: string): string[] => {
  const dir = path.join(dataDir, 'backups');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};

test('a changed database gets one backup; no change means no file; a write means a new file', async () => {
  await withDb(async (db, dataDir) => {
    const first = await runScheduledBackup(db.sql, dataDir);
    assert.ok(first.written);
    assert.match(first.written!, /^workspace-.*-\d{4}\.json$/);
    const doc = JSON.parse(fs.readFileSync(path.join(dataDir, 'backups', first.written!), 'utf8'));
    assert.equal(parseWorkspacePayload(doc).ok, true);
    const [meta] = await db.sql`select value from studio.studio_meta where key = 'last_backup_cursor'`;
    assert.ok(meta.value.cursor);
    assert.equal((await runScheduledBackup(db.sql, dataDir)).written, null);
    assert.equal(backupFiles(dataDir).length, 1);
    const snap = await readSnapshot(db.sql);
    const topic = snap.workspace.topics.find((t) => t.id === 13)!;
    await applyWriteBatch(db.sql, [{ op: 'update', kind: 'topic', id: 13, baseVersion: 1, changes: [{ field: 'title', base: topic.title, next: 'Changed' }] }]);
    assert.ok((await runScheduledBackup(db.sql, dataDir)).written);
    assert.equal(backupFiles(dataDir).length, 2);
  });
});

test('the scheduled backup completes on a pool with a single connection (DATABASE_POOL_MAX=1)', async () => {
  await withDb(async (db, dataDir) => {
    const single = postgres(databaseUrlFor(db.name), { max: 1, onnotice: () => {} });
    try {
      let timer: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        runScheduledBackup(single, dataDir).then((r) => r.written),
        new Promise<'deadlock'>((resolve) => { timer = setTimeout(() => resolve('deadlock'), 10000); }),
      ]);
      clearTimeout(timer);
      assert.notEqual(outcome, 'deadlock');
      assert.ok(outcome, 'a backup file was written');
      const [{ ok }] = await single<{ ok: number }[]>`select 1 as ok`;
      assert.equal(ok, 1, 'the only connection is free again');
    } finally {
      await single.end({ timeout: 5 });
    }
  });
});

test('pruning keeps the newest scheduled files and spares pre-import and unrelated files', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-prune-'));
  try {
    const dir = path.join(dataDir, 'backups');
    fs.mkdirSync(dir);
    const names = [1, 2, 3, 4].map((n) => `workspace-2026-01-0${n}T00-00-00-000Z-0000.json`);
    for (const name of [...names, 'workspace-preimport-2026-01-01T00-00-00-000Z.json', 'notes.txt']) fs.writeFileSync(path.join(dir, name), '{}');
    const removed = pruneScheduledBackups(dataDir, 2);
    assert.deepEqual(removed, names.slice(0, 2));
    assert.deepEqual(fs.readdirSync(dir).sort(), [...names.slice(2), 'notes.txt', 'workspace-preimport-2026-01-01T00-00-00-000Z.json'].sort());
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('zero interval or limit schedules nothing', async () => {
  const prev = { i: process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS, l: process.env.WORKSPACE_BACKUP_LIMIT };
  try {
    process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS = '0';
    const stop = startBackupScheduler(null as never, '/nonexistent');
    stop();
    process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS = '60';
    process.env.WORKSPACE_BACKUP_LIMIT = '0';
    startBackupScheduler(null as never, '/nonexistent')();
  } finally {
    for (const [key, value] of [['WORKSPACE_BACKUP_INTERVAL_SECONDS', prev.i], ['WORKSPACE_BACKUP_LIMIT', prev.l]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('concurrent scheduled backups write one file', async () => {
  await withDb(async (db, dataDir) => {
    const results = await Promise.all([runScheduledBackup(db.sql, dataDir), runScheduledBackup(db.sql, dataDir)]);
    assert.equal(results.filter((r) => r.written).length, 1);
    assert.equal(backupFiles(dataDir).length, 1);
  });
});
