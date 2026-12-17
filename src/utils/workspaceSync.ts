import { StudioApiError, errorReference } from './apiError';
import {
  ITEM_FIELD, applyFieldUpdates, describeField, describeItem, diffItem, stableEqual,
} from './itemFields';
import { rebaseItem } from './itemMerge';
import { applyWriteOptimistic, rollbackWrite, sentBase } from './syncReconcile';
import { parseBatchResponse, parseChangeFeed, parseSnapshot } from './syncSchemas';
import { applyChanges, diffWorkspace, itemKeyString, itemValue, setItemValue } from './workspaceDiff';
import type {
  BatchResponse, ChangeFeed, FieldConflict, ItemChange, ItemId, ItemKind, ItemVersions, ItemWrite,
  WorkspaceData, WorkspaceSnapshot,
} from '../types/storage';

export const REFRESH_INTERVAL_MS = 12000;
export const PENDING_STORAGE_KEY = 'mustangmation_studio_pending_v2';
export const DRAFTS_STORAGE_KEY = 'mustangmation_studio_drafts_v1';

const MAX_BATCH_WRITES = 200;
const MAX_DRAFTS = 200;
const RETRY_BACKOFF_MS = [2000, 5000, 15000, 30000, 60000];
const LOAD_ERROR = 'The studio could not load the workspace from the server.';

export interface SyncTransport {
  fetchSnapshot(): Promise<WorkspaceSnapshot>;
  fetchChanges(since: string): Promise<ChangeFeed>;
  postBatch(writes: ItemWrite[], key: string): Promise<BatchResponse>;
}

export type SyncStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface ConflictDraft {
  id: string;
  kind: ItemKind;
  itemId: ItemId;
  field: string;
  label: string;
  fieldLabel: string;
  yours?: unknown;
  theirs?: unknown;
  base?: unknown;
  reason: 'conflict' | 'rejected' | 'deleted';
  message?: string;
  createdAt: string;
}

export interface SyncState {
  status: 'loading' | 'ready' | 'saving' | 'offline' | 'error';
  data: WorkspaceData | null;
  drafts: ConflictDraft[];
  pendingCount: number;
  lastError: { message: string; correlationId?: string } | null;
  lastSyncedAt: string | null;
}

interface Baseline { data: WorkspaceData; versions: ItemVersions; cursor: string }
/** `replayed`: restored from storage after a reload, so its results may predate the snapshot this page loaded. */
interface PendingBatch { key: string; writes: ItemWrite[]; replayed?: boolean }
type SendOutcome = 'done' | 'retry' | 'failed';

export interface WorkspaceSyncOptions {
  transport: SyncTransport;
  storage: SyncStorage;
  onState: (state: SyncState) => void;
  debounceMs?: number;
  newKey?: () => string;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  now?: () => Date;
}

const emptyVersions = (): ItemVersions => ({ topic: {}, pillar: {}, run: {}, section: {} });

function knownVersion(versions: ItemVersions, tombstones: ReadonlyMap<string, number>, kind: ItemKind, id: ItemId): number | undefined {
  const live = kind === 'section' ? versions.section[id as keyof ItemVersions['section']] : versions[kind][id as number];
  return live ?? tombstones.get(itemKeyString(kind, id));
}

function isRetryable(err: unknown): boolean {
  if (err instanceof StudioApiError) return err.status >= 500 || err.status === 408 || err.status === 429;
  return true;
}

function isPendingBatch(value: unknown): value is PendingBatch {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.key === 'string' && record.key.length > 0 && Array.isArray(record.writes);
}

export class WorkspaceSync {
  private readonly transport: SyncTransport;
  private readonly storage: SyncStorage;
  private readonly onState: (state: SyncState) => void;
  private readonly debounceMs: number;
  private readonly newKey: () => string;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private readonly now: () => Date;

