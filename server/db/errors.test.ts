import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { StorageBusyError, toStorageError } from './errors';
import { createTestDatabase, databaseExists, type TestDatabase } from './testDb';
import { listChangesSince } from './workspaceRepository';

let db: TestDatabase;

before(async () => {
  db = await createTestDatabase();
});
after(async () => {
  await db.drop();
  assert.equal(await databaseExists(db.name), false);
});

async function sqlstateError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected the statement to fail');
}

test('a statement or lock-wait timeout maps to a retryable 503, not a generic 500', async () => {
  const raw = await sqlstateError(() => db.sql.begin(async (tx) => {
    await tx`set local statement_timeout = 50`;
    await tx`select pg_sleep(1)`;
  }));
  assert.equal((raw as { code?: string }).code, '57014');
  const mapped = toStorageError(raw) as StorageBusyError;
  assert.ok(mapped instanceof StorageBusyError);
  assert.equal(mapped.statusCode, 503);
  assert.equal(mapped.retryable, true);
  assert.equal(mapped.code, 'STORAGE_BUSY');
});

test('a serialization failure maps to a retryable 503', async () => {
  const raw = await sqlstateError(() => db.sql`do $$ begin raise exception using errcode = '40001', message = 'simulated'; end $$`);
  assert.ok(toStorageError(raw) instanceof StorageBusyError);
  const deadlock = await sqlstateError(() => db.sql`do $$ begin raise exception using errcode = '40P01', message = 'simulated'; end $$`);
  assert.ok(toStorageError(deadlock) instanceof StorageBusyError);
});

test('a change cursor beyond the bigint range is a 400, not a database error', async () => {
  await assert.rejects(listChangesSince(db.sql, '9999999999999999999'), (err: Error & { statusCode?: number }) => err.statusCode === 400);
  const max = await listChangesSince(db.sql, '9223372036854775807');
  assert.deepEqual(max.changes, []);
});
