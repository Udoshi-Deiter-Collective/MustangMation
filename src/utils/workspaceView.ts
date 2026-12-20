import type { PipelineWorkspaceState } from '../types/pipeline';
import type { ViewState, WorkspaceData } from '../types/storage';
import { stableEqual } from './itemFields';
import { stripView } from './workspaceDiff';

/** Picks a live topic id: the wanted one if it exists and is not archived, else the first live topic. */
export function resolveActiveTopicId(data: WorkspaceData, wanted: number | null): number {
  const wantedTopic = wanted === null ? undefined : data.topics.find((topic) => topic.id === wanted);
  if (wantedTopic && !wantedTopic.archived) return wantedTopic.id;
  const live = data.topics.find((topic) => !topic.archived);
  return (live ?? data.topics[0])?.id ?? 0;
}

export function combineWorkspace(data: WorkspaceData, view: ViewState): PipelineWorkspaceState {
  return {
    ...data,
    activeTopicId: resolveActiveTopicId(data, view.activeTopicId),
    activeStage: view.activeStage ?? 'home',
  };
}

function dataChanged(prev: WorkspaceData, next: WorkspaceData): boolean {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof WorkspaceData>;
  for (const key of keys) {
    if (prev[key] === next[key]) continue;
    if (!stableEqual(prev[key], next[key])) return true;
  }
  return false;
}

/** Routes an updated workspace: shared data to the sync engine, active topic/stage to this browser only. */
export function splitWorkspaceUpdate(
  prev: PipelineWorkspaceState,
  next: PipelineWorkspaceState,
): { data?: WorkspaceData; view?: ViewState } {
  const out: { data?: WorkspaceData; view?: ViewState } = {};
  if (prev.activeTopicId !== next.activeTopicId || prev.activeStage !== next.activeStage) {
    out.view = { activeTopicId: next.activeTopicId, activeStage: next.activeStage };
  }
  const nextData = stripView(next);
  if (dataChanged(stripView(prev), nextData)) out.data = nextData;
  return out;
}
