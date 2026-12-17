import { StudioApiError, errorReference } from './apiError';
import {
  ITEM_FIELD, applyFieldUpdates, describeField, describeItem, diffItem, stableEqual,
} from './itemFields';
import { rebaseItem } from './itemMerge';
import {
  adoptOutboxes, isEmptyOutbox, outboxKey, writeOutbox, type Adopted, type ConflictDraft, type PendingBatch, type SyncAlert,
  type SyncStorage,
} from './syncOutbox';
import { applyWriteOptimistic, rebaseIntent, rollbackWrite, sentBase } from './syncReconcile';
import { parseBatchResponse, parseChangeFeed, parseSnapshot } from './syncSchemas';
import { applyChanges, diffWorkspace, itemKeyString, itemValue, setItemValue } from './workspaceDiff';
import type {
  BatchResponse, ChangeFeed, FieldConflict, ItemChange, ItemId, ItemKind, ItemVersions, ItemWrite,
  WorkspaceData, WorkspaceSnapshot,
} from '../types/storage';

export type { ConflictDraft, SyncAlert, SyncStorage } from './syncOutbox';
export { LEGACY_DRAFTS_KEY, LEGACY_PENDING_KEY, OUTBOX_HEARTBEAT_MS, OUTBOX_KEY_PREFIX, OUTBOX_STALE_MS } from './syncOutbox';
export { REFRESH_INTERVAL_MS, attachBrowserTriggers } from './syncTriggers';

const MAX_BATCH_WRITES = 200;
/** Above this many drafts the editor is told to resolve some; drafts are never dropped automatically. */
const DRAFTS_NOTICE_AT = 200;
const RETRY_BACKOFF_MS = [2000, 5000, 15000, 30000, 60000];
const LOAD_ERROR = 'The studio could not load the workspace from the server.';
const STORAGE_ERROR = 'Unsaved changes could not be stored in this browser. Keep this tab open until they save.';

export interface SyncTransport {
  fetchSnapshot(): Promise<WorkspaceSnapshot>;
  fetchChanges(since: string): Promise<ChangeFeed>;
  postBatch(writes: ItemWrite[], key: string): Promise<BatchResponse>;
}

export interface SyncState {
  status: 'loading' | 'ready' | 'saving' | 'offline' | 'error';
  data: WorkspaceData | null;
  drafts: ConflictDraft[];
  /** Items with changes the server has not confirmed yet (queued batches included). */
  pendingCount: number;
  lastError: { message: string; correlationId?: string } | null;
  lastSyncedAt: string | null;
  /** False when this browser refused to store the unsaved changes, so they live only in this tab. */
  durable: boolean;
  /** Notices that stay until the editor dismisses them (a refused batch, a very long drafts list, storage refused). */
  alerts: SyncAlert[];
}

interface Baseline { data: WorkspaceData; versions: ItemVersions; cursor: string }
type SendOutcome = 'done' | 'retry' | 'failed';

export interface WorkspaceSyncOptions {
  transport: SyncTransport;
  storage: SyncStorage;
  onState: (state: SyncState) => void;
  debounceMs?: number;
  newKey?: () => string;
  /** Identity of this page's outbox record in storage; one per page load. */
  ownerId?: string;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  now?: () => Date;
}

function knownVersion(versions: ItemVersions, tombstones: ReadonlyMap<string, number>, kind: ItemKind, id: ItemId): number | undefined {
  const live = kind === 'section' ? versions.section[id as keyof ItemVersions['section']] : versions[kind][id as number];
  return live ?? tombstones.get(itemKeyString(kind, id));
}

const isCode = (err: unknown, status: number, code: string): boolean =>
  err instanceof StudioApiError && err.status === status && err.code === code;

function isRetryable(err: unknown): boolean {
  // The original request with this key is still running on the server: wait for it, never re-key (would double-apply).
  if (isCode(err, 409, 'IDEMPOTENCY_IN_PROGRESS')) return true;
  if (err instanceof StudioApiError) {
    // 401: the session expired; the edits wait for the editor to sign in again instead of becoming "rejected" drafts.
    return err.status >= 500 || err.status === 401 || err.status === 408 || err.status === 429;
  }
  return true;
}

export class WorkspaceSync {
  private readonly transport: SyncTransport;
  private readonly storage: SyncStorage;
  private readonly onState: (state: SyncState) => void;
  private readonly debounceMs: number;
  private readonly newKey: () => string;
  private readonly owner: string;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private readonly now: () => Date;