  private baseline: Baseline | null = null;
  private local: WorkspaceData | null = null;
  private drafts: ConflictDraft[] = [];
  private pending: PendingBatch | null = null;
  /** Versions of items seen deleted, so an older copy (a replayed result, a late feed page) never brings them back. */
  private tombstones = new Map<string, number>();
  private needsRefresh = false;
  private chain: Promise<void> = Promise.resolve();
  private inFlight = false;
  private loading = true;
  private loadFailed = false;
  private offline = false;
  private lastError: SyncState['lastError'] = null;
  private lastSyncedAt: string | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private refreshBlockedUntil = 0;
  private refreshFailures = 0;
  private stopped = false;

  constructor(opts: WorkspaceSyncOptions) {
    this.transport = opts.transport;
    this.storage = opts.storage;
    this.onState = opts.onState;
    this.debounceMs = opts.debounceMs ?? 400;
    this.newKey = opts.newKey ?? (() => crypto.randomUUID());
    this.setTimer = opts.setTimer ?? // Bound: calling the bare browser timer as a method of this object throws "Illegal invocation".
    (setTimeout.bind(globalThis) as typeof setTimeout);
    this.clearTimer = opts.clearTimer ?? (clearTimeout.bind(globalThis) as typeof clearTimeout);
    this.now = opts.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.loading = true;
    this.loadFailed = false;
    this.drafts = this.loadDrafts();
    this.emit();
    try {
      const snapshot = parseSnapshot(await this.transport.fetchSnapshot());
      this.baseline = { data: snapshot.workspace, versions: snapshot.versions, cursor: snapshot.cursor };
      this.tombstones = new Map();
      this.local = snapshot.workspace;
      this.loading = false;
      this.lastSyncedAt = this.now().toISOString();
      this.lastError = null;
    } catch (err) {
      this.loading = false;
      this.loadFailed = true;
      this.lastError = { message: LOAD_ERROR, correlationId: errorReference(err) };
      this.emit();
      return;
    }
    const stored = this.loadPending();
    this.pending = stored ? { ...stored, replayed: true } : null;
    if (this.pending && this.local) {
      let local = this.local;
      for (const write of this.pending.writes) local = applyWriteOptimistic(local, write);
      this.local = local;
    }
    this.emit();
    if (this.pending) await this.flush();
  }

