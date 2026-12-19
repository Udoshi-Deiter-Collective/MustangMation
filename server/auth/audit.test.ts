import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createTestUser } from '../testSupport/authHarness';
import { listAudit, listAuditActors, principalToActor, recordAudit } from './audit';

async function withDb(fn: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}

test('recordAudit maps actors', () =>
  withDb(async (db) => {
    const { user } = await createTestUser(db.sql, { role: 'admin', displayName: 'Ada' });
    await recordAudit(db.sql, { action: 'user.created', outcome: 'success', actor: { kind: 'user', userId: user.id, displayName: 'Ada', role: 'admin' }, target: { type: 'user', id: user.id }, correlationId: 'c1' });
    await recordAudit(db.sql, { action: 'mcp.tool_called', outcome: 'info', actor: { kind: 'service' } });
    await recordAudit(db.sql, { action: 'operator.recovery', outcome: 'success', actor: { kind: 'operator' } });
    await recordAudit(db.sql, { action: 'auth.sign_in', outcome: 'failure', actor: { kind: 'anonymous' } });
    await recordAudit(db.sql, { action: 'auth.sign_in', outcome: 'failure', actor: { kind: 'anonymous', label: 'x@y.z' } });
    const rows = await db.sql<{ actor_label: string; actor_role: string | null; correlation_id: string | null }[]>`
      select actor_label, actor_role, correlation_id from studio.audit_events order by id`;
    assert.deepEqual(rows.map((r) => [r.actor_label, r.actor_role]), [['Ada', 'admin'], ['Service', 'service'], ['Operator CLI', 'operator'], ['Unknown', null], ['x@y.z', null]]);
    assert.equal(rows[0].correlation_id, 'c1');
    assert.deepEqual(principalToActor(null), { kind: 'anonymous' });
  }));

test('recordAudit refuses secret-looking details', () =>
  withDb(async (db) => {
    const base = { action: 'credential.saved', outcome: 'success', actor: { kind: 'service' } } as const;
    for (const key of ['value', 'apiSecret', 'Password', 'token', 'ciphertext', 'cookie', 'hash']) {
      await assert.rejects(recordAudit(db.sql, { ...base, details: { [key]: 'x' } }), /secret/);
    }
    await assert.rejects(recordAudit(db.sql, { ...base, details: { note: 'x'.repeat(201) } }), /secret/);
    await recordAudit(db.sql, { ...base, details: { provider: 'elevenlabs', count: 2 } });
  }));

test('listAudit paginates, filters and validates', () =>
  withDb(async (db) => {
    const { user } = await createTestUser(db.sql, { displayName: 'Ada' });
    const actor = { kind: 'user', userId: user.id, displayName: 'Ada', role: 'editor' } as const;
    for (let i = 0; i < 120; i++) await recordAudit(db.sql, { action: 'credential.saved', outcome: 'success', actor });
    await recordAudit(db.sql, { action: 'auth.sign_in', outcome: 'failure', actor: { kind: 'anonymous' } });
    await recordAudit(db.sql, { action: 'auth.sign_in', outcome: 'denied', actor: { kind: 'anonymous' } });
    await recordAudit(db.sql, { action: 'auth.sign_in', outcome: 'success', actor });
    await recordAudit(db.sql, { action: 'operator.recovery', outcome: 'success', actor: { kind: 'operator' } });

    const p1 = await listAudit(db.sql, { group: 'credential_saved' });
    assert.equal(p1.events.length, 50);
    assert.equal(p1.newerCursor, null);
    assert.ok(p1.olderCursor);
    const p2 = await listAudit(db.sql, { group: 'credential_saved', before: p1.olderCursor });
    assert.equal(p2.events.length, 50);
    assert.ok(BigInt(p2.events[0].id) < BigInt(p1.events[49].id));
    assert.ok(p2.newerCursor);
    const back = await listAudit(db.sql, { group: 'credential_saved', after: p2.events[0].id });
    assert.deepEqual(back.events.map((e) => e.id), p1.events.map((e) => e.id));

    const failed = await listAudit(db.sql, { group: 'sign_in_failed' });
    assert.equal(failed.events.length, 2);
    assert.equal((await listAudit(db.sql, { group: 'sign_in' })).events.length, 1);
    const op = await listAudit(db.sql, { userId: 'operator' });
    assert.deepEqual(op.events.map((e) => e.action), ['operator.recovery']);
    assert.equal((await listAudit(db.sql, { userId: user.id, limit: 100 })).events.length, 100);

    // The from/to filters are cast with ::date in the session time zone, so "today" must come from the
    // database too; a UTC date from the client is off by one between local midnight and UTC midnight.
    const [{ today }] = await db.sql<{ today: string }[]>`select current_date::text as today`;
    assert.equal((await listAudit(db.sql, { from: today, to: today, group: 'operator' })).events.length, 1);
    assert.equal((await listAudit(db.sql, { to: '2000-01-01' })).events.length, 0);
    await assert.rejects(listAudit(db.sql, { before: "1; drop" }), (e: { statusCode: number }) => e.statusCode === 400);
    await assert.rejects(listAudit(db.sql, { from: 'yesterday' }), (e: { statusCode: number }) => e.statusCode === 400);
    await assert.rejects(listAudit(db.sql, { userId: "x' or 1=1" }), (e: { statusCode: number }) => e.statusCode === 400);
    // IN-A02: inputs that passed the old shape checks but failed in PostgreSQL (a 500) are now a 400.
    const bad400 = (e: { statusCode: number }) => e.statusCode === 400;
    for (const group of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      await assert.rejects(listAudit(db.sql, { group: group as never }), bad400, group);
    }
    for (const date of ['2026-13-45', '2026-02-30', '0000-00-00']) {
      await assert.rejects(listAudit(db.sql, { from: date }), bad400, date);
      await assert.rejects(listAudit(db.sql, { to: date }), bad400, date);
    }
    await assert.rejects(listAudit(db.sql, { before: '9223372036854775808' }), bad400);
    await assert.rejects(listAudit(db.sql, { after: '9999999999999999999' }), bad400);
    await assert.rejects(listAudit(db.sql, { userId: '-'.repeat(36) }), bad400);
    await listAudit(db.sql, { before: '9223372036854775807', from: '2024-02-29', to: '2026-12-31' });

    const actors = await listAuditActors(db.sql);
    assert.deepEqual(actors.slice(-2).map((a) => a.id), ['operator', 'service']);
  }));
