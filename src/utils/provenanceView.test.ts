import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalNode, ArtifactVersionView } from '../types/provenance';
import type { ProductionRun } from '../types/pipeline';
import {
  builtFromLine,
  builtFromTitle,
  createResponseOrder,
  nodeBadge,
  nodeMeta,
  provenanceForTopic,
  deleteBlockedReason,
  purgedText,
  versionBadges, claimsDecisionLine, claimsWarningCount } from './provenanceView';

function node(over: Partial<ApprovalNode>): ApprovalNode {
  return {
    stage: 'storyboard', state: 'not_approved', currentRevision: null, approvedRevision: null, approvedBy: null,
    approvedAt: null, legacy: false, canApprove: true, blockedReason: null, ...over,
  };
}

function version(over: Partial<ArtifactVersionView>): ArtifactVersionView {
  return {
    id: 1, kind: 'master', sceneNumber: null, version: 1, filename: 'a.mp4', downloadUrl: '/x', status: 'active', legacy: false,
    published: false, passedQa: true, createdAt: '2026-12-17T00:00:00Z', createdBy: 'Ana', jobId: null, fingerprint: null,
    storyboardRevision: null, voiceoverRevision: null, captionRevision: null, visualRevision: null, provider: null, model: null,
    supersededAt: null, purgedAt: null, ...over,
  };
}

test('nodeBadge', () => {
  assert.deepEqual(nodeBadge(node({ state: 'approved' })), { label: 'Approved', tone: 'success' });
  assert.deepEqual(nodeBadge(node({ state: 'needs_reapproval' })), { label: 'Needs re-approval', tone: 'warning' });
  assert.deepEqual(nodeBadge(node({ state: 'not_approved' })), { label: 'Not approved', tone: 'neutral' });
});

test('nodeMeta', () => {
  assert.equal(
    nodeMeta(node({ state: 'approved', approvedBy: { userId: 'u', label: 'Ana' }, approvedAt: '2026-12-17T15:04:00Z', approvedRevision: 'ab12cd34ef56' })),
    'Approved by Ana · Dec 17, 2026, 3:04 PM · revision ab12cd34',
  );
  assert.equal(nodeMeta(node({ state: 'approved', legacy: true })), 'Approved before approvals were tracked');
  assert.equal(nodeMeta(node({ state: 'not_approved' })), null);
});

test('versionBadges', () => {
  assert.deepEqual(versionBadges(version({})), [{ label: 'Current', tone: 'info' }]);
  assert.deepEqual(versionBadges(version({ published: true })), [{ label: 'Current', tone: 'info' }, { label: 'Published', tone: 'brand' }]);
  assert.deepEqual(versionBadges(version({ status: 'superseded' })), [{ label: 'Superseded', tone: 'neutral' }]);
  assert.deepEqual(versionBadges(version({ status: 'failed' })), [{ label: 'Failed QA', tone: 'error' }]);
  assert.ok(versionBadges(version({ legacy: true })).some((b) => b.label === 'Legacy, provenance unknown'));
  assert.ok(versionBadges(version({ status: 'purged', purgedAt: '2026-12-17T00:00:00Z' })).some((b) => b.label === 'Removed'));
});

test('builtFrom', () => {
  const v = version({ storyboardRevision: 'ab12cd34ee', voiceoverRevision: '9f00aa11bb', captionRevision: '77aa0011cc', jobId: 'job-1', fingerprint: 'fp' });
  assert.equal(builtFromLine(v), 'Storyboard ab12cd34 · Voiceover 9f00aa11 · Captions 77aa0011');
  assert.equal(builtFromLine(version({ voiceoverRevision: '9f00aa11bb' })), 'Voiceover 9f00aa11');
  assert.equal(builtFromLine(version({})), null);
  assert.equal(builtFromTitle(v, 'storyboard'), 'Storyboard revision ab12cd34ee · job job-1 · fingerprint fp');
  assert.equal(builtFromTitle(version({ voiceoverRevision: 'zz' }), 'voiceover'), 'Voiceover revision zz');
});

test('misc copy', () => {
  assert.equal(purgedText('2026-12-17T00:00:00Z'), 'This version was removed by the retention policy on Dec 17, 2026.');
  assert.equal(purgedText('2026-12-17T00:00:00Z', 'Ed'), 'This version was deleted by Ed on Dec 17, 2026.');
  const made = { createdAt: '2026-12-01T00:00:00Z', supersededAt: null };
  assert.equal(deleteBlockedReason({ ...made, status: 'active', published: false }, false), null);
  assert.equal(deleteBlockedReason({ ...made, status: 'superseded', published: false }, true), null);
  assert.match(deleteBlockedReason({ ...made, status: 'active', published: false }, true) ?? '', /Published/);
  assert.match(deleteBlockedReason({ ...made, status: 'superseded', published: true }, false) ?? '', /Published/);
  assert.match(deleteBlockedReason({ ...made, status: 'pending', published: false }, false) ?? '', /being made/);
  // Marked published by hand on Dec 5: the version current then is protected even after it is replaced; a later one is not.
  const run = { stage5: { publishedAt: '2026-12-05T00:00:00Z' } } as ProductionRun;
  assert.match(deleteBlockedReason({ status: 'superseded', published: false, createdAt: '2026-12-01T00:00:00Z', supersededAt: '2026-12-09T00:00:00Z' }, false, run) ?? '', /Published/);
  assert.equal(deleteBlockedReason({ status: 'superseded', published: false, createdAt: '2026-12-01T00:00:00Z', supersededAt: '2026-12-03T00:00:00Z' }, false, run), null);
  assert.equal(deleteBlockedReason({ status: 'active', published: false, createdAt: '2026-12-09T00:00:00Z', supersededAt: null }, false, run), null);
  // Posted from the studio on Dec 5: a newer render that never went out can still be deleted.
  const posted = { stage5: { receipts: [{ status: 'published', publishedAt: '2026-12-05T00:00:00Z' }] } } as unknown as ProductionRun;
  assert.equal(deleteBlockedReason({ status: 'active', published: false, createdAt: '2026-12-09T00:00:00Z', supersededAt: null }, true, posted), null);
});

test('provenanceForTopic never stands in another topic (P3 WR-03)', () => {
  const p = { topicId: 13 };
  assert.equal(provenanceForTopic(p, 13), p);
  assert.equal(provenanceForTopic(p, 14), null);
  assert.equal(provenanceForTopic(p, null), null);
  assert.equal(provenanceForTopic(null, 13), null);
});

test('createResponseOrder drops a response that started before one already applied (P3 WR-03)', () => {
  const order = createResponseOrder();
  const fetchTicket = order.start();
  const approveTicket = order.start();
  assert.equal(order.accept(approveTicket), true);
  // The fetch that was in flight when the approval landed must not revert it.
  assert.equal(order.accept(fetchTicket), false);
  const later = order.start();
  assert.equal(order.accept(later), true);
  assert.equal(order.accept(later), true);
});

test('claims check copy names the count, the person and the time', () => {
  assert.equal(claimsWarningCount(1), '1 claim warning');
  assert.equal(claimsWarningCount(3), '3 claim warnings');
  assert.equal(claimsDecisionLine({ kind: 'skipped', byLabel: 'Ana', at: '2026-12-24T15:05:00.000Z' }), 'Skipped by Ana · Dec 24, 2026, 3:05 PM');
  assert.equal(claimsDecisionLine({ kind: 'reviewed', byLabel: 'Ana', at: 'bad' }), 'Reviewed by Ana');
});
