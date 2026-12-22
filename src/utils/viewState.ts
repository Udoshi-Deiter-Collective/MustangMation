import type { PipelineStage } from '../types/pipeline';
import type { ViewState } from '../types/storage';

export const VIEW_STORAGE_KEY = 'mustangmation_studio_view_v1';

const STAGES: readonly PipelineStage[] = ['home', 1, 2, 3, 4, 5, 'calendar', 'catalogue', 'analytics', 'playbook'];
const EMPTY: ViewState = { activeTopicId: null, activeStage: null };

function defaultStorage(): Storage | undefined {
  return typeof window === 'undefined' ? undefined : window.localStorage;
}

/** Callers pass the per-user namespaced storage (see namespacedStorage.ts) so views never leak between accounts. */
export function loadViewState(storage: Pick<Storage, 'getItem'> | undefined = defaultStorage()): ViewState {
  try {
    const raw = storage?.getItem(VIEW_STORAGE_KEY);
    if (!raw) return { ...EMPTY };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { ...EMPTY };
    const record = parsed as Record<string, unknown>;
    const topic = record.activeTopicId;
    const stage = record.activeStage;
    return {
      activeTopicId: typeof topic === 'number' && Number.isInteger(topic) && topic >= 0 ? topic : null,
      activeStage: STAGES.find((candidate) => candidate === stage) ?? null,
    };
  } catch {
    return { ...EMPTY };
  }
}

export function saveViewState(view: ViewState, storage: Pick<Storage, 'setItem'> | undefined = defaultStorage()): void {
  try {
    storage?.setItem(VIEW_STORAGE_KEY, JSON.stringify(view));
  } catch {
    // Quota or private-mode failures only lose the remembered position.
  }
}
