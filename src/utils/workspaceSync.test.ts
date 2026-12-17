import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BAN_LIST, INITIAL_AB_HYPOTHESES, INITIAL_LEARNED_HOOKS, INITIAL_LEARNED_TEMPLATES, INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from '../data/sampleRun';
import { CONTENT_PILLARS, createInitialTopics } from '../data/topics';
import {
  SECTION_NAMES, type BatchResponse, type ChangeFeed, type ItemChange, type ItemId, type ItemKind, type ItemVersions,
  type ItemWrite, type ItemWriteResult, type WorkspaceData, type WorkspaceSnapshot,
} from '../types/storage';
import { StudioApiError } from './apiError';
import { mergeItem, type StoredItemState } from './itemMerge';
import { itemValue } from './workspaceDiff';
import {
  DRAFTS_STORAGE_KEY, PENDING_STORAGE_KEY, REFRESH_INTERVAL_MS, WorkspaceSync, attachBrowserTriggers,
  type SyncState, type SyncTransport,
} from './workspaceSync';

function seedData(): WorkspaceData {
  return structuredClone({
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS,
    runs: { 13: SAMPLE_RUN_TOPIC_13 },
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  }) as WorkspaceData;
}

const keyOf = (kind: ItemKind, id: ItemId) => `${kind}:${id}`;

class FakeServer implements SyncTransport {
  items = new Map<string, StoredItemState>();
  log: Array<{ seq: number; change: ItemChange }> = [];
  seq = 0;
  batches: Array<{ writes: ItemWrite[]; key: string }> = [];
  failures: unknown[] = [];
  gate: Promise<void> | null = null;
  snapshotError: unknown = null;
  keyCount = 0;
  replay = new Map<string, BatchResponse>();

  constructor(readonly data: WorkspaceData) {
    for (const t of data.topics) this.items.set(keyOf('topic', t.id), { value: t, version: 2, deleted: false });
    for (const p of data.pillars) this.items.set(keyOf('pillar', p.id), { value: p, version: 1, deleted: false });
    for (const [id, r] of Object.entries(data.runs)) this.items.set(keyOf('run', Number(id)), { value: r, version: 4, deleted: false });
    for (const name of SECTION_NAMES) this.items.set(keyOf('section', name), { value: data[name], version: 1, deleted: false });
  }

  private assemble(): WorkspaceData {
    const topics = [...this.items].filter(([k, v]) => k.startsWith('topic:') && !v.deleted).map(([, v]) => v.value) as WorkspaceData['topics'];
    const pillars = [...this.items].filter(([k, v]) => k.startsWith('pillar:') && !v.deleted).map(([, v]) => v.value) as WorkspaceData['pillars'];
    const runs: WorkspaceData['runs'] = {};
    for (const [k, v] of this.items) if (k.startsWith('run:') && !v.deleted) runs[Number(k.slice(4))] = v.value as WorkspaceData['runs'][number];
    const g = (n: string) => this.items.get(keyOf('section', n as never))!.value;
    return {
      topics, pillars, runs, learnedHooks: g('learnedHooks'), learnedTemplates: g('learnedTemplates'), banList: g('banList'),
      abHypotheses: g('abHypotheses'), monetization: g('monetization'),
    } as WorkspaceData;
  }

  private versions(): ItemVersions {
    const v: ItemVersions = { topic: {}, pillar: {}, run: {}, section: {} };
    for (const [k, s] of this.items) {
      if (s.deleted) continue;
      const [kind, id] = k.split(':');
      if (kind === 'section') v.section[id as keyof ItemVersions['section']] = s.version;
      else v[kind as 'topic' | 'pillar' | 'run'][Number(id)] = s.version;
    }
    return v;
  }

  async fetchSnapshot(): Promise<WorkspaceSnapshot> {
    if (this.snapshotError) throw this.snapshotError;
    return structuredClone({ workspace: this.assemble(), versions: this.versions(), cursor: String(this.seq) });
  }

  async fetchChanges(since: string): Promise<ChangeFeed> {
    const pending = this.log.filter((e) => e.seq > Number(since));
    const page = pending.slice(0, 2);
    return structuredClone({
      cursor: String(page.length ? page[page.length - 1].seq : this.seq),
      changes: page.map((e) => e.change),
      hasMore: pending.length > page.length,
    });
  }

