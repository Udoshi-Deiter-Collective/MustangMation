import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionRun, TopicItem } from '../types/pipeline';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import type { TopicProvenance } from '../types/provenance';
import { briefSearchTarget, productionProgress, productionQueue } from '../campaign/productionQueue';

const blank: TopicItem = {
  id: 1,
  topicCode: '001',
  pillarId: 1,
  title: 'Untitled brief',
  status: 'queued',
  learningPearl: '',
  priority: 1,
};
test('the structural empty topic stays available for editing without entering the production queue', () => {
  const other = { ...blank, id: 2, topicCode: '002' };
  const active = { ...blank, title: 'New launch' };
  assert.deepEqual(productionQueue([blank, other], {}, {}, []), [other]);
  assert.deepEqual(productionQueue([active], {}, {}, []), [active]);
  assert.deepEqual(productionQueue([blank], {}, { 1: { notes: 'Use my reference', files: [] } }, []), [blank]);
  assert.deepEqual(productionQueue([blank], {}, {}, [{ topicId: 1 }]), [blank]);
  assert.deepEqual(productionQueue([blank], { 1: SAMPLE_RUN_TOPIC_13 }, {}, []), [blank]);
  assert.equal(productionQueue([{ ...blank, learningPearl: 'Keep this price' }], {}, {}, []).length, 1);
});
test('resume uses review and file readiness even if all five panels have draft data', () => {
  const p = (r?: ProductionRun) => productionProgress(blank, r, []);
  assert.equal(p().stage, 2);
  const run = {
    ...SAMPLE_RUN_TOPIC_13,
    stage3: { ...SAMPLE_RUN_TOPIC_13.stage3!, verificationStatus: 'draft' as const },
  };
  assert.equal(p(run).stage, 3);
  assert.equal(p(run).count, 2);
  const approved = { ...run, stage3: { ...run.stage3, verificationStatus: 'approved' as const } };
  assert.equal(p(approved).stage, 4);
  assert.equal(p(approved).count, 3);
  assert.equal(productionProgress({ ...blank, status: 'published' }, approved, []).stage, 5);
  assert.equal(p({ ...run, origin: 'external', stage2: undefined, stage3: undefined }).stage, 4);
});

test('search verifies a copied approval for the correct production and falls back to review', () => {
  const pending = { ...SAMPLE_RUN_TOPIC_13, topicId: blank.id };
  const approved: TopicProvenance = {
    topicId: blank.id,
    topicCode: blank.topicCode,
    masterCurrent: null,
    versions: [],
    revisions: null,
    narration: { activeVoiceoverVersionId: null, legacy: false, current: false, changedScenes: [] },
    chain: [
      {
        stage: 'storyboard',
        state: 'approved',
        approvedAt: '2026-12-11',
        legacy: true,
        currentRevision: 'A',
        approvedRevision: 'A',
        approvedBy: null,
        canApprove: false,
        blockedReason: null,
      },
    ],
  };
  const other = { ...approved, topicId: 2 };
  const target = briefSearchTarget(blank, pending, [], other);
  assert.equal(target.stage, 3);
  assert.ok(target.verify);
  assert.equal(target.verify.stageFor(null), 3);
  assert.equal(target.verify.stageFor(other), 3);
  assert.equal(
    target.verify.stageFor({ ...approved, chain: [{ ...approved.chain[0], state: 'needs_reapproval' }] }),
    3,
  );
  assert.equal(target.verify.stageFor(approved), 4);
  const open = briefSearchTarget(blank, pending, [], approved);
  assert.equal(open.stage, 4);
  assert.equal(open.verify, undefined);
  for (const simple of [
    briefSearchTarget(blank, undefined, []),
    briefSearchTarget(blank, { ...pending, origin: 'external', stage3: undefined }, []),
    briefSearchTarget({ ...blank, status: 'published' }, pending, []),
    briefSearchTarget(blank, { ...pending, stage3: { ...pending.stage3!, verificationStatus: 'draft' } }, []),
  ])
    assert.equal(simple.verify, undefined);
});
