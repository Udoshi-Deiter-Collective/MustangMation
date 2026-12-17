import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { PipelineWorkspaceState } from '../types/pipeline';
import type { ViewState } from '../types/storage';
import {
  fetchWorkspaceChanges, fetchWorkspaceSnapshot, postWorkspaceBatch,
} from '../utils/apiClient';
import { loadViewState, saveViewState } from '../utils/viewState';
import { WorkspaceSync, attachBrowserTriggers, type SyncState } from '../utils/workspaceSync';
import { combineWorkspace, splitWorkspaceUpdate } from '../utils/workspaceView';

export interface UseWorkspaceSync {
  /** null until the first snapshot loads */
  workspace: PipelineWorkspaceState | null;
  setWorkspace: Dispatch<SetStateAction<PipelineWorkspaceState>>;
  syncState: SyncState;
  sync: WorkspaceSync;
  retryLoad: () => void;
  setView: (view: Partial<ViewState>) => void;
}

const INITIAL_STATE: SyncState = {
  status: 'loading', data: null, drafts: [], pendingCount: 0, lastError: null, lastSyncedAt: null, durable: true, alerts: [],
};

export function useWorkspaceSync(): UseWorkspaceSync {
  const [syncState, setSyncState] = useState<SyncState>(INITIAL_STATE);
  const [view, setViewState] = useState<ViewState>(() => loadViewState());
  const syncRef = useRef<WorkspaceSync | null>(null);
  if (syncRef.current === null) {
    syncRef.current = new WorkspaceSync({
      transport: {
        fetchSnapshot: () => fetchWorkspaceSnapshot(),
        fetchChanges: (since) => fetchWorkspaceChanges(since),
        postBatch: (writes, key) => postWorkspaceBatch(writes, key),
      },
      storage: window.localStorage,
      onState: setSyncState,
    });
  }
  const sync = syncRef.current;

  useEffect(() => {
    void sync.start();
    const detach = attachBrowserTriggers(sync, window, document);
    return () => {
      detach();
      void sync.stop();
    };
  }, [sync]);

  const workspace = useMemo(
    () => (syncState.data ? combineWorkspace(syncState.data, view) : null),
    [syncState.data, view],
  );
  const latest = useRef<PipelineWorkspaceState | null>(null);
  latest.current = workspace;
  const viewRef = useRef(view);
  viewRef.current = view;

  const setView = useCallback((patch: Partial<ViewState>) => {
    const next: ViewState = { ...viewRef.current, ...patch };
    viewRef.current = next;
    saveViewState(next);
    setViewState(next);
  }, []);

  const setWorkspace = useCallback<Dispatch<SetStateAction<PipelineWorkspaceState>>>((valueOrUpdater) => {
    const prev = latest.current;
    if (!prev) return;
    const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(prev) : valueOrUpdater;
    if (next === prev) return;
    // Chained functional updates in one tick must see each other's result.
    latest.current = next;
    const { data, view: nextView } = splitWorkspaceUpdate(prev, next);
    if (nextView) setView(nextView);
    if (data) sync.edit(data);
  }, [sync, setView]);

  const retryLoad = useCallback(() => {
    void sync.start();
  }, [sync]);

  return { workspace, setWorkspace, syncState, sync, retryLoad, setView };
}