  /** Simulates another editor's committed edit. */
  external(kind: ItemKind, id: ItemId, mutate: (value: Record<string, unknown>) => void): void {
    const cur = this.items.get(keyOf(kind, id))!;
    const value = structuredClone(cur.value) as Record<string, unknown>;
    mutate(value);
    this.commit(kind, id, value, false);
  }

  externalDelete(kind: ItemKind, id: ItemId): void {
    this.commit(kind, id, null, true);
  }

  private commit(kind: ItemKind, id: ItemId, value: unknown | null, deleted: boolean): number {
    const cur = this.items.get(keyOf(kind, id));
    const version = (cur?.version ?? 0) + 1;
    this.items.set(keyOf(kind, id), { value, version, deleted });
    this.seq += 1;
    this.log.push({ seq: this.seq, change: { kind, id, version, deleted, value } });
    return version;
  }

  async postBatch(writes: ItemWrite[], key: string): Promise<BatchResponse> {
    this.batches.push({ writes: structuredClone(writes), key });
    if (this.gate) await this.gate;
    const failure = this.failures.shift();
    if (failure) throw failure;
    const replay = this.replay.get(key);
    if (replay) return replay;
    const results: ItemWriteResult[] = writes.map((w) => {
      const cur = this.items.get(keyOf(w.kind, w.id)) ?? null;
      const out = mergeItem(w.kind, w.id, cur, w);
      if (out.status === 'rejected') return { status: 'rejected', kind: w.kind, id: w.id, error: out.error };
      if (out.status === 'unchanged') {
        return { status: 'unchanged', kind: w.kind, id: w.id, version: cur?.version ?? 0, deleted: !!cur?.deleted, value: cur?.value ?? null };
      }
      if (out.status === 'conflict') {
        return { status: 'conflict', kind: w.kind, id: w.id, version: cur?.version ?? 0, deleted: !!cur?.deleted, value: cur?.value ?? null, conflicts: out.conflicts };
      }
      const version = this.commit(w.kind, w.id, out.value, out.deleted);
      return { status: 'applied', kind: w.kind, id: w.id, version, deleted: out.deleted, value: out.value };
    });
    const response = structuredClone({ results, cursor: String(this.seq) });
    this.replay.set(key, response);
    return response;
  }
}

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

class Timers {
  next = 1;
  tasks = new Map<number, { fn: () => void; ms: number }>();
  setTimer = ((fn: () => void, ms: number) => { const id = this.next++; this.tasks.set(id, { fn, ms }); return id; }) as unknown as typeof setTimeout;
  clearTimer = ((id: number) => { this.tasks.delete(id); }) as unknown as typeof clearTimeout;
  pendingDelays() { return [...this.tasks.values()].map((t) => t.ms); }
  async runAll() {
    const batch = [...this.tasks.entries()];
    this.tasks.clear();
    for (const [, t] of batch) t.fn();
    await settle();
  }
}

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

function setup(opts: { server?: FakeServer; storage?: MemoryStorage; timers?: Timers } = {}) {
  const server = opts.server ?? new FakeServer(seedData());
  const storage = opts.storage ?? new MemoryStorage();
  const timers = opts.timers ?? new Timers();
  const states: SyncState[] = [];
  const sync = new WorkspaceSync({
    transport: server, storage, onState: (s) => states.push(s), debounceMs: 400, newKey: () => `key-${++server.keyCount}`,
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, now: () => new Date('2026-12-16T10:00:00.000Z'),
  });
  return { server, storage, timers, sync, states };
}

