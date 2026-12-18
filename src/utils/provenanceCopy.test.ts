import assert from 'node:assert/strict';
import test from 'node:test';
import { formatChangedScenes, narrationStaleMessage, reapprovalReasonText, selectiveInvalidationSummary } from './provenanceCopy';

test('formatChangedScenes', () => {
  assert.equal(formatChangedScenes([2]), 'scene 2');
  assert.equal(formatChangedScenes([5, 2]), 'scenes 2 and 5');
  assert.equal(formatChangedScenes([2, 5, 7]), 'scenes 2, 5 and 7');
  assert.equal(formatChangedScenes([2, 5, 7, 9, 11, 12]), 'scenes 2, 5, 7 and 3 more');
  assert.equal(formatChangedScenes([]), 'the narration');
  assert.equal(formatChangedScenes([2, 2, 5]), 'scenes 2 and 5');
});

test('narrationStaleMessage', () => {
  assert.equal(narrationStaleMessage([2, 5]), 'Narration is out of date — scenes 2 and 5 changed.');
});

test('reapprovalReasonText', () => {
  const ctx = { stage: 'voiceover' as const, approvedBy: 'Ana', approvedAt: '2026-12-17T10:00:00Z' };
  assert.equal(reapprovalReasonText({ kind: 'narration_changed', scenes: [2, 5] }, ctx),
    'Narration changed in scenes 2 and 5 after Ana approved the voiceover on Dec 17, 2026.');
  assert.equal(reapprovalReasonText({ kind: 'narration_changed', scenes: [2, 5] }, { ...ctx, approvedBy: null }),
    'Narration changed in scenes 2 and 5 after the voiceover was approved.');
  const m = { stage: 'master' as const, approvedBy: null, approvedAt: null };
  assert.equal(reapprovalReasonText({ kind: 'captions_changed' }, m), 'Captions changed after the master was approved.');
  assert.equal(reapprovalReasonText({ kind: 'visuals_changed' }, m), 'Visuals changed after the master was approved.');
  assert.equal(reapprovalReasonText({ kind: 'storyboard_changed' }, m), 'Storyboard was edited after approval; the voiceover and master depend on it.');
  assert.equal(reapprovalReasonText({ kind: 'voiceover_replaced' }, m), 'A new voiceover replaced the one the master was approved with.');
  assert.equal(reapprovalReasonText({ kind: 'master_replaced' }, m), 'A new master replaced the approved one.');
  const c = { stage: 'claims' as const, approvedBy: 'Ana', approvedAt: '2026-12-17T10:00:00Z' };
  assert.equal(reapprovalReasonText({ kind: 'claims_changed', parts: ['script', 'labels'] }, c), 'Script text changed after Ana signed off the claims on Dec 17, 2026.');
  assert.equal(reapprovalReasonText({ kind: 'claims_changed', parts: ['research'] }, c), 'Research sources changed after Ana signed off the claims on Dec 17, 2026.');
  assert.equal(reapprovalReasonText({ kind: 'claims_changed', parts: ['package'] }, { ...c, approvedBy: null }), 'Publish copy changed after the claims were signed off.');
  assert.equal(reapprovalReasonText({ kind: 'claims_changed', parts: [] }, c), 'Claim content changed after Ana signed off the claims on Dec 17, 2026.');
});

test('selectiveInvalidationSummary', () => {
  assert.equal(selectiveInvalidationSummary(['voiceover', 'master'], 'narration'),
    'Narration changed. The voiceover and master need re-approval. The storyboard approval still stands.');
  assert.equal(selectiveInvalidationSummary(['master'], 'captions'), 'Captions changed. Only the master needs re-approval.');
});
