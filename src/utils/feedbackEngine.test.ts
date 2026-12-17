import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFeedbackActionToWorkspace,
  computeTelemetryRates,
  getNextQueuedTopic,
  reorderTopicsByBump,
} from './feedbackEngine';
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

test('computeTelemetryRates calculates saves/1K and shares/1K matching PDF Figure 8', () => {
  const rates = computeTelemetryRates(SAMPLE_RUN_TOPIC_13.stage5!.telemetry);
  const tiktok = rates.find((r) => r.platform === 'TikTok')!;
  const ig = rates.find((r) => r.platform === 'IG Reels')!;
  const yt = rates.find((r) => r.platform === 'YT Shorts')!;

  assert.equal(tiktok.savesPer1k, 48.9);
  assert.equal(tiktok.sharesPer1k, 22.4);
  assert.equal(ig.savesPer1k, 66.9);
  assert.equal(ig.sharesPer1k, 44.8);
  assert.equal(yt.savesPer1k, null);
  assert.equal(yt.sharesPer1k, 16.5);
});

test('reorderTopicsByBump moves requested topics to top priority in exact order', () => {
  const topics = createInitialTopics();
  const reordered = reorderTopicsByBump(topics, [17, 44], 'Telemetry demand');
  assert.equal(reordered[0].id, 17);
  assert.equal(reordered[0].priority, 1);
  assert.equal(reordered[1].id, 44);
  assert.equal(reordered[1].priority, 2);
  assert.equal(getNextQueuedTopic(reordered)?.id, 17);
});

test('applyFeedbackActionToWorkspace routes actions cleanly across Stages 1, 2, and 3', () => {
  const state: PipelineWorkspaceState = {
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS,
    runs: { 13: SAMPLE_RUN_TOPIC_13 },
    activeTopicId: 13,
    activeStage: 5,
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  };

  const afterStage1 = applyFeedbackActionToWorkspace(state, 13, 'fb-1');
  assert.equal(getNextQueuedTopic(afterStage1.topics)?.id, 17);
  assert.equal(afterStage1.runs[13].stage5!.feedbackActions[0].applied, true);

  const afterStage3 = applyFeedbackActionToWorkspace(afterStage1, 13, 'fb-2');
  assert.ok(afterStage3.learnedTemplates.some((t) => t.id === 'tpl-stacked-bars-v2'));

  const afterStage2 = applyFeedbackActionToWorkspace(afterStage3, 13, 'fb-3');
  assert.ok(afterStage2.learnedHooks.some((h) => h.id === 'hook-free-billions-v2'));
});

test('getNextQueuedTopic and reorderTopicsByBump ignore archived topics', () => {
  const topics = createInitialTopics().map((t) =>
    t.id === 1 || t.id === 17 ? { ...t, archived: true, archivedAt: '2026-12-16T20:00:00.000Z' } : t,
  );
  assert.equal(getNextQueuedTopic(topics)?.id, 2);

  const reordered = reorderTopicsByBump(topics, [17, 44], 'Telemetry demand');
  assert.equal(reordered[0].id, 44);
  assert.equal(getNextQueuedTopic(reordered)?.id, 44);
  assert.equal(reordered.find((t) => t.id === 17)?.bumpedReason, undefined);
});