const titleOf = (s: WorkspaceSync, id: number) => s.getState().data!.topics.find((t) => t.id === id)!.title;
function editTopic(s: WorkspaceSync, id: number, patch: Record<string, unknown>) {
  s.edit((d) => ({ ...d, topics: d.topics.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}

test('start loads the snapshot', async () => {
  const { sync, server } = setup();
  await sync.start();
  assert.equal(sync.getState().status, 'ready');
  assert.deepEqual(sync.getState().data?.topics.map((t) => t.id), server.data.topics.map((t) => t.id));
});

test('start failure surfaces a blocking error and never falls back to local data', async () => {
  const { sync, server } = setup();
  server.snapshotError = new Error('boom');
  await sync.start();
  const state = sync.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.data, null);
  assert.equal(state.lastError?.message, 'The studio could not load the workspace from the server.');
});

test('edit then flush sends one update write with a key and keeps the edit', async () => {
  const { sync, server } = setup();
  await sync.start();
  editTopic(sync, 13, { title: 'Edited title' });
  await sync.flush();
  assert.equal(server.batches.length, 1);
  assert.equal(server.batches[0].writes.length, 1);
  assert.equal(server.batches[0].writes[0].op, 'update');
  assert.equal(server.batches[0].key, 'key-1');
  assert.equal(titleOf(sync, 13), 'Edited title');
  assert.equal(sync.getState().pendingCount, 0);
  // baseline version advanced: a second edit uses baseVersion 3
  editTopic(sync, 13, { title: 'Again' });
  await sync.flush();
  const second = server.batches[1].writes[0];
  assert.equal(second.op === 'update' && second.baseVersion, 3);
});

test('debounced edit flushes via the timer', async () => {
  const { sync, server, timers } = setup();
  await sync.start();
  editTopic(sync, 13, { title: 'Debounced' });
  assert.deepEqual(timers.pendingDelays(), [400]);
  await timers.runAll();
  assert.equal(server.batches.length, 1);
});

test('a persisted pending batch is re-sent first with its original key', async () => {
  const first = setup();
  await first.sync.start();
  first.server.failures.push(new Error('network'));
  editTopic(first.sync, 13, { title: 'Offline edit' });
  await first.sync.flush();
  assert.equal(first.sync.getState().status, 'offline');
  const stored = JSON.parse(first.storage.getItem(PENDING_STORAGE_KEY)!) as { key: string };
  assert.equal(stored.key, 'key-1');
  // Reload: new engine, same storage and server.
  const second = setup({ server: first.server, storage: first.storage });
  await second.sync.start();
  const resent = first.server.batches[first.server.batches.length - 1];
  assert.equal(resent.key, 'key-1');
  assert.equal(first.storage.getItem(PENDING_STORAGE_KEY), null);
  assert.equal(titleOf(second.sync, 13), 'Offline edit');
});

test('edits during an in-flight batch go in a second batch, never concurrently', async () => {
  const { sync, server } = setup();
  await sync.start();
  let release!: () => void;
  server.gate = new Promise<void>((r) => { release = r; });
  editTopic(sync, 13, { title: 'First' });
  const flushing = sync.flush();
  await settle();
  assert.equal(server.batches.length, 1);
  editTopic(sync, 13, { learningPearl: 'Second pearl' });
  const second = sync.flush();
  await settle();
  assert.equal(server.batches.length, 1);
  server.gate = null;
  release();
  await Promise.all([flushing, second]);
  assert.equal(server.batches.length, 2);
  assert.equal(server.batches[1].key, 'key-2');
  assert.equal(sync.getState().pendingCount, 0);
  assert.equal(titleOf(sync, 13), 'First');
});

test('a same-field conflict becomes a draft, shows theirs, and other fields still save', async () => {
  const { sync, server } = setup();
  await sync.start();
  server.external('topic', 13, (v) => { v.title = 'Their title'; });
  editTopic(sync, 13, { title: 'My title', learningPearl: 'My pearl' });
  await sync.flush();
  const state = sync.getState();
  assert.equal(state.drafts.length, 1);
  const draft = state.drafts[0];
  assert.equal(draft.kind, 'topic');
  assert.equal(draft.itemId, 13);
  assert.equal(draft.field, 'title');
  assert.equal(draft.yours, 'My title');
  assert.equal(draft.theirs, 'Their title');
  assert.equal(titleOf(sync, 13), 'Their title');
  const stored = server.items.get('topic:13')!.value as { learningPearl: string; title: string };
  assert.equal(stored.title, 'Their title');
  assert.equal(stored.learningPearl, 'My pearl');
  assert.equal(state.pendingCount, 0);
});

test('a rejected write reverts the item and records a draft with the message', async () => {
  const { sync, server } = setup();
  await sync.start();
  const original = titleOf(sync, 13);
  const realPost = server.postBatch.bind(server);
  server.postBatch = async (writes, key) => {
    const res = await realPost(writes, key);
    return { ...res, results: res.results.map((r) => ({ status: 'rejected', kind: r.kind, id: r.id, error: 'Title is not allowed.' })) as ItemWriteResult[] };
  };
  editTopic(sync, 13, { title: 'Bad title' });
  await sync.flush();
  assert.equal(titleOf(sync, 13), original);
  const draft = sync.getState().drafts[0];
  assert.equal(draft.reason, 'rejected');
  assert.equal(draft.message, 'Title is not allowed.');
  assert.equal(draft.yours, 'Bad title');
});

test('refresh merges a remote change to an untouched field and preserves unsent edits on others', async () => {
  const { sync, server } = setup();
  await sync.start();
  editTopic(sync, 13, { learningPearl: 'Unsent pearl' });
  server.external('topic', 13, (v) => { v.title = 'Remote title'; });
  await sync.refresh();
  assert.equal(titleOf(sync, 13), 'Remote title');
  const topic = sync.getState().data!.topics.find((t) => t.id === 13)!;
  assert.equal(topic.learningPearl, 'Unsent pearl');
  assert.equal(sync.getState().drafts.length, 0);
});

test('refresh with a clash on a locally edited field creates a draft and shows theirs', async () => {
  const { sync, server } = setup();
  await sync.start();
  editTopic(sync, 13, { title: 'Local title' });
  server.external('topic', 13, (v) => { v.title = 'Remote title'; });
  await sync.refresh();
  assert.equal(titleOf(sync, 13), 'Remote title');
  const draft = sync.getState().drafts[0];
  assert.equal(draft.field, 'title');
  assert.equal(draft.yours, 'Local title');
  assert.equal(draft.theirs, 'Remote title');
});

test('remote delete of an item with unsent edits drafts the whole item', async () => {
  const { sync, server } = setup();
  await sync.start();
  const victim = server.data.topics[server.data.topics.length - 1].id;
  editTopic(sync, victim, { title: 'Edited then deleted' });
  server.externalDelete('topic', victim);
  await sync.refresh();
  assert.equal(sync.getState().data!.topics.some((t) => t.id === victim), false);
  const draft = sync.getState().drafts[0];
  assert.equal(draft.field, '$item');
  assert.equal(draft.reason, 'deleted');
});

test('reapplyDraft writes yours back and flushes; discardDraft removes; drafts persist across instances', async () => {
  const { sync, server, storage } = setup();
  await sync.start();
  server.external('topic', 13, (v) => { v.title = 'Their title'; });
  editTopic(sync, 13, { title: 'My title' });
  await sync.flush();
  const reloaded = setup({ server, storage });
  await reloaded.sync.start();
  assert.equal(reloaded.sync.getState().drafts.length, 1);
  const id = reloaded.sync.getState().drafts[0].id;
  reloaded.sync.reapplyDraft(id);
  await reloaded.sync.flush();
  assert.equal(reloaded.sync.getState().drafts.length, 0);
  assert.equal(titleOf(reloaded.sync, 13), 'My title');
  assert.equal((server.items.get('topic:13')!.value as { title: string }).title, 'My title');

  server.external('topic', 13, (v) => { v.title = 'Third'; });
  editTopic(reloaded.sync, 13, { title: 'Fourth' });
  await reloaded.sync.flush();
  const d = reloaded.sync.getState().drafts[0];
  reloaded.sync.discardDraft(d.id);
  assert.equal(reloaded.sync.getState().drafts.length, 0);
  assert.equal(storage.getItem(DRAFTS_STORAGE_KEY), null);
});

test('network failure goes offline, keeps pending, retries with backoff and the same key', async () => {
  const { sync, server, storage, timers } = setup();
  await sync.start();
  server.failures.push(new TypeError('net'), new StudioApiError('down', { status: 503 }));
  editTopic(sync, 13, { title: 'Retry me' });
  await sync.flush();
  assert.equal(sync.getState().status, 'offline');
  assert.ok(storage.getItem(PENDING_STORAGE_KEY));
  assert.deepEqual(timers.pendingDelays(), [2000]);
  await timers.runAll();
  assert.equal(sync.getState().status, 'offline');
  assert.deepEqual(timers.pendingDelays(), [5000]);
  await timers.runAll();
  assert.equal(sync.getState().status, 'ready');
  assert.equal(storage.getItem(PENDING_STORAGE_KEY), null);
  assert.deepEqual(server.batches.map((b) => b.key), ['key-1', 'key-1', 'key-1']);
});

test('a whole-batch 400 drafts every item, clears pending and reports the correlation id', async () => {
  const { sync, server, storage } = setup();
  await sync.start();
  const correlationId = '3f2b8c1e-9a4d-4e2b-8f1a-0c9d7e6b5a43';
  server.failures.push(new StudioApiError('Invalid batch.', { status: 400, correlationId, code: 'INVALID_ITEM' }));
  const original = titleOf(sync, 13);
  editTopic(sync, 13, { title: 'Nope' });
  await sync.flush();
  const state = sync.getState();
  assert.equal(state.drafts.length, 1);
  assert.equal(state.drafts[0].yours, 'Nope');
  assert.equal(titleOf(sync, 13), original);
  assert.equal(storage.getItem(PENDING_STORAGE_KEY), null);
  assert.equal(state.lastError?.correlationId, correlationId);
});

test('refresh follows hasMore until the feed is drained', async () => {
  const { sync, server } = setup();
  await sync.start();
  for (const id of [13, 14, 15, 16, 17]) server.external('topic', id, (v) => { v.title = `T${id}`; });
  await sync.refresh();
  for (const id of [13, 14, 15, 16, 17]) assert.equal(titleOf(sync, id), `T${id}`);
});

test('more than 200 writes are split into chunks with their own keys', async () => {
  const { sync, server } = setup();
  await sync.start();
  const base = sync.getState().data!;
  const extra = Array.from({ length: 450 }, (_, i) => ({ ...base.topics[0], id: 1000 + i, topicCode: `X${1000 + i}`, title: `New ${i}` }));
  sync.edit({ ...base, topics: [...base.topics, ...extra] });
  await sync.flush();
  assert.deepEqual(server.batches.map((b) => b.writes.length), [200, 200, 50]);
  assert.equal(new Set(server.batches.map((b) => b.key)).size, 3);
  assert.equal(itemValue(sync.getState().data!, 'topic', 1449) !== null, true);
});

test('stop cancels timers', async () => {
  const { sync, timers } = setup();
  await sync.start();
  editTopic(sync, 13, { title: 'x' });
  assert.equal(timers.tasks.size, 1);
  sync.stop();
  assert.equal(timers.tasks.size, 0);
});

test('attachBrowserTriggers refreshes on focus, online and visible, and polls only while visible', async () => {
  const calls: string[] = [];
  const sync = { refresh: async () => { calls.push('refresh'); } } as unknown as WorkspaceSync;
  const winHandlers = new Map<string, () => void>();
  const docHandlers = new Map<string, () => void>();
  const intervals = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (t: string, fn: () => void) => void docHandlers.set(t, fn),
    removeEventListener: (t: string) => void docHandlers.delete(t),
  };
  const win = {
    addEventListener: (t: string, fn: () => void) => void winHandlers.set(t, fn),
    removeEventListener: (t: string) => void winHandlers.delete(t),
    setInterval: (fn: () => void, ms: number) => { const id = nextId++; intervals.set(id, { fn, ms }); return id; },
    clearInterval: (id: number) => void intervals.delete(id),
  };
  const detach = attachBrowserTriggers(sync, win as never, doc as never);
  assert.equal([...intervals.values()][0].ms, REFRESH_INTERVAL_MS);
  winHandlers.get('focus')!();
  winHandlers.get('online')!();
  assert.equal(calls.length, 2);
  doc.visibilityState = 'hidden';
  docHandlers.get('visibilitychange')!();
  assert.equal(intervals.size, 0);
  doc.visibilityState = 'visible';
  docHandlers.get('visibilitychange')!();
  assert.equal(calls.length, 3);
  assert.equal(intervals.size, 1);
  detach();
  assert.equal(intervals.size, 0);
  assert.equal(winHandlers.size + docHandlers.size, 0);
});

test('the engine never touches the legacy whole-workspace storage key', async () => {
  const { sync, storage } = setup();
  const seen: string[] = [];
  const spy = { getItem: (k: string) => { seen.push(k); return storage.getItem(k); }, setItem: (k: string, v: string) => { seen.push(k); storage.setItem(k, v); }, removeItem: (k: string) => { seen.push(k); storage.removeItem(k); } };
  const probe = setup({ storage: spy as unknown as MemoryStorage });
  await probe.sync.start();
  editTopic(probe.sync, 13, { title: 'z' });
  await probe.sync.flush();
  assert.ok(!seen.includes('mustangmation_studio_workspace_v1'));
  void sync;
});

// ---- review fixes (02-REVIEW-C) -------------------------------------------------------------------------------

function gate(server: FakeServer): () => void {
  let release!: () => void;
  server.gate = new Promise<void>((r) => { release = r; });
  return () => { server.gate = null; release(); };
}

const topicOf = (s: WorkspaceSync, id: number) => s.getState().data!.topics.find((t) => t.id === id);

test('CR-1: a batch never moves the feed cursor past another editor\'s unseen change', async () => {
  const { sync, server } = setup();
  await sync.start();
  server.external('topic', 14, (v) => { v.title = 'Remote title'; });
  editTopic(sync, 13, { title: 'My save' });
  await sync.flush();
  await sync.refresh();
  assert.equal(titleOf(sync, 14), 'Remote title');
  assert.equal(titleOf(sync, 13), 'My save');
});

test('CR-3: a rejected write rolls back only its own fields; an in-flight edit to another field survives', async () => {
  const { sync, server } = setup();
  await sync.start();
  const original = titleOf(sync, 13);
  const realPost = server.postBatch.bind(server);
  // The server refuses (and does not store) any write that carries a title.
  server.postBatch = async (writes, key) => {
    const titled = writes.some((w) => w.op === 'update' && w.changes.some((c) => c.field === 'title'));
    if (!titled) return realPost(writes, key);
    server.batches.push({ writes: structuredClone(writes), key });
    if (server.gate) await server.gate;
    return { cursor: String(server.seq), results: writes.map((w) => ({ status: 'rejected', kind: w.kind, id: w.id, error: 'Title is not allowed.' })) as ItemWriteResult[] };
  };
  const open = gate(server);
  editTopic(sync, 13, { title: 'Bad title' });
  const flushing = sync.flush();
  await settle();
  editTopic(sync, 13, { learningPearl: 'Typed during the flight' });
  open();
  await flushing;
  assert.equal(titleOf(sync, 13), original);
  assert.equal(topicOf(sync, 13)!.learningPearl, 'Typed during the flight');
  assert.deepEqual(sync.getState().drafts.map((d) => d.field), ['title']);
});

test('CR-3: a whole-batch 4xx rolls back only the written fields', async () => {
  const { sync, server } = setup();
  await sync.start();
  const original = titleOf(sync, 13);
  const open = gate(server);
  server.failures.push(new StudioApiError('Invalid batch.', { status: 400, code: 'INVALID_ITEM' }));
  editTopic(sync, 13, { title: 'Nope' });
  const flushing = sync.flush();
  await settle();
  editTopic(sync, 13, { learningPearl: 'Pearl during flight' });
  open();
  await flushing;
  await sync.flush();
  assert.equal(titleOf(sync, 13), original);
  assert.equal(topicOf(sync, 13)!.learningPearl, 'Pearl during flight');
  assert.deepEqual(sync.getState().drafts.map((d) => d.field), ['title']);
  assert.equal((server.items.get('topic:13')!.value as { learningPearl: string }).learningPearl, 'Pearl during flight');
});

test('WR-01: typing more in the same field during a save is not a self-conflict', async () => {
  const { sync, server } = setup();
  await sync.start();
  const open = gate(server);
  editTopic(sync, 13, { title: 'Hel' });
  const flushing = sync.flush();
  await settle();
  editTopic(sync, 13, { title: 'Hello' });
  open();
  await flushing;
  assert.equal(titleOf(sync, 13), 'Hello');
  assert.equal(sync.getState().drafts.length, 0);
  await sync.flush();
  const last = server.batches[server.batches.length - 1].writes[0];
  assert.ok(last.op === 'update');
  assert.deepEqual(last.op === 'update' && last.changes.map((c) => [c.field, c.base, c.next]), [['title', 'Hel', 'Hello']]);
  assert.equal((server.items.get('topic:13')!.value as { title: string }).title, 'Hello');
  assert.equal(sync.getState().drafts.length, 0);
});

/** Commits the batch on the server but loses the response, like a proxy timeout after commit. */
function loseNextResponse(server: FakeServer): void {
  const realPost = server.postBatch.bind(server);
  let armed = true;
  server.postBatch = async (writes, key) => {
    const res = await realPost(writes, key);
    if (armed) {
      armed = false;
      throw new TypeError('network');
    }
    return res;
  };
}

test('IN-01: a stale replayed result never resurrects an item deleted meanwhile (same session)', async () => {
  const { sync, server, timers } = setup();
  await sync.start();
  const victim = server.data.topics[server.data.topics.length - 1].id;
  loseNextResponse(server);
  editTopic(sync, victim, { title: 'Edited then deleted' });
  await sync.flush();
  assert.equal(sync.getState().status, 'offline');
  server.externalDelete('topic', victim);
  await sync.refresh();
  await timers.runAll();
  assert.equal(topicOf(sync, victim), undefined);
  await sync.refresh();
  assert.equal(topicOf(sync, victim), undefined);
});

test('IN-01: a stale replayed result never resurrects an item deleted meanwhile (after reload)', async () => {
  const first = setup();
  await first.sync.start();
  const victim = first.server.data.topics[first.server.data.topics.length - 1].id;
  loseNextResponse(first.server);
  editTopic(first.sync, victim, { title: 'Edited then deleted' });
  await first.sync.flush();
  first.sync.stop();
  first.server.externalDelete('topic', victim);
  const second = setup({ server: first.server, storage: first.storage });
  await second.sync.start();
  await settle();
  assert.equal(topicOf(second.sync, victim), undefined);
  assert.equal(second.server.items.get(`topic:${victim}`)!.deleted, true);
});

test('WR-07: an unexpected throw inside the sync queue clears "saving" and surfaces an error', async () => {
  const { sync, server, timers } = setup();
  await sync.start();
  const realPost = server.postBatch.bind(server);
  let poison = true;
  server.postBatch = async (writes, key) => {
    const res = await realPost(writes, key);
    if (!poison) return res;
    poison = false;
    const hostile = { get title(): string { throw new Error('boom'); } };
    return { ...res, results: res.results.map((r) => ({ ...r, value: hostile })) as ItemWriteResult[] };
  };
  editTopic(sync, 13, { title: 'Survives' });
  await sync.flush();
  const state = sync.getState();
  assert.ok(state.lastError, 'an error is shown instead of a silent stall');
  assert.equal(titleOf(sync, 13), 'Survives');
  assert.deepEqual(timers.pendingDelays(), [2000], 'a retry is scheduled');
  await timers.runAll();
  assert.equal(sync.getState().status, 'ready');
  assert.equal(sync.getState().lastError, null);
  assert.equal((server.items.get('topic:13')!.value as { title: string }).title, 'Survives');
});

test('WR-07: a snapshot that is not a workspace is a load error with retry, never endless loading', async () => {
  const { sync, server } = setup();
  server.fetchSnapshot = async () => ({}) as WorkspaceSnapshot;
  await sync.start();
  const state = sync.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.data, null);
  assert.ok(state.lastError?.message);
});

test('WR-07: an unreadable batch response is retried with the same key', async () => {
  const { sync, server, timers } = setup();
  await sync.start();
  const realPost = server.postBatch.bind(server);
  let garbage = true;
  server.postBatch = async (writes, key) => {
    const res = await realPost(writes, key);
    if (!garbage) return res;
    garbage = false;
    return {} as BatchResponse;
  };
  editTopic(sync, 13, { title: 'Retry after garbage' });
  await sync.flush();
  assert.equal(sync.getState().status, 'offline');
  await timers.runAll();
  assert.equal(sync.getState().status, 'ready');
  assert.deepEqual(server.batches.map((b) => b.key), ['key-1', 'key-1']);
  assert.equal(titleOf(sync, 13), 'Retry after garbage');
});
