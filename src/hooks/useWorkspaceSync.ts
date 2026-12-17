import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { PipelineWorkspaceState } from '../types/pipeline';
import type { ViewState } from '../types/storage';
import {
  fetchWorkspaceChanges, fetchWorkspaceSnapshot, postWorkspaceBatch,
} from '../utils/apiClient';
import type { Role } from '../types/auth';
import { fetchAccount, savePreferences } from '../utils/accountApi';
import { adoptLegacyKeys, namespacedStorage } from '../utils/namespacedStorage';
import { loadViewState, saveViewState } from '../utils/viewState';
import { createWorkspaceSetter } from '../utils/workspaceSetter';
import { WorkspaceSync, attachBrowserTriggers, type SyncState } from '../utils/workspaceSync';
import { combineWorkspace } from '../utils/workspaceView';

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

const PREFERENCE_DEBOUNCE_MS = 1000;

export function useWorkspaceSync(user: { id: string; role: Role; legacyWorkspace: boolean }): UseWorkspaceSync {
  // The outbox and remembered view live in this user's own namespace; the server copy is the cross-device source (D-17).
  // Fixed for the life of this hook: the sync engine below captures it once, so a different user must mean a fresh
  // mount (StudioLogin keys App by user id). Legacy adoption is a one-time side effect, so it lives in the initialiser
  // rather than a memo React may re-run (IN-C13).
  const [storage] = useState(() => {
    if (user.legacyWorkspace) adoptLegacyKeys(window.localStorage, user.id, { role: user.role });
    return namespacedStorage(window.localStorage, user.id);
  });

  const [syncState, setSyncState] = useState<SyncState>(INITIAL_STATE);
  const [view, setViewState] = useState<ViewState>(() => loadViewState(storage));
  const syncRef = useRef<WorkspaceSync | null>(null);
  if (syncRef.current === null) {
    syncRef.current = new WorkspaceSync({
      transport: {
        fetchSnapshot: () => fetchWorkspaceSnapshot(),
        fetchChanges: (since) => fetchWorkspaceChanges(since),
        postBatch: (writes, key) => postWorkspaceBatch(writes, key),
      },
      storage,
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
  const rendered = useRef(syncState.data);
  rendered.current = syncState.data;
  const viewRef = useRef(view);
  viewRef.current = view;

  const prefTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setView = useCallback((patch: Partial<ViewState>) => {
    const next: ViewState = { ...viewRef.current, ...patch };
    viewRef.current = next;
    saveViewState(next, storage);
    setViewState(next);
    if (prefTimer.current) clearTimeout(prefTimer.current);
    prefTimer.current = setTimeout(() => {
      prefTimer.current = null;
      savePreferences({ view: viewRef.current }).catch(() => {});
    }, PREFERENCE_DEBOUNCE_MS);
  }, [storage]);

  // Precedence is deliberate (IN-C10): this browser's cache wins when it has a position, and is pushed to the server;
  // the server preference is adopted only by a browser with no cache (a new device). The preference save is debounced
  // and dropped on unload, so after a quick reload the server copy can be older than the cache; letting it win would
  // jump the editor back. A timestamped preference would let the newer copy win, but needs a server field.
  useEffect(() => {
    let alive = true;
    const cached = viewRef.current;
    const cacheEmpty = cached.activeTopicId === null && cached.activeStage === null;
    fetchAccount().then((account) => {
      if (!alive) return;
      if (cacheEmpty) {
        const remote = account.preferences.view;
        viewRef.current = remote;
        saveViewState(remote, storage);
        setViewState(remote);
      } else {
        savePreferences({ view: cached }).catch(() => {});
      }
    }).catch(() => {});
    return () => {
      alive = false;
      if (prefTimer.current) clearTimeout(prefTimer.current);
    };
  }, [storage]);

  // Runs against the engine's current copy, never the last rendered snapshot (C-WR-02).
  const setWorkspace = useMemo<Dispatch<SetStateAction<PipelineWorkspaceState>>>(
    () => createWorkspaceSetter(sync, () => rendered.current, () => viewRef.current, setView),
    [sync, setView],
  );

  const retryLoad = useCallback(() => {
    void sync.start();
  }, [sync]);

  return { workspace, setWorkspace, syncState, sync, retryLoad, setView };
}
