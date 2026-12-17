import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { MIGRATIONS_DIR, assertSchemaCurrent, getSchemaStatus, runMigrations } from './migrate';
import { createTestDatabase, createdTestDatabaseNames, databaseExists, dropTestDatabase } from './testDb';

const EXPECTED_TABLES = [
  'admin_credentials', 'admin_settings', 'id_reservations', 'idempotency_keys', 'pillars', 'publish_receipts',
  'render_artifacts', 'run_feedback_actions', 'run_telemetry', 'runs', 'schema_migrations', 'studio_meta',
  'topics', 'workspace_sections',
];

after(async () => {
  for (const name of createdTestDatabaseNames()) {
    assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
  }
});

function tempMigrationDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-mig-'));
  fs.copyFileSync(path.join(MIGRATIONS_DIR, '0001_initial.sql'), path.join(dir, '0001_initial.sql'));
  return dir;
}

test('createTestDatabase migrates every table and runMigrations is idempotent', async () => {
  const db = await createTestDatabase();
  try {
    assert.match(db.name, /^mustangmation_test_\d{10}_[a-f0-9]{8}$/);
    const rows = await db.sql<{ table_name: string }[]>`select table_name from information_schema.tables where table_schema = 'studio' order by 1`;
    assert.deepEqual(rows.map((r) => r.table_name), EXPECTED_TABLES);
    assert.deepEqual((await runMigrations(db.sql)).applied, []);
    assert.equal((await getSchemaStatus(db.sql)).current, true);
  } finally {
    await db.drop();
  }
  assert.equal(await databaseExists(db.name), false);
});

test('concurrent runMigrations calls apply 0001 exactly once', async () => {
  const db = await createTestDatabase('test', { migrate: false });
  try {
    const results = await Promise.all([runMigrations(db.sql), runMigrations(db.sql)]);
    assert.equal(results.filter((r) => r.applied.includes('0001')).length, 1);
    const rows = await db.sql`select version from studio.schema_migrations where version = '0001'`;
    assert.equal(rows.length, 1);
  } finally {
    await db.drop();
  }
  assert.equal(await databaseExists(db.name), false);
});

test('an edited applied migration is refused with checksum mismatch', async () => {
  const db = await createTestDatabase('test', { migrate: false });
  const dir = tempMigrationDir();
  try {
    await runMigrations(db.sql, { dir });
    fs.appendFileSync(path.join(dir, '0001_initial.sql'), '\n-- edited\n');
    await assert.rejects(runMigrations(db.sql, { dir }), /checksum mismatch/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await db.drop();
  }
  assert.equal(await databaseExists(db.name), false);
});

test('a destructive migration without the header is refused', async () => {
  const db = await createTestDatabase('test', { migrate: false });
  const dir = tempMigrationDir();
  try {
    await runMigrations(db.sql, { dir });
    fs.writeFileSync(path.join(dir, '0002_bad.sql'), 'drop table studio.topics;\n');
    await assert.rejects(runMigrations(db.sql, { dir }), /destructive statement/);
    const rows = await db.sql`select to_regclass('studio.topics')::text as reg`;
    assert.equal(rows[0].reg, 'studio.topics');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await db.drop();
  }
  assert.equal(await databaseExists(db.name), false);
});

test('an unmigrated database reports pending and assertSchemaCurrent points at db:migrate', async () => {
  const db = await createTestDatabase('test', { migrate: false });
  try {
    const status = await getSchemaStatus(db.sql);
    assert.equal(status.initialized, false);
    assert.deepEqual(status.pending, ['0001', '0002']);
    await assert.rejects(assertSchemaCurrent(db.sql), /npm run db:migrate/);
  } finally {
    await db.drop();
  }
  assert.equal(await databaseExists(db.name), false);
});

test('dropTestDatabase refuses non-test names', async () => {
  await assert.rejects(dropTestDatabase('postgres'), /Refusing to drop/);
  await assert.rejects(dropTestDatabase('mustangmation'), /Refusing to drop/);
});
