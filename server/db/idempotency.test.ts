import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  IDEMPOTENCY_KEY_RE, beginIdempotent, completeIdempotent, extendIdempotentLock, hashRequest, idempotencySettings,
  releaseIdempotent, sweepExpiredIdempotencyKeys, type BeginResult, type IdempotencyLease, type IdempotencyRef,
  type IdempotencySettings,
} from './idempotency';
import { createTestDatabase, databaseExists, type TestDatabase } from './testDb';

const settings: IdempotencySettings = { ttlHours: 24, lockSeconds: 60, maxStoredBytes: 1024 };
let db: TestDatabase;

before(async () => {
  db = await createTestDatabase();
});
after(async () => {
  await db.drop();
  assert.equal(await databaseExists(db.name), false);
});

let counter = 0;
function ref(over: Partial<IdempotencyRef> = {}): IdempotencyRef {
  counter += 1;
  return { scope: 'test|anonymous', key: `key-${counter}-abcdefgh`, requestHash: hashRequest('POST', '/x', { n: counter }), ...over };
}

async function lease(r: IdempotencyRef): Promise<IdempotencyLease> {
  const result = await beginIdempotent(db.sql, r, settings);
  assert.equal(result.state, 'new');
  return { ...r, owner: (result as Extract<BeginResult, { state: 'new' }>).owner };
}

const stateOf = (result: BeginResult): string => result.state;

test('settings clamp env values and key regex matches the DB check', () => {
  assert.deepEqual(idempotencySettings({}), { ttlHours: 24, lockSeconds: 900, maxStoredBytes: 512 * 1024 });
  const clamped = idempotencySettings({ IDEMPOTENCY_KEY_TTL_HOURS: '9999', IDEMPOTENCY_IN_PROGRESS_TIMEOUT_SECONDS: '1', IDEMPOTENCY_MAX_STORED_KB: '1' });
  assert.deepEqual(clamped, { ttlHours: 168, lockSeconds: 30, maxStoredBytes: 16 * 1024 });
  assert.ok(IDEMPOTENCY_KEY_RE.test('abcdefgh') && !IDEMPOTENCY_KEY_RE.test('short') && !IDEMPOTENCY_KEY_RE.test('has space 123'));
  assert.equal(hashRequest('post', '/x', { b: 1, a: 2 }), hashRequest('POST', '/x', { a: 2, b: 1 }));
});

test('new -> complete -> replay, with mismatch for a different hash', async () => {
  const r = ref();
  const l = await lease(r);
  assert.match(l.owner, /^[0-9a-f-]{36}$/);
  const [row] = await db.sql`select state, locked_until > now() as locked from studio.idempotency_keys where key = ${r.key}`;
  assert.equal(row.state, 'in_progress');
  assert.equal(row.locked, true);
  assert.equal(await completeIdempotent(db.sql, l, 200, { ok: true }, settings), true);
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'replay', status: 200, body: { ok: true } });
  assert.deepEqual(await beginIdempotent(db.sql, { ...r, requestHash: hashRequest('POST', '/y', {}) }, settings), { state: 'mismatch' });
});

test('in_progress until the lock lapses, then takeover re-locks', async () => {
  const r = ref();
  await lease(r);
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'in_progress' });
  await db.sql`update studio.idempotency_keys set locked_until = now() - interval '1 second' where key = ${r.key}`;
  assert.equal(stateOf(await beginIdempotent(db.sql, r, settings)), 'new');
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'in_progress' });
});

test('takeover fences the superseded executor out of heartbeat, complete and release', async () => {
  const r = ref();
  const first = await lease(r);
  await db.sql`update studio.idempotency_keys set locked_until = now() - interval '1 second' where key = ${r.key}`;
  const second = await lease(r);
  assert.notEqual(second.owner, first.owner);
  assert.equal(await extendIdempotentLock(db.sql, first, settings), false);
  await releaseIdempotent(db.sql, first);
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'in_progress' }, 'a stale release must not delete the new owner');
  assert.equal(await completeIdempotent(db.sql, first, 200, { from: 'first' }, settings), false);
  assert.equal(await completeIdempotent(db.sql, second, 200, { from: 'second' }, settings), true);
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'replay', status: 200, body: { from: 'second' } });
  assert.equal(await completeIdempotent(db.sql, second, 500, { again: true }, settings), false, 'complete only settles in-progress rows');
});

