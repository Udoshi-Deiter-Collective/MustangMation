import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JobListResponse, JobView } from '../types/jobs';
import { StudioApiError } from './apiError';
import { makeJob } from './jobFixture';
import { createJobsStore, RECENT_PAGE_SIZE, selectControlJob, TRACKED_FETCH_MAX_FAILURES, type JobTransition } from './jobsStore';

function harness(initial: JobListResponse | (() => Promise<JobListResponse>)) {
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let visible = true;
  let listCalls = 0;
  const lists: Array<{ before?: string }> = [];
  let impl: () => Promise<JobListResponse> = typeof initial === 'function' ? initial : async () => initial;
  const gets: Record<string, JobView> = {};
  let getCalls = 0;
  let clock = 0;
  let getImpl: (id: string) => Promise<JobView> = async (id) => gets[id];
  const store = createJobsStore({
    api: {
      list: (async (opts?: { before?: string }) => {
        listCalls += 1;
        lists.push(opts ?? {});
        return impl();
      }) as never,
      get: (async (id: string) => {
        getCalls += 1;
        return getImpl(id);
      }) as never,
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
    now: () => clock,
  });
  const pending = () => timers.filter((t) => !t.cleared);
  return {
    store,
    timers,
    pending,
    gets,
    lists,
    calls: () => listCalls,
    getCalls: () => getCalls,
    setGet: (fn: (id: string) => Promise<JobView>) => {
      getImpl = fn;
    },
    advance: (ms: number) => {
      clock += ms;
    },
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

test('a tracked job that is gone (404) is dropped and polling stops (P3 WR-08)', async () => {
  const h = harness(list([]));
  h.setGet(async () => {
    throw new StudioApiError('Job not found.', { status: 404, code: 'JOB_NOT_FOUND' });
  });
  h.store.start();
  await flush();
  h.store.track(makeJob({ id: 'purged', state: 'running' }));
  await h.store.refresh();
  assert.equal(h.getCalls(), 1);
  assert.equal(h.store.getSnapshot().byId.purged, undefined);
  assert.equal(h.pending().length, 0);
  await h.store.refresh();
  assert.equal(h.getCalls(), 1);
});

test('a tracked job that keeps failing backs off, then stops being polled (P3 WR-08)', async () => {
  const h = harness(list([]));
  h.setGet(async () => {
    throw new Error('server error');
  });
  h.store.start();
  await flush();
  h.store.track(makeJob({ id: 'flaky', state: 'running' }));
  await h.store.refresh();
  assert.equal(h.getCalls(), 1);
  // Backed off: the next timer is longer than the 2 s active poll, and an early poll does not GET it again.
  assert.deepEqual(h.pending().map((t) => t.ms), [4000]);
  await h.store.refresh();
  assert.equal(h.getCalls(), 1);
  for (let attempt = 2; attempt <= TRACKED_FETCH_MAX_FAILURES; attempt += 1) {
    h.advance(60_000);
    await h.store.refresh();
    assert.equal(h.getCalls(), attempt);
  }
  // Given up: nothing left to poll.
  assert.equal(h.pending().length, 0);
  h.advance(60_000);
  await h.store.refresh();
  assert.equal(h.getCalls(), TRACKED_FETCH_MAX_FAILURES);
});

test('tracking a terminal copy removes the job from Active (P3 WR-08)', async () => {
  const queued = makeJob({ id: 'q', state: 'queued', step: 'queued' });
  const h = harness(list([queued]));
  h.store.start();
  await flush();
  assert.deepEqual(h.store.getSnapshot().active.map((j) => j.id), ['q']);
  h.store.track({ ...queued, state: 'cancelled' });
  const snap = h.store.getSnapshot();
  assert.deepEqual(snap.active, []);
  assert.equal(snap.byId.q.state, 'cancelled');
});

test('Show older stays gone after the last page, across polls (P3 WR-09)', async () => {
  const r1 = makeJob({ id: 'r1', state: 'succeeded' });
  const r2 = makeJob({ id: 'r2', state: 'succeeded' });
  const h = harness(list([], [r1], 'c1'));
  h.store.start();
  await flush();
  h.setImpl(async () => list([], [r2], null));
  await h.store.loadOlder();
  assert.equal(h.store.getSnapshot().olderCursor, null);
  // The latest page still says there is more; the loaded pages already reached the end.
  h.setImpl(async () => list([], [r1], 'c1'));
  await h.store.refresh();
  const snap = h.store.getSnapshot();
  assert.equal(snap.olderCursor, null);
  assert.deepEqual(snap.recent.map((j) => j.id), ['r1', 'r2']);
});

test('Recent keeps at most 20 polled rows and drops jobs that age out, but keeps older pages (P3 WR-09)', async () => {
  const many = Array.from({ length: RECENT_PAGE_SIZE + 5 }, (_, i) => makeJob({ id: `j${i}`, state: 'succeeded' }));
  const h = harness(list([], many, 'c1'));
  h.store.start();
  await flush();
  assert.equal(h.store.getSnapshot().recent.length, RECENT_PAGE_SIZE);

  const aged = makeJob({ id: 'aged', state: 'succeeded' });
  const fresh = makeJob({ id: 'fresh', state: 'succeeded' });
  const older = makeJob({ id: 'older', state: 'failed' });
  h.setImpl(async () => list([], [aged], 'c1'));
  await h.store.refresh();
  h.setImpl(async () => list([], [older], 'c2'));
  await h.store.loadOlder();
  h.setImpl(async () => list([], [fresh], 'c1'));
  await h.store.refresh();
  // "aged" dropped off the server's window without being loaded by Show older, so it is not kept.
  assert.deepEqual(h.store.getSnapshot().recent.map((j) => j.id), ['fresh', 'older']);
  assert.equal(h.store.getSnapshot().olderCursor, 'c2');
});

test('a control follows a dedup hit outside the 24 h list window (P3 WR-06)', async () => {
  const clip = { topicId: 13, kind: 'scene_clip' as const, sceneNumber: 2 };
  const old = makeJob({ id: 'old', kind: 'scene_clip', sceneNumber: 2, state: 'succeeded', createdAt: '2026-12-15T00:00:00.000Z' });
  const h = harness(list([]));
  h.store.start();
  await flush();
  // The server answered deduplicated: 'succeeded' with a clip made three days ago.
  h.store.track(old);
  assert.equal(selectControlJob(h.store.getSnapshot(), clip)?.id, 'old');
  // It is not in any list page, yet it survives the next polls, so the panel and New take stay reachable.
  await h.store.refresh();
  await h.store.refresh();
  assert.equal(selectControlJob(h.store.getSnapshot(), clip)?.id, 'old');
  assert.equal(selectControlJob(h.store.getSnapshot(), { ...clip, sceneNumber: 3 }), null);
});

test('a new job for the same control takes over from the pin (P3 WR-06)', async () => {
  const match = { topicId: 13, kind: 'tts' as const };
  const old = makeJob({ id: 'old', kind: 'tts', state: 'succeeded', createdAt: '2026-12-15T00:00:00.000Z' });
  const h = harness(list([]));
  h.store.start();
  await flush();
  h.store.track(old);
  // Another editor starts a voiceover for the topic: active wins, and once it finishes it stays the control's job.
  const theirs = makeJob({ id: 'theirs', kind: 'tts', state: 'running', createdAt: '2026-12-18T00:00:00.000Z' });
  h.setImpl(async () => list([theirs]));
  await h.store.refresh();
  assert.equal(selectControlJob(h.store.getSnapshot(), match)?.id, 'theirs');
  h.setImpl(async () => list([], [{ ...theirs, state: 'succeeded' }]));
  await h.store.refresh();
  assert.equal(selectControlJob(h.store.getSnapshot(), match)?.id, 'theirs');
});

test('a pinned job that no longer exists is dropped (P3 WR-06)', async () => {
  const match = { topicId: 13, kind: 'render' as const };
  const h = harness(list([]));
  h.setGet(async () => {
    throw new StudioApiError('Job not found.', { status: 404, code: 'JOB_NOT_FOUND' });
  });
  h.store.start();
  await flush();
  h.store.track(makeJob({ id: 'gone', state: 'running' }));
  await h.store.refresh();
  assert.equal(selectControlJob(h.store.getSnapshot(), match), null);
  assert.deepEqual(h.store.getSnapshot().pins, {});
});

test('another account signing in drops the previous account\'s jobs, pins and late responses', async () => {
  // Every account starts with its own Topic 013, so a pin left by account A would attach A's job to B's Topic 013.
  const match = { topicId: 13, kind: 'render' as const };
  const theirs = makeJob({ id: 'a-render', state: 'succeeded', createdAt: '2026-12-15T00:00:00.000Z' });
  const h = harness(list([], [theirs]));
  h.store.setCurrentUser('user-a');
  h.store.start();
  await flush();
  h.store.track(theirs);
  assert.equal(selectControlJob(h.store.getSnapshot(), match)?.id, 'a-render');

  // A poll for account A is still in flight when account B signs in; its answer must never reach B.
  let release: (value: JobListResponse) => void = () => {};
  h.setImpl(() => new Promise<JobListResponse>((resolve) => { release = resolve; }));
  const late = h.store.refresh();
  h.store.setCurrentUser('user-b');
  const afterSwitch = h.store.getSnapshot();
  assert.deepEqual(afterSwitch.byId, {});
  assert.deepEqual(afterSwitch.pins, {});
  assert.equal(selectControlJob(afterSwitch, match), null);
  release(list([], [theirs]));
  await late;
  assert.equal(h.store.getSnapshot().byId['a-render'], undefined);

  // B's own list is shown once it arrives; signing in as the same account again keeps it.
  const mine = makeJob({ id: 'b-render', state: 'running' });
  h.setImpl(async () => list([mine]));
  await h.store.refresh();
  assert.equal(selectControlJob(h.store.getSnapshot(), match)?.id, 'b-render');
  h.store.setCurrentUser('user-b');
  assert.equal(selectControlJob(h.store.getSnapshot(), match)?.id, 'b-render');
});
