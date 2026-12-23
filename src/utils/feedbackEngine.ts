import type {
  FeedbackLoopAction,
  PipelineWorkspaceState,
  PlatformTelemetryRow,
  TopicItem,
} from '../types/pipeline';

import { measuredRow } from './telemetryRows';

export interface DerivedTelemetryMetrics {
  platform: PlatformTelemetryRow['platform'];
  savesPer1k: number | null;
  sharesPer1k: number | null;
  likesPerReachPct: number;
  sendsPerReachPct: number | null;
}

export function computeTelemetryRates(rows: PlatformTelemetryRow[]): DerivedTelemetryMetrics[] {
  return rows.map(measuredRow).map((row) => {
    const views = Math.max(row.views48h, 1);
    return {
      platform: row.platform,
      savesPer1k: row.saves === null ? null : Number(((row.saves / views) * 1000).toFixed(1)),
      sharesPer1k: row.shares === null ? null : Number(((row.shares / views) * 1000).toFixed(1)),
      likesPerReachPct: Number(((row.likes / views) * 100).toFixed(2)),
      sendsPerReachPct: row.shares === null ? null : Number(((row.shares / views) * 100).toFixed(2)),
    };
  });
}

export function reorderTopicsByBump(
  topics: TopicItem[],
  bumpTopicIds: number[],
  reason: string,
): TopicItem[] {
  if (!bumpTopicIds.length) return topics;
  const bumpSet = new Set<number>();

  // Keep bumped active topics in the exact order requested at the top of queued topics
  const bumpedOrdered: TopicItem[] = [];
  for (const id of bumpTopicIds) {
    const found = topics.find((t) => t.id === id && !t.archived);
    if (found && !bumpSet.has(found.id)) {
      bumpSet.add(found.id);
      bumpedOrdered.push({
        ...found,
        bumpedReason: reason,
      });
    }
  }
  if (!bumpedOrdered.length) return topics;

  const remainingActive = topics
    .filter((t) => !t.archived && !bumpSet.has(t.id))
    .sort((a, b) => a.priority - b.priority);

  const remainingArchived = topics
    .filter((t) => Boolean(t.archived))
    .sort((a, b) => a.priority - b.priority);

  const combined = [...bumpedOrdered, ...remainingActive, ...remainingArchived];
  return combined.map((t, index) => ({
    ...t,
    priority: index + 1,
  }));
}

export function applyFeedbackActionToWorkspace(
  state: PipelineWorkspaceState,
  topicId: number,
  actionId: string,
): PipelineWorkspaceState {
  const run = state.runs[topicId];
  if (!run?.stage5) return state;

  const targetAction = run.stage5.feedbackActions.find((a) => a.id === actionId);
  if (!targetAction || targetAction.applied) return state;

  let nextTopics = state.topics;
  let nextHooks = state.learnedHooks;
  let nextTemplates = state.learnedTemplates;

  if (targetAction.routedTo === 'Stage 1' && targetAction.bumpTopicIds?.length) {
    nextTopics = reorderTopicsByBump(
      state.topics,
      targetAction.bumpTopicIds,
      `Bumped by Topic ${String(topicId).padStart(3, '0')} telemetry`,
    );
  }

  if (targetAction.routedTo === 'Stage 2' && targetAction.newHookFormula) {
    const exists = nextHooks.some((h) => h.id === targetAction.newHookFormula!.id);
    if (!exists) {
      nextHooks = [
        {
          id: targetAction.newHookFormula.id,
          formula: targetAction.newHookFormula.formula,
          bestPillars: targetAction.newHookFormula.bestPillars,
          sourceTopicId: topicId,
          winMetric: 'Validated by 48h Stage 5 telemetry',
        },
        ...nextHooks,
      ];
    }
  }

  if (targetAction.routedTo === 'Stage 3' && targetAction.newVisualTemplate) {
    const exists = nextTemplates.some((t) => t.id === targetAction.newVisualTemplate!.id);
    if (!exists) {
      nextTemplates = [
        {
          id: targetAction.newVisualTemplate.id,
          name: targetAction.newVisualTemplate.name,
          description: targetAction.newVisualTemplate.description,
          sourceTopicId: topicId,
        },
        ...nextTemplates,
      ];
    }
  }

  const nextActions: FeedbackLoopAction[] = run.stage5.feedbackActions.map((a) =>
    a.id === actionId ? { ...a, applied: true } : a,
  );

  return {
    ...state,
    topics: nextTopics,
    learnedHooks: nextHooks,
    learnedTemplates: nextTemplates,
    runs: {
      ...state.runs,
      [topicId]: {
        ...run,
        stage5: {
          ...run.stage5,
          feedbackActions: nextActions,
        },
      },
    },
  };
}

export function getNextQueuedTopic(topics: TopicItem[]): TopicItem | undefined {
  return [...topics]
    .filter((t) => !t.archived && t.status === 'queued')
    .sort((a, b) => a.priority - b.priority)[0];
}