test('release makes the next begin new', async () => {
  const r = ref();
  const l = await lease(r);
  await releaseIdempotent(db.sql, l);
  assert.equal(stateOf(await beginIdempotent(db.sql, r, settings)), 'new');
});

test('release never deletes a completed row', async () => {
  const r = ref();
  const l = await lease(r);
  await completeIdempotent(db.sql, l, 201, { id: 1 }, settings);
  await releaseIdempotent(db.sql, l);
  assert.equal((await beginIdempotent(db.sql, r, settings)).state, 'replay');
});

test('extendIdempotentLock only extends in-progress rows with a matching hash and owner', async () => {
  const r = ref();
  assert.equal(await extendIdempotentLock(db.sql, { ...r, owner: '00000000-0000-4000-8000-000000000000' }, settings), false);
  const l = await lease(r);
  await db.sql`update studio.idempotency_keys set locked_until = now() + interval '1 second' where key = ${r.key}`;
  assert.equal(await extendIdempotentLock(db.sql, l, settings), true);
  const [row] = await db.sql`select extract(epoch from locked_until - now()) as secs from studio.idempotency_keys where key = ${r.key}`;
  assert.ok(Number(row.secs) > 30);
  assert.equal(await extendIdempotentLock(db.sql, { ...l, requestHash: hashRequest('POST', '/z', 1) }, settings), false);
  await completeIdempotent(db.sql, l, 200, {}, settings);
  const [before] = await db.sql`select locked_until from studio.idempotency_keys where key = ${r.key}`;
  assert.equal(await extendIdempotentLock(db.sql, l, settings), false);
  const [after] = await db.sql`select locked_until from studio.idempotency_keys where key = ${r.key}`;
  assert.equal(String(before.locked_until), String(after.locked_until));
});

test('oversized bodies are stored as not replayable', async () => {
  const r = ref();
  const l = await lease(r);
  await completeIdempotent(db.sql, l, 200, { blob: 'x'.repeat(5000) }, settings);
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'replay_unavailable', status: 200 });
});

test('expired rows are absent for begin and removed by the sweep', async () => {
  const a = ref();
  const la = await lease(a);
  await completeIdempotent(db.sql, la, 200, { v: 1 }, settings);
  await db.sql`update studio.idempotency_keys set expires_at = now() - interval '1 second' where key = ${a.key}`;
  assert.equal(stateOf(await beginIdempotent(db.sql, a, settings)), 'new');

  const b = ref();
  await lease(b);
  await db.sql`update studio.idempotency_keys set expires_at = now() - interval '1 second', locked_until = now() - interval '1 second'
    where key = ${b.key}`;
  const live = ref();
  await lease(live);
  assert.ok((await sweepExpiredIdempotencyKeys(db.sql)) >= 1);
  const rows = await db.sql`select key from studio.idempotency_keys where key in ${db.sql([b.key, live.key])}`;
  assert.deepEqual(rows.map((x) => x.key), [live.key]);
});

test('a live in-progress row past its TTL survives the sweep and begin, and the heartbeat extends its expiry', async () => {
  const r = ref();
  const l = await lease(r);
  await db.sql`update studio.idempotency_keys set expires_at = now() - interval '1 second' where key = ${r.key}`;
  await sweepExpiredIdempotencyKeys(db.sql);
  assert.deepEqual(await beginIdempotent(db.sql, r, settings), { state: 'in_progress' }, 'begin must not discard a live executor');
  assert.equal(await extendIdempotentLock(db.sql, l, settings), true);
  const [row] = await db.sql`select expires_at > now() + interval '23 hours' as fresh from studio.idempotency_keys where key = ${r.key}`;
  assert.equal(row.fresh, true);
});

test('the same key under two scopes is independent', async () => {
  const a = ref({ key: 'shared-key-123' });
  const b = ref({ key: 'shared-key-123', scope: 'other|anonymous' });
  assert.equal(stateOf(await beginIdempotent(db.sql, a, settings)), 'new');
  assert.equal(stateOf(await beginIdempotent(db.sql, b, settings)), 'new');
});

test('20 concurrent begins yield exactly one new', async () => {
  const r = ref();
  const results = await Promise.all(Array.from({ length: 20 }, () => beginIdempotent(db.sql, r, settings)));
  assert.equal(results.filter((x) => x.state === 'new').length, 1);
  assert.equal(results.filter((x) => x.state === 'in_progress').length, 19);
});
