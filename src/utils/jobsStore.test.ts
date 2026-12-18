import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JobListResponse, JobView } from '../types/jobs';
import { makeJob } from './jobFixture';
import { createJobsStore, type JobTransition } from './jobsStore';

function harness(initial: JobListResponse | (() => Promise<JobListResponse>)) {
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let visible = true;
  let listCalls = 0;
  const lists: Array<{ before?: string }> = [];
  let impl: () => Promise<JobListResponse> = typeof initial === 'function' ? initial : async () => initial;
  const gets: Record<string, JobView> = {};
  const store = createJobsStore({
    api: {
      list: (async (opts?: { before?: string }) => {
        listCalls += 1;
        lists.push(opts ?? {});
        return impl();
      }) as never,
      get: (async (id: string) => gets[id]) as never,
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    isVisible: () => visible,
    now: () => 0,
  });
  const pending = () => timers.filter((t) => !t.cleared);
  return {
    store,
    timers,
    pending,
    gets,
    lists,
    calls: () => listCalls,
    setVisible: (v: boolean) => {
      visible = v;
    },
    setImpl: (fn: () => Promise<JobListResponse>) => {
      impl = fn;
    },
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const running = makeJob({ id: 'a', state: 'running', step: 'narration' });
const list = (active: JobView[], recent: JobView[] = [], olderCursor: string | null = null): JobListResponse => ({ active, recent, olderCursor });

test('schedules 2s with active jobs, nothing when idle, 15s with tray open', async () => {
  const h = harness(list([running]));
  h.store.start();
  await flush();
  assert.equal(h.calls(), 1);
  assert.deepEqual(h.pending().map((t) => t.ms), [2000]);

  const idle = harness(list([]));
  idle.store.start();
  await flush();
  assert.equal(idle.pending().length, 0);
  idle.store.setTrayOpen(true);
  assert.deepEqual(idle.pending().map((t) => t.ms), [15000]);
});

test('hidden tab schedules nothing; becoming visible fetches immediately', async () => {
  const h = harness(list([running]));
  h.setVisible(false);
  h.store.start();
  await flush();
  assert.equal(h.pending().length, 0);
  h.setVisible(true);
  h.store.handleVisibilityChange();
  await flush();
  assert.equal(h.calls(), 2);
  assert.deepEqual(h.pending().map((t) => t.ms), [2000]);
});

test('track schedules a 2s poll even when the list has no active jobs', async () => {
  const h = harness(list([]));
  h.store.start();
  await flush();
  assert.equal(h.pending().length, 0);
  h.store.track(running);
  assert.deepEqual(h.pending().map((t) => t.ms), [2000]);
  assert.equal(h.store.getSnapshot().active.length, 1);
});

test('terminal transition fires exactly once; first-seen terminal fires none', async () => {
  const h = harness(list([running]));
  const seen: JobTransition[] = [];
  h.store.onTransition((t) => seen.push(t));
  h.store.start();
  await flush();
  const done = { ...running, state: 'succeeded' as const };
  h.setImpl(async () => list([], [done, makeJob({ id: 'old', state: 'failed' })]));
  await h.store.refresh();
  await h.store.refresh();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].from, 'running');
  assert.equal(seen[0].to, 'succeeded');
  assert.equal(seen[0].job.id, 'a');
});

test('three failures set pollingLost; success clears it', async () => {
  const h = harness(list([running]));
  h.store.start();
  await flush();
  h.setImpl(async () => {
    throw new Error('down');
  });
  await h.store.refresh();
  await h.store.refresh();
  assert.equal(h.store.getSnapshot().pollingLost, false);
  assert.deepEqual(h.pending().map((t) => t.ms), [2000]);
  await h.store.refresh();
  assert.equal(h.store.getSnapshot().pollingLost, true);
  h.setImpl(async () => list([running]));
  await h.store.refresh();
  assert.equal(h.store.getSnapshot().pollingLost, false);
  assert.equal(h.store.getSnapshot().error, null);
});

test('loadOlder appends the next page', async () => {
  const r1 = makeJob({ id: 'r1', state: 'succeeded' });
  const r2 = makeJob({ id: 'r2', state: 'succeeded' });
  const h = harness(list([], [r1], 'c1'));
  h.store.start();
  await flush();
  h.setImpl(async () => list([], [r2], null));
  await h.store.loadOlder();
  assert.deepEqual(h.lists.at(-1), { before: 'c1' });
  const snap = h.store.getSnapshot();
  assert.deepEqual(snap.recent.map((j) => j.id), ['r1', 'r2']);
  assert.equal(snap.olderCursor, null);
});

test('snapshot reference is stable until state changes', async () => {
  const h = harness(list([]));
  const a = h.store.getSnapshot();
  assert.equal(h.store.getSnapshot(), a);
  h.store.start();
  await flush();
  assert.notEqual(h.store.getSnapshot(), a);
  const b = h.store.getSnapshot();
  assert.equal(h.store.getSnapshot(), b);
});

test('unseenAttention counts own failed jobs from transitions until seen', async () => {
  const h = harness(list([running]));
  h.store.setCurrentUser('u1');
  h.store.start();
  await flush();
  h.setImpl(async () => list([], [{ ...running, state: 'failed' }]));
  await h.store.refresh();
  assert.equal(h.store.getSnapshot().unseenAttention, 1);
  h.store.markAttentionSeen();
  assert.equal(h.store.getSnapshot().unseenAttention, 0);
});

test('stop clears timers', async () => {
  const h = harness(list([running]));
  h.store.start();
  await flush();
  h.store.stop();
  assert.equal(h.pending().length, 0);
});
