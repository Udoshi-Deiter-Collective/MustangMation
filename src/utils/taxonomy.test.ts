import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTENT_PILLARS, createInitialTopics } from '../data/topics';
import {
  DEFAULT_BAN_LIST,
  INITIAL_AB_HYPOTHESES,
  INITIAL_LEARNED_HOOKS,
  INITIAL_LEARNED_TEMPLATES,
  INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from '../data/sampleRun';
import type { PipelineWorkspaceState } from '../types/pipeline';
import { getNextQueuedTopic } from './feedbackEngine';
import {
  addPillar,
  addTopic,
  archivePillar,
  archiveTopics,
  deletePillar,
  deleteTopics,
  getSuggestedPillarCode,
  moveTopicsToPillar,
  restorePillar,
  restoreTopics,
  updatePillar,
  updateTopic,
} from './taxonomy';
import { parseWorkspacePayload } from './workspaceSchema';

function makeWorkspace(): PipelineWorkspaceState {
  return {
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS.map((p) => ({ ...p })),
    runs: { 13: SAMPLE_RUN_TOPIC_13 },
    activeTopicId: 13,
    activeStage: 1,
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  };
}

function assertValidWorkspace(workspace: PipelineWorkspaceState, label: string) {
  const checked = parseWorkspacePayload(workspace);
  assert.equal(
    checked.ok,
    true,
    `${label}: workspace failed schema validation: ${checked.ok ? '' : checked.problems.join('; ')}`,
  );
}

test('addPillar and updatePillar validate uniqueness, auto-suggest codes, and produce valid workspaces', () => {
  const base = makeWorkspace();
  assert.equal(getSuggestedPillarCode(base.pillars), '13');

  const added = addPillar(base, { name: '  Student Loans & Grants  ', weight: 1.35 });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal(added.pillar.id, 13);
  assert.equal(added.pillar.code, '13');
  assert.equal(added.pillar.name, 'Student Loans & Grants');
  assert.equal(added.pillar.weight, 1.35);
  assertValidWorkspace(added.workspace, 'after addPillar');

  // Duplicate code & name rejected case-insensitively
  const dupCode = addPillar(added.workspace, { code: '13', name: 'Unique Name' });
  assert.equal(dupCode.ok, false);
  const dupName = addPillar(added.workspace, { code: '14', name: 'student loans & grants' });
  assert.equal(dupName.ok, false);

  const edited = updatePillar(added.workspace, 13, {
    code: '13A',
    name: 'Education Finance & Grants',
    weight: 1.5,
  });
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.equal(edited.pillar.code, '13A');
  assert.equal(edited.pillar.name, 'Education Finance & Grants');
  assert.equal(edited.pillar.weight, 1.5);
  assertValidWorkspace(edited.workspace, 'after updatePillar');
});

test('archivePillar supports archiving topics together or reassigning active topics, and restorePillar recovers cleanly', () => {
  const base = makeWorkspace();

  // Archive Pillar 2 (which owns activeTopicId 13) along with its active topics
  const archived = archivePillar(base, 2, {
    mode: 'archive-topics',
    now: '2026-12-16T20:00:00.000Z',
  });
  assert.equal(archived.ok, true);
  if (!archived.ok) return;
  assert.equal(archived.affectedTopicCount, 12);
  const p2 = archived.workspace.pillars.find((p) => p.id === 2)!;
  assert.equal(p2.archived, true);
  assert.equal(p2.archivedAt, '2026-12-16T20:00:00.000Z');
  // Topic 13 preserves its published status and run while archived, and activeTopicId moves to an active topic
  const t13 = archived.workspace.topics.find((t) => t.id === 13)!;
  assert.equal(t13.archived, true);
  assert.equal(t13.status, 'published');
  assert.ok(archived.workspace.runs[13]);
  assert.notEqual(archived.workspace.activeTopicId, 13);
  assert.equal(
    archived.workspace.topics.find((t) => t.id === archived.workspace.activeTopicId)?.archived,
    undefined,
  );
  assertValidWorkspace(archived.workspace, 'after archivePillar archive-topics');

  // Restore Pillar 2 and its topics
  const restored = restorePillar(archived.workspace, 2, { restoreTopics: true });
  assert.equal(restored.ok, true);
  if (!restored.ok) return;
  assert.equal(restored.restoredTopicCount, 12);
  assert.equal(restored.workspace.pillars.find((p) => p.id === 2)?.archived, undefined);
  assert.equal(restored.workspace.topics.find((t) => t.id === 13)?.archived, undefined);
  assert.equal(restored.workspace.topics.find((t) => t.id === 13)?.status, 'published');
  assertValidWorkspace(restored.workspace, 'after restorePillar');

  // Archive Pillar 1 while reassigning its active topics to Pillar 2
  const reassigned = archivePillar(restored.workspace, 1, {
    mode: 'reassign-topics',
    reassignToPillarId: 2,
  });
  assert.equal(reassigned.ok, true);
  if (!reassigned.ok) return;
  assert.equal(reassigned.affectedTopicCount, 12);
  assert.equal(reassigned.workspace.topics.filter((t) => t.pillarId === 1).length, 0);
  assert.equal(reassigned.workspace.topics.filter((t) => t.pillarId === 2).length, 24);
  assertValidWorkspace(reassigned.workspace, 'after archivePillar reassign-topics');
});

test('deletePillar enforces guardrails, safely reassigns topics, or cascades deletion including runs', () => {
  const base = makeWorkspace();

  // Reassign Pillar 2 topics to Pillar 1 and delete Pillar 2 (preserving Topic 13 run)
  const reassigned = deletePillar(base, 2, {
    mode: 'reassign-topics',
    reassignToPillarId: 1,
  });
  assert.equal(reassigned.ok, true);
  if (!reassigned.ok) return;
  assert.equal(reassigned.reassignedCount, 12);
  assert.equal(reassigned.deletedTopics.length, 0);
  assert.equal(reassigned.workspace.pillars.some((p) => p.id === 2), false);
  assert.equal(reassigned.workspace.topics.find((t) => t.id === 13)?.pillarId, 1);
  assert.ok(reassigned.workspace.runs[13]);
  assertValidWorkspace(reassigned.workspace, 'after deletePillar reassign-topics');

  // Cascade delete Pillar 2 and all its topics from fresh workspace
  const cascaded = deletePillar(base, 2, { mode: 'delete-topics' });
  assert.equal(cascaded.ok, true);
  if (!cascaded.ok) return;
  assert.equal(cascaded.deletedTopics.length, 12);
  assert.equal(cascaded.workspace.topics.length, 132);
  assert.equal(cascaded.workspace.runs[13], undefined, 'deleted topic run must be cleaned up');
  assert.notEqual(cascaded.workspace.activeTopicId, 13);
  assertValidWorkspace(cascaded.workspace, 'after deletePillar delete-topics');

  // Cannot delete the last remaining pillar or leave zero topics
  const singlePillarWorkspace: PipelineWorkspaceState = {
    ...base,
    pillars: [base.pillars[0]],
    topics: base.topics.filter((t) => t.pillarId === 1),
    runs: {},
    activeTopicId: 1,
  };
  assert.equal(deletePillar(singlePillarWorkspace, 1, { mode: 'delete-topics' }).ok, false);

  const twoPillarsOnePopulated: PipelineWorkspaceState = {
    ...base,
    pillars: [base.pillars[0], base.pillars[1]],
    topics: base.topics.filter((t) => t.pillarId === 1),
    runs: {},
    activeTopicId: 1,
  };
  const wouldEmpty = deletePillar(twoPillarsOnePopulated, 1, { mode: 'delete-topics' });
  assert.equal(wouldEmpty.ok, false);
});

test('addTopic, updateTopic, moveTopicsToPillar, archiveTopics, restoreTopics, and deleteTopics work end-to-end', () => {
  const base = makeWorkspace();

  // Add topic at top of queue
  const createdTop = addTopic(base, {
    pillarId: 3,
    title: 'Treasury Bills vs HYSA',
    learningPearl: 'State-tax exemption can make T-bills beat higher headline savings APYs.',
    placement: 'top',
  });
  assert.equal(createdTop.ok, true);
  if (!createdTop.ok) return;
  assert.equal(createdTop.topic.id, 145);
  assert.equal(createdTop.topic.topicCode, '145');
  assert.equal(createdTop.topic.priority, 1);
  assert.equal(getNextQueuedTopic(createdTop.workspace.topics)?.id, 145);
  assertValidWorkspace(createdTop.workspace, 'after addTopic top');

  // Update topic and move it to Pillar 4
  const edited = updateTopic(createdTop.workspace, 145, {
    title: 'T-Bills vs HYSA Tax Math',
    pillarId: 4,
    status: 'scripting',
  });
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.equal(edited.topic.pillarId, 4);
  assert.equal(edited.topic.status, 'scripting');

  // Archive Topic 145 and Topic 1
  const archived = archiveTopics(edited.workspace, [145, 1]);
  assert.equal(archived.ok, true);
  if (!archived.ok) return;
  assert.equal(archived.archivedCount, 2);
  assert.equal(archived.workspace.topics.find((t) => t.id === 145)?.status, 'scripting');
  assert.equal(getNextQueuedTopic(archived.workspace.topics)?.id, 2);
  assertValidWorkspace(archived.workspace, 'after archiveTopics');

  // Archive Pillar 4 then attempt to restore Topic 145 without handling parent pillar
  const p4Archived = archivePillar(archived.workspace, 4, { mode: 'archive-topics' });
  assert.equal(p4Archived.ok, true);
  if (!p4Archived.ok) return;

  const blockedRestore = restoreTopics(p4Archived.workspace, [145]);
  assert.equal(blockedRestore.ok, false);

  // Restore Topic 145 by restoring its parent pillar too
  const restoredWithParent = restoreTopics(p4Archived.workspace, [145], {
    restoreParentPillars: true,
  });
  assert.equal(restoredWithParent.ok, true);
  if (!restoredWithParent.ok) return;
  assert.deepEqual(restoredWithParent.restoredPillarIds, [4]);
  assert.equal(restoredWithParent.workspace.pillars.find((p) => p.id === 4)?.archived, undefined);
  assert.equal(restoredWithParent.workspace.topics.find((t) => t.id === 145)?.archived, undefined);
  assertValidWorkspace(restoredWithParent.workspace, 'after restoreTopics with parent');

  // Bulk move topics
  const moved = moveTopicsToPillar(restoredWithParent.workspace, [145, 2], 5);
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  assert.equal(moved.movedCount, 2);
  assert.equal(moved.workspace.topics.find((t) => t.id === 145)?.pillarId, 5);

  // Delete Topic 13 (with run) and Topic 145
  const deleted = deleteTopics(moved.workspace, [13, 145]);
  assert.equal(deleted.ok, true);
  if (!deleted.ok) return;
  assert.equal(deleted.deletedTopics.length, 2);
  assert.equal(deleted.workspace.runs[13], undefined);
  assert.equal(deleted.workspace.topics.some((t) => t.id === 13 || t.id === 145), false);
  assertValidWorkspace(deleted.workspace, 'after deleteTopics');

  // Deleting every remaining topic is blocked
  const deleteAll = deleteTopics(
    deleted.workspace,
    deleted.workspace.topics.map((t) => t.id),
  );
  assert.equal(deleteAll.ok, false);
});

test('addTopic and addPillar honor a server-reserved id and reject used or invalid ids', () => {
  const base = makeWorkspace();
  const topic = addTopic(base, {
    pillarId: base.pillars[0].id,
    title: 'Reserved topic',
    learningPearl: 'Pearl',
    id: 200,
  });
  assert.equal(topic.ok, true);
  if (topic.ok) {
    assert.equal(topic.topic.id, 200);
    assert.equal(topic.topic.topicCode, '200');
  }

  const usedByTopic = addTopic(base, {
    pillarId: base.pillars[0].id,
    title: 'Clash',
    learningPearl: 'Pearl',
    id: base.topics[0].id,
  });
  assert.equal(usedByTopic.ok, false);
  const usedByRun = addTopic(base, {
    pillarId: base.pillars[0].id,
    title: 'Run clash',
    learningPearl: 'Pearl',
    id: 13,
  });
  assert.equal(usedByRun.ok, false);
  if (!usedByRun.ok) assert.equal(usedByRun.error, 'Topic id 13 is already in use. Try again.');
  const badTopic = addTopic(base, {
    pillarId: base.pillars[0].id,
    title: 'Bad',
    learningPearl: 'Pearl',
    id: -3,
  });
  assert.equal(badTopic.ok, false);
  const fractional = addTopic(base, {
    pillarId: base.pillars[0].id,
    title: 'Frac',
    learningPearl: 'Pearl',
    id: 1.5,
  });
  assert.equal(fractional.ok, false);

  const unreserved = addTopic(base, {
    pillarId: base.pillars[0].id,
    title: 'Plain',
    learningPearl: 'Pearl',
  });
  assert.equal(unreserved.ok, true);

  const pillar = addPillar(base, { name: 'Reserved pillar', id: 20 });
  assert.equal(pillar.ok, true);
  if (pillar.ok) assert.equal(pillar.pillar.id, 20);
  const usedPillar = addPillar(base, { name: 'Other pillar', id: base.pillars[0].id });
  assert.equal(usedPillar.ok, false);
  if (!usedPillar.ok) {
    assert.equal(usedPillar.error, `Pillar id ${base.pillars[0].id} is already in use. Try again.`);
  }
  assert.equal(addPillar(base, { name: 'Neg pillar', id: -1 }).ok, false);
});
