import type { Dispatch, SetStateAction } from 'react';
import type { PipelineWorkspaceState } from '../types/pipeline';
import type { ItemVersions, ViewState, WorkspaceData } from '../types/storage';
import { stableEqual } from './itemFields';
import { applyWriteOptimistic } from './syncReconcile';
import { diffWorkspace, itemValue, setItemValue } from './workspaceDiff';
import { combineWorkspace, splitWorkspaceUpdate } from './workspaceView';
import type { WorkspaceSync } from './workspaceSync';

/** Every item of `data` marked as existing, so a diff against it yields field updates rather than creates. */
function everyVersion(data: WorkspaceData): ItemVersions {
  const ids = (list: Array<{ id: number }>) => Object.fromEntries(list.map((item) => [item.id, 0]));
  return {
    topic: ids(data.topics),
    pillar: ids(data.pillars),
    run: Object.fromEntries(Object.keys(data.runs).map((key) => [Number(key), 0])),
    section: {},
  };
}

/**
 * Applies what a caller changed relative to the copy it rendered (`rendered` -> `next`) onto the engine's current copy,
 * so a remote change merged after that render is kept instead of being overwritten by a stale full document.
 */
export function applyRenderedDelta(current: WorkspaceData, rendered: WorkspaceData, next: WorkspaceData): WorkspaceData {
  if (current === rendered) return next;
  let out = current;
  for (const write of diffWorkspace(rendered, next, everyVersion(rendered))) {
    const untouched = stableEqual(itemValue(rendered, write.kind, write.id), itemValue(current, write.kind, write.id));
    // Nobody else changed this item since the render: take the editor's copy exactly (local-only fields included).
    out = untouched ? setItemValue(out, write.kind, write.id, itemValue(next, write.kind, write.id), 'end') : applyWriteOptimistic(out, write);
  }
  return out;
}

/**
 * The hook's setWorkspace. Updater calls run against the engine's current local copy (not the last rendered snapshot),
 * so a remote change or a chained update that has not rendered yet is never lost. A plain value is treated as an edit
 * of the copy the caller rendered and only its differences are applied.
 */
export function createWorkspaceSetter(
  sync: Pick<WorkspaceSync, 'edit'>,
  getRendered: () => WorkspaceData | null,
  getView: () => ViewState,
  setView: (view: Partial<ViewState>) => void,
): Dispatch<SetStateAction<PipelineWorkspaceState>> {
  return (valueOrUpdater) => {
    sync.edit((current) => {
      if (typeof valueOrUpdater === 'function') {
        const prev = combineWorkspace(current, getView());
        const next = valueOrUpdater(prev);
        if (next === prev) return current;
        const { data, view } = splitWorkspaceUpdate(prev, next);
        if (view) setView(view);
        return data ?? current;
      }
      const rendered = getRendered() ?? current;
      const prev = combineWorkspace(rendered, getView());
      const { data, view } = splitWorkspaceUpdate(prev, valueOrUpdater);
      if (view) setView(view);
      return data ? applyRenderedDelta(current, rendered, data) : current;
    });
  };
}