  stop(): void {
    this.stopped = true;
    this.cancelDebounce();
    if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  getState(): SyncState {
    const pendingCount = this.countPending();
    let status: SyncState['status'];
    if (this.loadFailed) status = 'error';
    else if (this.loading) status = 'loading';
    else if (this.offline) status = 'offline';
    else if (this.inFlight || pendingCount > 0) status = 'saving';
    else status = 'ready';
    return {
      status,
      data: this.local,
      drafts: this.drafts,
      pendingCount,
      lastError: this.lastError,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  edit(next: WorkspaceData | ((current: WorkspaceData) => WorkspaceData)): void {
    if (!this.local || this.stopped) return;
    this.local = typeof next === 'function' ? next(this.local) : next;
    this.scheduleFlush();
    this.emit();
  }

  flush(): Promise<void> {
    this.cancelDebounce();
    return this.enqueue(() => this.runFlush());
  }

  refresh(): Promise<void> {
    return this.enqueue(() => this.runRefresh());
  }

  reapplyDraft(id: string): void {
    const draft = this.drafts.find((d) => d.id === id);
    if (!draft || !this.local) return;
    if (draft.field === ITEM_FIELD) {
      const value = draft.yours === undefined ? null : draft.yours;
      this.local = setItemValue(this.local, draft.kind, draft.itemId, value, 'end');
    } else {
      const current = itemValue(this.local, draft.kind, draft.itemId);
      if (current === null) return;
      const updated = applyFieldUpdates(draft.kind, draft.itemId, current, [{ field: draft.field, next: draft.yours }]);
      this.local = setItemValue(this.local, draft.kind, draft.itemId, updated, 'end');
    }
    this.drafts = this.drafts.filter((d) => d.id !== id);
    this.persistDrafts();
    this.scheduleFlush();
    this.emit();
    void this.flush();
  }

  discardDraft(id: string): void {
    if (!this.drafts.some((d) => d.id === id)) return;
    this.drafts = this.drafts.filter((d) => d.id !== id);
    this.persistDrafts();
    this.emit();
  }

  applyRemoteChanges(changes: ItemChange[], cursor?: string): void {
    if (!this.baseline || !this.local) return;
    const created: ConflictDraft[] = [];
    let baseData = this.baseline.data;
    let versions = this.baseline.versions;
    let local = this.local;
    for (const change of changes) {
      const known = knownVersion(versions, this.tombstones, change.kind, change.id);
      if (known !== undefined && change.version <= known) continue;
      const server = change.deleted ? null : change.value;
      const baseItem = itemValue(baseData, change.kind, change.id);
      const localItem = itemValue(local, change.kind, change.id);
      const rebased = rebaseItem(change.kind, change.id, baseItem, localItem, server);
      local = setItemValue(local, change.kind, change.id, rebased.value, 'end');
      for (const conflict of rebased.conflicts) {
        created.push(this.makeDraft(local, change.kind, change.id, conflict, rebased.value === null ? 'deleted' : 'conflict'));
      }
      const applied = this.advance(baseData, versions, change);
      baseData = applied.data;
      versions = applied.versions;
    }
    this.baseline = { data: baseData, versions, cursor: cursor ?? this.baseline.cursor };
    this.local = local;
    this.addDrafts(created);
    this.lastSyncedAt = this.now().toISOString();
    this.emit();
  }

  /** Runs in the sync queue so an in-flight batch or refresh can never land on top of the imported data. */
  resetFromSnapshot(snapshot: WorkspaceSnapshot, opts: { clearDrafts?: boolean } = {}): Promise<void> {
    this.cancelDebounce();
    return this.enqueue(async () => this.applySnapshot(snapshot, opts));
  }

  private applySnapshot(snapshot: WorkspaceSnapshot, opts: { clearDrafts?: boolean }): void {
    this.cancelDebounce();
    this.baseline = { data: snapshot.workspace, versions: snapshot.versions, cursor: snapshot.cursor };
    this.tombstones = new Map();
    this.local = snapshot.workspace;
    this.setPending(null);
    if (opts.clearDrafts) {
      this.drafts = [];
      this.persistDrafts();
    }
    this.offline = false;
    this.lastError = null;
    this.loading = false;
    this.loadFailed = false;
    this.lastSyncedAt = this.now().toISOString();
    this.emit();
  }

  // ---- queue -------------------------------------------------------------------------------------------------

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task, task);
    this.chain = run.catch((err: unknown) => this.onQueueError(err));
    return this.chain;
  }

  /** A bug or an unexpected server value must never leave the editor stuck on "saving" with no message. */
  private onQueueError(err: unknown): void {
    this.inFlight = false;
    this.lastError = {
      message: 'Something went wrong while saving. Your changes are kept in this tab and will be retried.',
      correlationId: errorReference(err),
    };
    this.scheduleRetry();
    this.emit();
  }

  private scheduleFlush(): void {
    this.cancelDebounce();
    this.debounceTimer = this.setTimer(() => {
      this.debounceTimer = null;
      void this.flush();
    }, this.debounceMs);
  }

  private cancelDebounce(): void {
    if (this.debounceTimer !== null) this.clearTimer(this.debounceTimer);
    this.debounceTimer = null;
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
    const delay = RETRY_BACKOFF_MS[Math.min(this.retryAttempt, RETRY_BACKOFF_MS.length - 1)];
    this.retryAttempt += 1;
    this.retryTimer = this.setTimer(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
  }

  // ---- flush -------------------------------------------------------------------------------------------------

  private async runFlush(): Promise<void> {
    if (!this.baseline || !this.local || this.stopped) return;
    for (;;) {
      let batch = this.pending;
      if (!batch && this.needsRefresh) {
        this.needsRefresh = false;
        await this.runRefresh();
        if (!this.baseline || !this.local) return;
      }
      if (!batch) {
        const writes = diffWorkspace(this.baseline.data, this.local, this.baseline.versions).slice(0, MAX_BATCH_WRITES);
        if (writes.length === 0) break;
        batch = { key: this.newKey(), writes };
        this.setPending(batch);
      }
      const outcome = await this.sendBatch(batch);
      if (outcome !== 'done') return;
    }
    this.emit();
  }

  private async sendBatch(batch: PendingBatch): Promise<SendOutcome> {
    this.inFlight = true;
    this.emit();
    let response: BatchResponse;
    try {
      response = parseBatchResponse(await this.transport.postBatch(batch.writes, batch.key));
    } catch (err) {
      this.inFlight = false;
      if (isRetryable(err)) {
        this.offline = true;
        this.lastError = {
          message: err instanceof StudioApiError ? err.message : 'The studio server could not be reached. Changes are kept and will be retried.',
          correlationId: errorReference(err),
        };
        this.scheduleRetry();
        this.emit();
        return 'retry';
      }
      this.failBatch(batch, err);
      return 'failed';
    }
    this.inFlight = false;
    this.offline = false;
    this.retryAttempt = 0;
    this.lastError = null;
    this.setPending(null);
    this.applyResults(batch, response);
    this.lastSyncedAt = this.now().toISOString();
    this.emit();
    return 'done';
  }

  private failBatch(batch: PendingBatch, err: unknown): void {
    const message = err instanceof Error && err.message ? err.message : 'The server rejected this batch of changes.';
    const created: ConflictDraft[] = [];
    this.offline = false;
    this.setPending(null);
    if (this.baseline && this.local) {
      let local = this.local;
      for (const write of batch.writes) {
        const rolled = this.rollback(local, write, message);
        local = rolled.local;
        created.push(...rolled.drafts);
      }
      this.local = local;
    }
    this.addDrafts(created);
    this.lastError = { message, correlationId: errorReference(err) };
    this.emit();
  }

  private applyResults(batch: PendingBatch, response: BatchResponse): void {
    if (!this.baseline || !this.local) return;
    let baseData = this.baseline.data;
    let versions = this.baseline.versions;
    let local = this.local;
    const created: ConflictDraft[] = [];
    for (const result of response.results) {
      const write = batch.writes.find((w) => w.kind === result.kind && w.id === result.id);
      if (result.status === 'rejected') {
        if (!write) continue;
        const rolled = this.rollback(local, write, result.error);
        local = rolled.local;
        created.push(...rolled.drafts);
        continue;
      }
      const known = knownVersion(versions, this.tombstones, result.kind, result.id);
      const server = result.deleted ? null : result.value;
      const baseItem = itemValue(baseData, result.kind, result.id);
      const localItem = itemValue(local, result.kind, result.id);
      // Local edits are rebased on what this client sent, so a field typed into again during the save stays a local edit.
      const agreed = write ? sentBase(write, baseItem, server) : baseItem;
      if (batch.replayed && known === undefined && baseItem === null && server !== null) {
        // The snapshot loaded after the reload does not hold this item and keeps no tombstones, so this result may be
        // a stored replay of an item deleted since. Drop it locally and let the change feed (cursor = that snapshot)
        // bring it back only if it really was created after the snapshot.
        if (localItem !== null && diffItem(result.kind, result.id, agreed, localItem).length > 0) {
          created.push(this.makeDraft(local, result.kind, result.id, { field: ITEM_FIELD, yours: localItem }, 'deleted'));
        }
        local = setItemValue(local, result.kind, result.id, null, 'end');
        this.needsRefresh = true;
        continue;
      }
      // A fresher copy already arrived (reload replay, refresh): reconcile against it and never move the baseline backwards.
      const stale = known !== undefined && result.version < known;
      const target = stale ? baseItem : server;
      const rebased = rebaseItem(result.kind, result.id, agreed, localItem, target);
      local = setItemValue(local, result.kind, result.id, rebased.value, 'end');
      const conflicts = !stale && result.status === 'conflict' ? mergeConflicts(rebased.conflicts, result.conflicts) : rebased.conflicts;
      for (const conflict of conflicts) {
        created.push(this.makeDraft(local, result.kind, result.id, conflict, target === null ? 'deleted' : 'conflict'));
      }
      if (stale) continue;
      const change: ItemChange = { kind: result.kind, id: result.id, version: result.version, deleted: result.deleted, value: result.value };
      const applied = this.advance(baseData, versions, change);
      baseData = applied.data;
      versions = applied.versions;
    }
    // A write never moves the change-feed position: the batch cursor is the global maximum, so adopting it would skip
    // other editors' changes committed since the last poll. Our own results come back on the feed and are dropped by version.
    this.baseline = { data: baseData, versions, cursor: this.baseline.cursor };
    this.local = local;
    this.addDrafts(created);
  }

  /** Moves the baseline to a server copy of one item and keeps the deleted item's version as a tombstone. */
  private advance(data: WorkspaceData, versions: ItemVersions, change: ItemChange): { data: WorkspaceData; versions: ItemVersions } {
    const key = itemKeyString(change.kind, change.id);
    if (change.kind !== 'section' && (change.deleted || change.value === null)) this.tombstones.set(key, change.version);
    else this.tombstones.delete(key);
    return applyChanges(data, versions, [change]);
  }

  /** Rolls back only the fields a refused write carried and drafts exactly those (D-07: nothing dropped silently). */
  private rollback(local: WorkspaceData, write: ItemWrite, message: string): { local: WorkspaceData; drafts: ConflictDraft[] } {
    const baseItem = this.baseline ? itemValue(this.baseline.data, write.kind, write.id) : null;
    const rolled = rollbackWrite(write, itemValue(local, write.kind, write.id), baseItem);
    const labels = local;
    const next = setItemValue(local, write.kind, write.id, rolled.value, 'end');
    return {
      local: next,
      drafts: rolled.drafted.map((conflict) => this.makeDraft(labels, write.kind, write.id, conflict, 'rejected', message)),
    };
  }

  // ---- refresh -----------------------------------------------------------------------------------------------

  private async runRefresh(): Promise<void> {
    if (!this.baseline || this.stopped) return;
    if (this.now().getTime() < this.refreshBlockedUntil) return;
    try {
      let more = true;
      while (more && this.baseline) {
        const feed = parseChangeFeed(await this.transport.fetchChanges(this.baseline.cursor));
        this.applyRemoteChanges(feed.changes, feed.cursor);
        more = feed.hasMore;
      }
      this.refreshFailures = 0;
      this.refreshBlockedUntil = 0;
      if (this.offline && this.pending === null) {
        this.offline = false;
        this.lastError = null;
      }
      this.emit();
    } catch (err) {
      const delay = RETRY_BACKOFF_MS[Math.min(this.refreshFailures, RETRY_BACKOFF_MS.length - 1)];
      this.refreshFailures += 1;
      this.refreshBlockedUntil = this.now().getTime() + delay;
      this.offline = true;
      this.lastError = { message: 'The studio server could not be reached to check for changes.', correlationId: errorReference(err) };
      this.emit();
    }
  }

  // ---- drafts ------------------------------------------------------------------------------------------------

  private makeDraft(
    data: WorkspaceData | undefined | null,
    kind: ItemKind,
    itemId: ItemId,
    conflict: FieldConflict,
    reason: ConflictDraft['reason'],
    message?: string,
  ): ConflictDraft {
    const createdAt = this.now().toISOString();
    const labelData = data ?? this.local ?? this.baseline?.data;
    const draft: ConflictDraft = {
      id: `${kind}:${itemId}:${conflict.field}:${createdAt}`,
      kind,
      itemId,
      field: conflict.field,
      label: describeItem(kind, itemId, labelData ? { topics: labelData.topics, pillars: labelData.pillars } : undefined),
      fieldLabel: describeField(kind, conflict.field),
      reason,
      createdAt,
    };
    if (conflict.yours !== undefined) draft.yours = conflict.yours;
    if (conflict.theirs !== undefined) draft.theirs = conflict.theirs;
    if (conflict.base !== undefined) draft.base = conflict.base;
    if (message !== undefined) draft.message = message;
    return draft;
  }

  private addDrafts(created: ConflictDraft[]): void {
    if (created.length === 0) return;
    const replaced = (d: ConflictDraft) => created.some((c) => c.kind === d.kind && c.itemId === d.itemId && c.field === d.field);
    let next = [...this.drafts.filter((d) => !replaced(d)), ...created];
    if (next.length > MAX_DRAFTS) {
      next = next.slice(next.length - MAX_DRAFTS);
      this.lastError = { message: 'Too many saved conflicts; the oldest ones were dropped.' };
    }
    this.drafts = next;
    this.persistDrafts();
  }

  // ---- storage -----------------------------------------------------------------------------------------------

  private loadDrafts(): ConflictDraft[] {
    try {
      const raw = this.storage.getItem(DRAFTS_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((d): d is ConflictDraft => typeof d === 'object' && d !== null && typeof (d as ConflictDraft).id === 'string');
    } catch {
      return [];
    }
  }

  private persistDrafts(): void {
    try {
      if (this.drafts.length === 0) this.storage.removeItem(DRAFTS_STORAGE_KEY);
      else this.storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(this.drafts));
    } catch {
      this.lastError = { message: 'Saved conflicts could not be stored in this browser.' };
    }
  }

  private loadPending(): PendingBatch | null {
    try {
      const raw = this.storage.getItem(PENDING_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isPendingBatch(parsed) ? { key: parsed.key, writes: parsed.writes } : null;
    } catch {
      return null;
    }
  }

  private setPending(batch: PendingBatch | null): void {
    this.pending = batch;
    try {
      if (batch) this.storage.setItem(PENDING_STORAGE_KEY, JSON.stringify(batch));
      else this.storage.removeItem(PENDING_STORAGE_KEY);
    } catch {
      if (batch) this.lastError = { message: 'Unsent changes could not be stored in this browser; keep this tab open until they save.' };
    }
  }

  // ---- state -------------------------------------------------------------------------------------------------

  private countPending(): number {
    if (!this.baseline || !this.local) return 0;
    const unsent = this.local === this.baseline.data ? 0 : diffWorkspace(this.baseline.data, this.local, this.baseline.versions).length;
    return unsent;
  }

  private emit(): void {
    this.onState(this.getState());
  }
}

function mergeConflicts(rebased: FieldConflict[], server: FieldConflict[]): FieldConflict[] {
  const out = [...rebased];
  for (const conflict of server) {
    if (!out.some((c) => c.field === conflict.field && stableEqual(c.yours, conflict.yours))) {
      if (!out.some((c) => c.field === conflict.field)) out.push(conflict);
    }
  }
  return out;
}

export function attachBrowserTriggers(
  sync: WorkspaceSync,
  win: Pick<Window, 'addEventListener' | 'removeEventListener' | 'setInterval' | 'clearInterval'>,
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
): () => void {
  let interval: number | null = null;
  const stopInterval = () => {
    if (interval !== null) win.clearInterval(interval);
    interval = null;
  };
  const startInterval = () => {
    if (interval !== null) return;
    interval = win.setInterval(() => void sync.refresh(), REFRESH_INTERVAL_MS);
  };
  const onFocus = () => void sync.refresh();
  const onOnline = () => void sync.refresh();
  const onVisibility = () => {
    if (doc.visibilityState === 'visible') {
      void sync.refresh();
      startInterval();
    } else {
      stopInterval();
    }
  };
  win.addEventListener('focus', onFocus);
  win.addEventListener('online', onOnline);
  doc.addEventListener('visibilitychange', onVisibility);
  if (doc.visibilityState === 'visible') startInterval();
  return () => {
    stopInterval();
    win.removeEventListener('focus', onFocus);
    win.removeEventListener('online', onOnline);
    doc.removeEventListener('visibilitychange', onVisibility);
  };
}
