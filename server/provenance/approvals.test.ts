import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase } from '../db/testDb';
import { grantApproval, latestApprovals } from './approvals';

const input = (stage: 'storyboard' | 'voiceover', revision: string) => ({
  topicId: 5, topicCode: '005', stage, revision, artifactVersionId: null, details: {}, principal: null, source: 'user' as const, correlationId: null,
});

test('latestApprovals returns the newest row per stage and history is kept', async () => {
  const db = await createTestDatabase();
  try {
    await grantApproval(db.sql, input('storyboard', 'a'.repeat(64)));
    await grantApproval(db.sql, input('storyboard', 'b'.repeat(64)));
    const latest = await latestApprovals(db.sql, 5);
    assert.equal(latest.storyboard?.revision, 'b'.repeat(64));
    assert.equal(latest.storyboard?.approvedByLabel, 'Service');
    assert.equal(latest.voiceover, null);
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 2);
  } finally { await db.drop(); }
});