  private baseline: Baseline | null = null;
  private local: WorkspaceData | null = null;
  private drafts: ConflictDraft[] = [];
  private alerts: SyncAlert[] = [];
  /** Keyed batches waiting to be sent, oldest first; normally at most one. Each is re-sent with its own key. */
  private queue: PendingBatch[] = [];
  /** Versions of items seen deleted, so an older copy (a replayed result, a late feed page) never brings them back. */
  private tombstones = new Map<string, number>();
  private needsRefresh = false;
  /** Writes of a committed batch whose results never arrived; the next feed page for those items is reconciled against them. */
  private sentHints = new Map<string, ItemWrite>();
  private chain: Promise<void> = Promise.resolve();
  private inFlight = false;
  private loading = true;
  private loadFailed = false;
  private offline = false;
  private durable = true;
  private released = false;
  private lastError: SyncState['lastError'] = null;
  private lastSyncedAt: string | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private refreshBlockedUntil = 0;
  private refreshFailures = 0;
  private stopped = false;
  private diffMemo: { base: WorkspaceData; local: WorkspaceData; writes: ItemWrite[] } | null = null;

  constructor(opts: WorkspaceSyncOptions) {
    this.transport = opts.transport;
    this.storage = opts.storage;
    this.onState = opts.onState;
    this.debounceMs = opts.debounceMs ?? 400;
    this.newKey = opts.newKey ?? (() => crypto.randomUUID());
    this.owner = opts.ownerId ?? crypto.randomUUID();
    this.setTimer = opts.setTimer ?? // Bound: calling the bare browser timer as a method of this object throws "Illegal invocation".
    (setTimeout.bind(globalThis) as typeof setTimeout);
    this.clearTimer = opts.clearTimer ?? (clearTimeout.bind(globalThis) as typeof clearTimeout);
    this.now = opts.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.released = false;
    this.loading = true;
    this.loadFailed = false;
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
    // A restart of this same page (retry, remount) rebuilds from its own stored record as well, so nothing it had
    // queued or not yet sent is lost to the fresh snapshot.
    this.queue = [];
    const adopted = this.adoptOrphans({ includeOwn: true });
    this.emit();
    if (adopted || this.queue.length > 0) await this.flush();
  }

  /**
   * Ends this page's sync: a final flush sends a keystroke typed just before sign-out or unmount; whatever cannot be
   * sent stays in this page's stored outbox, released so the next page (or another tab) adopts and sends it.
   */
  stop(): Promise<void> {
    this.stopped = true;
    this.cancelDebounce();
    if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
    this.retryTimer = null;
    return this.enqueue(() => this.runFlush(true)).then(() => {
      // A start() since (remount) owns the record again; releasing it would let another tab adopt live work.
      if (this.stopped) this.release();
    });
  }

  /** The page is going away (pagehide): hand the stored outbox over to whichever page starts next. */
  release(): void {
    this.released = true;
    this.persist();
  }

  /** Keeps this page's stored outbox marked alive and adopts outboxes of pages that are gone. */
  heartbeat(): Promise<void> {
    this.persist();
    return this.enqueue(async () => {
      if (!this.baseline || this.stopped) return;
      if (this.adoptOrphans()) await this.runFlush();
    });
  }

  hasUnsavedChanges(): boolean {
    return this.queue.length > 0 || this.inFlight || this.debounceTimer !== null || this.countPending() > 0;
  }

