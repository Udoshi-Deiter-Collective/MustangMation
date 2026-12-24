import assert from 'node:assert/strict';
import test from 'node:test';
import { SERVICE_PRINCIPAL, type Principal } from '../auth/context';
import { createTestDatabase } from '../db/testDb';
import { createTestUser, principalFor } from '../testSupport/authHarness';
import { grantApproval, latestApprovals } from './approvals';

const input = (revision: string, principal: Principal | null) => ({
  topicId: 5, topicCode: '005', stage: 'storyboard' as const, revision, artifactVersionId: null, details: {}, principal, source: 'user' as const, correlationId: null,
});

test('latestApprovals returns the newest row per stage and history is kept', async () => {
  const db = await createTestDatabase();
  try {
    const { user } = await createTestUser(db.sql, { role: 'editor' });
    const principal = principalFor(user);
    await grantApproval(db.sql, input('a'.repeat(64), principal));
    await grantApproval(db.sql, input('b'.repeat(64), principal));
    const latest = await latestApprovals(db.sql, 5);
    assert.equal(latest.storyboard?.revision, 'b'.repeat(64));
    assert.equal(latest.storyboard?.approvedBy, user.id);
    assert.equal(latest.storyboard?.approvedByLabel, principal.displayName);
    assert.deepEqual(Object.keys(latest), ['storyboard']);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 2);
  } finally { await db.drop(); }
});

test('an approval with no person behind it is refused and writes nothing (P2 CR-01)', async () => {
  const db = await createTestDatabase();
  try {
    for (const principal of [null, SERVICE_PRINCIPAL]) {
      await assert.rejects(
        () => grantApproval(db.sql, input('c'.repeat(64), principal)),
        (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 403 && err.code === 'APPROVER_REQUIRED',
      );
    }
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 0);
  } finally { await db.drop(); }
});