  /**
   * Leaving is safe while the server is reachable: every edit is already in this page's stored outbox and the next
   * page replays it with the same keys. Warn only when unsaved changes cannot be sent now (offline, retrying) or could
   * not be stored in this browser at all.
   */
  shouldWarnBeforeLeaving(): boolean {
    if (!this.hasUnsavedChanges()) return false;
    return !this.durable || this.offline || this.retryTimer !== null;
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
      durable: this.durable,
      alerts: this.alerts,
    };
  }

  dismissAlert(id: string): void {
    if (!this.alerts.some((alert) => alert.id === id)) return;
    this.alerts = this.alerts.filter((alert) => alert.id !== id);
    this.emit();
  }

  edit(next: WorkspaceData | ((current: WorkspaceData) => WorkspaceData)): void {
    if (!this.local || this.stopped) return;
    const value = typeof next === 'function' ? next(this.local) : next;
    if (value === this.local) return;
    this.local = value;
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
      if (current === null) {
        this.addAlert({
          id: `reapply:${draft.id}`,
          message: `${draft.label} no longer exists, so "${draft.fieldLabel}" cannot be re-applied. Your version stays in the list; discard it when you are done with it.`,
        });
        this.emit();
        return;
      }
      const updated = applyFieldUpdates(draft.kind, draft.itemId, current, [{ field: draft.field, next: draft.yours }]);
      this.local = setItemValue(this.local, draft.kind, draft.itemId, updated, 'end');
    }
    this.drafts = this.drafts.filter((d) => d.id !== id);
    this.emit();
    // Sent at once (no debounce): the editor asked for this exact value.
    void this.flush();
  }

  discardDraft(id: string): void {
    if (!this.drafts.some((d) => d.id === id)) return;
    this.drafts = this.drafts.filter((d) => d.id !== id);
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
      const hint = this.sentHints.get(itemKeyString(change.kind, change.id));
      if (hint) this.sentHints.delete(itemKeyString(change.kind, change.id));
      const agreed = hint ? sentBase(hint, baseItem, server) : baseItem;
      const rebased = rebaseItem(change.kind, change.id, agreed, localItem, server);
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
    this.queue = [];
    if (opts.clearDrafts) this.drafts = [];
    this.offline = false;
    this.lastError = null;
    this.loading = false;
    this.loadFailed = false;
    this.lastSyncedAt = this.now().toISOString();
    this.emit();
  }

  // ---- adoption ----------------------------------------------------------------------------------------------

  /**
   * Takes over the stored outboxes of pages that are gone (this tab before a reload, closed or crashed tabs): their
   * keyed batches join the queue and are shown in the local copy at once, and their unsent edits are re-applied
   * against the base they were made from. Returns true when anything was adopted.
   */
  private adoptOrphans(opts: { includeOwn?: boolean } = {}): boolean {
    if (!this.baseline || !this.local) return false;
    let adopted: Adopted;
    try {
      adopted = adoptOutboxes(this.storage, this.owner, this.now().getTime(), opts);
    } catch {
      return false;
    }
    if (isEmptyOutbox(adopted)) return false;
    let local = this.local;
    for (const batch of adopted.queue) {
      for (const write of batch.writes) local = applyWriteOptimistic(local, write);
    }
    const created: ConflictDraft[] = [];
    for (const write of adopted.unsent) {
      const known = knownVersion(this.baseline.versions, this.tombstones, write.kind, write.id);
      const result = rebaseIntent(local, write, known);
      local = result.local;
      for (const conflict of result.conflicts) {
        created.push(this.makeDraft(local, write.kind, write.id, conflict, result.missing ? 'deleted' : 'conflict'));
      }
    }
    this.local = local;
    this.queue = [...this.queue, ...adopted.queue];
    const known = new Set(this.drafts.map((d) => d.id));
    this.drafts = [...this.drafts, ...adopted.drafts.filter((d) => !known.has(d.id))];
    this.alerts = [...this.alerts, ...adopted.alerts.filter((a) => !this.alerts.some((b) => b.id === a.id))];
    this.addDrafts(created);
    return true;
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
      message: 'Something went wrong while saving. Your changes are kept in this browser and will be retried.',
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

  private async runFlush(final = false): Promise<void> {
    if (!this.baseline || !this.local || (this.stopped && !final)) return;
    for (;;) {
      let batch: PendingBatch | undefined = this.queue[0];
      if (!batch && this.needsRefresh) {
        this.needsRefresh = false;
        await this.runRefresh();
        if (!this.baseline || !this.local) return;
      }
      if (!batch) {
        const writes = this.localWrites().slice(0, MAX_BATCH_WRITES);
        if (writes.length === 0) break;
        batch = { key: this.newKey(), writes };
        this.queue = [batch];
      }
      const outcome = await this.sendBatch(batch);
      if (outcome === 'retry') return;
    }
    this.emit();
  }

  private dequeue(batch: PendingBatch): void {
    this.queue = this.queue.filter((queued) => queued !== batch);
  }

  private async sendBatch(batch: PendingBatch): Promise<SendOutcome> {
    this.inFlight = true;
    this.emit();
    let response: BatchResponse;
    try {
      response = parseBatchResponse(await this.transport.postBatch(batch.writes, batch.key));
    } catch (err) {
      this.inFlight = false;
      if (isCode(err, 409, 'IDEMPOTENCY_RESULT_UNAVAILABLE')) {
        // The batch committed but its stored result is too large to replay: learn the outcome from the change feed.
        this.dequeue(batch);
        this.offline = false;
        this.retryAttempt = 0;
        this.lastError = null;
        await this.reconcileViaFeed(batch);
        return 'done';
      }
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
    this.dequeue(batch);
    this.applyResults(batch, response);
    this.lastSyncedAt = this.now().toISOString();
    this.emit();
    return 'done';
  }

  private failBatch(batch: PendingBatch, err: unknown): void {
    const message = err instanceof Error && err.message ? err.message : 'The server rejected this batch of changes.';
    const created: ConflictDraft[] = [];
    this.offline = false;
    this.dequeue(batch);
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
    // Sticky: a later successful save must not hide that these were refused.
    this.addAlert({
      id: `batch:${batch.key}`,
      message: `The server refused ${batch.writes.length} change(s): ${message} They are listed under "Changes not saved".`,
      correlationId: errorReference(err),
    });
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

  private async reconcileViaFeed(batch: PendingBatch): Promise<void> {
    this.sentHints = new Map(batch.writes.map((write) => [itemKeyString(write.kind, write.id), write]));
    try {
      await this.runRefresh();
    } finally {
      // Writes the feed did not mention were refused or left nothing to change: they are still in the local copy and
      // the next batch re-sends them, where the server decides again (and drafts) with a full result.
      this.sentHints = new Map();
    }
  }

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
      if (this.offline) {
        this.offline = false;
        this.lastError = null;
        // Reachable again: send what waited instead of sitting out the retry backoff.
        if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
        this.retryTimer = null;
        this.retryAttempt = 0;
        if (this.queue.length > 0 || this.countPending() > 0) void this.flush();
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
    this.drafts = [...this.drafts.filter((d) => !replaced(d)), ...created];
    if (this.drafts.length > DRAFTS_NOTICE_AT) {
      this.addAlert({
        id: 'drafts-overflow',
        message: `${this.drafts.length} changes are waiting under "Changes not saved". All are kept; re-apply or discard the ones you have dealt with.`,
      });
    }
  }

  private addAlert(alert: SyncAlert): void {
    this.alerts = [...this.alerts.filter((existing) => existing.id !== alert.id), alert];
  }

  // ---- storage -----------------------------------------------------------------------------------------------

  /** Server state this page expects once its queued batches land: the base its unsent edits are recorded against. */
  private sentData(): WorkspaceData | null {
    if (!this.baseline) return null;
    let data = this.baseline.data;
    for (const batch of this.queue) {
      for (const write of batch.writes) data = applyWriteOptimistic(data, write);
    }
    return data;
  }

  /** Writes needed to bring the server to the local copy (the next batch), memoized per baseline/local pair. */
  private localWrites(): ItemWrite[] {
    if (!this.baseline || !this.local) return [];
    if (this.local === this.baseline.data) return [];
    const memo = this.diffMemo;
    if (memo && memo.base === this.baseline.data && memo.local === this.local) return memo.writes;
    const writes = diffWorkspace(this.baseline.data, this.local, this.baseline.versions);
    this.diffMemo = { base: this.baseline.data, local: this.local, writes };
    return writes;
  }

  /** Stores this page's outbox (queued batches, unsent edits, drafts, notices) so a reload or crash loses nothing. */
  private persist(): void {
    if (!this.baseline || !this.local) return;
    const sent = this.sentData() ?? this.baseline.data;
    const unsent = this.queue.length === 0 ? this.localWrites() : diffWorkspace(sent, this.local, this.baseline.versions);
    try {
      writeOutbox(this.storage, {
        v: 3,
        owner: this.owner,
        updatedAt: this.now().getTime(),
        released: this.released,
        queue: this.queue.map(({ key, writes }) => ({ key, writes })),
        unsent,
        drafts: this.drafts,
        alerts: this.alerts,
      });
      this.durable = true;
    } catch {
      this.durable = false;
      if (!this.alerts.some((alert) => alert.id === 'storage')) this.addAlert({ id: 'storage', message: STORAGE_ERROR });
    }
  }

  /** Storage key of this page's outbox record (tests and diagnostics). */
  get outboxKey(): string {
    return outboxKey(this.owner);
  }

  // ---- state -------------------------------------------------------------------------------------------------

  private countPending(): number {
    if (!this.baseline || !this.local) return 0;
    const items = new Set(this.localWrites().map((write) => itemKeyString(write.kind, write.id)));
    for (const batch of this.queue) {
      for (const write of batch.writes) items.add(itemKeyString(write.kind, write.id));
    }
    return items.size;
  }

  private emit(): void {
    this.persist();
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
