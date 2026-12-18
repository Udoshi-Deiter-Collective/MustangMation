import { TERMINAL_JOB_STATES } from '../types/jobs';
import type { JobKind, JobState, JobView } from '../types/jobs';
import { StudioApiError } from './apiError';
import { getJobApi, listJobsApi } from './jobsApi';

export const ACTIVE_POLL_MS = 2000;
export const TRAY_POLL_MS = 15000;
export const POLL_FAILURES_BEFORE_LOST = 3;
/** Recent shows the server's latest page, at most this many rows, plus pages loaded with "Show older" (UI-SPEC). */
export const RECENT_PAGE_SIZE = 20;
/** A tracked job that cannot be read this many times in a row is no longer polled (P3 WR-08). */
export const TRACKED_FETCH_MAX_FAILURES = 5;

export interface JobsState {
  active: JobView[];
  recent: JobView[];
  byId: Readonly<Record<string, JobView>>;
  /**
   * The job each control last submitted, cancelled or retried (controlKey -> job id). The job stays in byId even when
   * it is outside the list window, e.g. a dedup hit on a clip made days ago, so its panel and New take stay reachable.
   */
  pins: Readonly<Record<string, string>>;
  olderCursor: string | null;
  loaded: boolean;
  error: unknown | null;
  pollingLost: boolean;
  unseenAttention: number;
}

export interface JobTransition {
  job: JobView;
  from: JobState;
  to: JobState;
}

export interface JobsStoreDeps {
  api: { list: typeof listJobsApi; get: typeof getJobApi };
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  isVisible: () => boolean;
  now: () => number;
}

export interface JobsStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): JobsState;
  start(): void;
  stop(): void;
  refresh(): Promise<void>;
  track(job: JobView): void;
  setTrayOpen(open: boolean): void;
  handleVisibilityChange(): void;
  loadOlder(): Promise<void>;
  onTransition(listener: (t: JobTransition) => void): () => void;
  setCurrentUser(userId: string | null): void;
  markAttentionSeen(): void;
}

const INITIAL_STATE: JobsState = {
  active: [],
  recent: [],
  byId: {},
  pins: {},
  olderCursor: null,
  loaded: false,
  error: null,
  pollingLost: false,
  unseenAttention: 0,
};

function isTerminal(state: JobState): boolean {
  return TERMINAL_JOB_STATES.includes(state);
}

export interface ControlMatch {
  topicId: number;
  kind: JobKind;
  sceneNumber?: number | null;
}

/** One inline control: a topic's voiceover, master render, or one scene's clip. */
export function controlKey(match: ControlMatch): string {
  return `${match.topicId}:${match.kind}:${match.sceneNumber ?? ''}`;
}

function newest(jobs: JobView[]): JobView | null {
  let best: JobView | null = null;
  for (const job of jobs) if (best === null || job.createdAt > best.createdAt) best = job;
  return best;
}

/**
 * The job an inline control shows: its newest active job, else the job it last submitted (wherever that job sits,
 * P3 WR-06), else its newest recent job.
 */
export function selectControlJob(state: JobsState, match: ControlMatch): JobView | null {
  const fits = (job: JobView): boolean =>
    job.topicId === match.topicId && job.kind === match.kind && (job.sceneNumber ?? null) === (match.sceneNumber ?? null);
  const active = newest(state.active.filter(fits));
  if (active) return active;
  const pinnedId = state.pins[controlKey(match)];
  const pinned = pinnedId === undefined ? undefined : state.byId[pinnedId];
  if (pinned && fits(pinned)) return pinned;
  return newest(state.recent.filter(fits));
}

export function createJobsStore(deps: JobsStoreDeps): JobsStore {
  let state: JobsState = INITIAL_STATE;
  const listeners = new Set<() => void>();
  const transitionListeners = new Set<(t: JobTransition) => void>();
  const lastStates = new Map<string, JobState>();
  const tracked = new Set<string>();
  let started = false;
  let trayOpen = false;
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let failures = 0;
  let currentUserId: string | null = null;
  // Tracked jobs whose GET keeps failing: retried with exponential backoff, then dropped (P3 WR-08).
  const trackedFailures = new Map<string, { count: number; retryAt: number }>();
  // Only jobs fetched by loadOlder outlive a poll, and the cursor never comes back once those pages ran out (P3 WR-09).
  const olderIds = new Set<string>();
  let olderExhausted = false;
  // Bumped when another account signs in: a response that left before the switch is dropped, never shown.
  let generation = 0;

  function setState(next: JobsState): void {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function clearScheduled(): void {
    if (timer !== null) {
      deps.clearTimer(timer);
      timer = null;
    }
  }

  function untrack(id: string): void {
    tracked.delete(id);
    trackedFailures.delete(id);
  }

  /** 2 s while work is active; a tracked job that keeps failing only holds the poller at its backoff delay. */
  function nextDelay(): number | null {
    if (state.active.length > 0) return ACTIVE_POLL_MS;
    let delay: number | null = trayOpen ? TRAY_POLL_MS : null;
    for (const id of tracked) {
      const job = state.byId[id];
      if (job && isTerminal(job.state)) continue;
      const failure = trackedFailures.get(id);
      const wait = failure ? Math.max(ACTIVE_POLL_MS, failure.retryAt - deps.now()) : ACTIVE_POLL_MS;
      delay = delay === null ? wait : Math.min(delay, wait);
    }
    return delay;
  }

  // One timeout chain: at most one pending timer, replaced on every reschedule. Never an interval.
  function schedule(): void {
    clearScheduled();
    if (!started || !deps.isVisible()) return;
    const delay = nextDelay();
    if (delay === null) return;
    timer = deps.setTimer(() => {
      timer = null;
      void poll();
    }, delay);
  }

  function emitTransitions(jobs: JobView[]): void {
    let attention = 0;
    const fired: JobTransition[] = [];
    for (const job of jobs) {
      const prev = lastStates.get(job.id);
      lastStates.set(job.id, job.state);
      if (prev !== undefined && !isTerminal(prev) && isTerminal(job.state)) {
        fired.push({ job, from: prev, to: job.state });
        if (
          (job.state === 'failed' || job.state === 'interrupted') &&
          currentUserId !== null &&
          job.createdBy.userId === currentUserId
        ) {
          attention += 1;
        }
      }
    }
    if (attention > 0) setState({ ...state, unseenAttention: state.unseenAttention + attention });
    for (const t of fired) for (const listener of [...transitionListeners]) listener(t);
  }

  /**
   * Jobs belong to one account workspace, and topic ids repeat across accounts (each starts with its own Topic 013),
   * so nothing of the previous account may survive a switch: its pins would attach its jobs to the new account's
   * controls for the same topic id.
   */
  function resetForAccount(): void {
    generation += 1;
    tracked.clear();
    trackedFailures.clear();
    lastStates.clear();
    olderIds.clear();
    olderExhausted = false;
    failures = 0;
    inFlight = null;
    setState(INITIAL_STATE);
    schedule();
  }

  async function fetchOnce(): Promise<void> {
    const gen = generation;
    const list = await deps.api.list();
    if (gen !== generation) return;
    const byId: Record<string, JobView> = {};
    for (const job of [...list.recent, ...list.active]) byId[job.id] = job;
    // Tracked jobs older than the list window are fetched individually so inline panels keep working.
    for (const id of tracked) if (byId[id]) trackedFailures.delete(id);
    const missing = [...tracked].filter((id) => !byId[id]);
    const gone = new Set<string>();
    const now = deps.now();
    await Promise.all(
      missing.map(async (id) => {
        const failure = trackedFailures.get(id);
        const previous = state.byId[id];
        if (failure && failure.retryAt > now) {
          if (previous) byId[id] = previous;
          return;
        }
        try {
          const job = await deps.api.get(id);
          if (gen !== generation) return;
          byId[id] = job;
          trackedFailures.delete(id);
        } catch (err) {
          // Gone (purged after 90 days, or its topic deleted): stop polling it and drop it.
          if (err instanceof StudioApiError && err.status === 404) {
            untrack(id);
            gone.add(id);
            return;
          }
          const count = (failure?.count ?? 0) + 1;
          if (count >= TRACKED_FETCH_MAX_FAILURES) untrack(id);
          else trackedFailures.set(id, { count, retryAt: now + ACTIVE_POLL_MS * 2 ** count });
          if (previous) byId[id] = previous;
        }
      }),
    );
    if (gen !== generation) return;
    // Pages loaded via loadOlder stay visible across polls; a job that merely aged out of the latest page does not.
    const latest = list.recent.slice(0, RECENT_PAGE_SIZE);
    const listedIds = new Set([...latest, ...list.active].map((j) => j.id));
    const olderLoaded = state.recent
      .filter((j) => olderIds.has(j.id) && !listedIds.has(j.id))
      .map((j) => byId[j.id] ?? j);
    for (const job of olderLoaded) byId[job.id] = job;
    // A pinned job outside the list keeps its last copy. A job for the same control seen for the first time (started
    // by someone else, or elsewhere) takes over from the pin; so does a pinned job that no longer exists.
    const pins: Record<string, string> = { ...state.pins };
    for (const job of [...list.active, ...latest]) {
      const key = controlKey(job);
      if (!lastStates.has(job.id) && pins[key] !== undefined && pins[key] !== job.id) delete pins[key];
    }
    for (const [key, id] of Object.entries(pins)) {
      if (gone.has(id)) delete pins[key];
      else if (!byId[id] && state.byId[id]) byId[id] = state.byId[id];
    }
    failures = 0;
    setState({
      ...state,
      active: list.active,
      recent: [...latest, ...olderLoaded],
      byId,
      pins,
      olderCursor: olderExhausted ? null : olderIds.size > 0 ? state.olderCursor : list.olderCursor,
      loaded: true,
      error: null,
      pollingLost: false,
    });
    emitTransitions(Object.values(byId));
    for (const id of [...tracked]) {
      const job = byId[id];
      if (job && isTerminal(job.state)) untrack(id);
    }
  }

  function poll(): Promise<void> {
    if (inFlight) return inFlight;
    const gen = generation;
    let current: Promise<void> | null = null;
    current = (async () => {
      try {
        await fetchOnce();
      } catch (error) {
        if (gen !== generation) return;
        failures += 1;
        setState({ ...state, error, pollingLost: failures >= POLL_FAILURES_BEFORE_LOST });
      } finally {
        if (inFlight === current) {
          inFlight = null;
          schedule();
        }
      }
    })();
    inFlight = current;
    return current;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    start() {
      if (started) return;
      started = true;
      void poll();
    },
    stop() {
      started = false;
      clearScheduled();
    },
    refresh: () => poll(),
    track(job) {
      tracked.add(job.id);
      trackedFailures.delete(job.id);
      if (!lastStates.has(job.id)) lastStates.set(job.id, job.state);
      // A terminal copy (a cancelled_queued cancel, a succeeded dedup) replaces any active copy (P3 WR-08).
      const others = state.active.filter((j) => j.id !== job.id);
      const active = isTerminal(job.state) ? others : [job, ...others];
      setState({ ...state, active, byId: { ...state.byId, [job.id]: job }, pins: { ...state.pins, [controlKey(job)]: job.id } });
      schedule();
    },
    setTrayOpen(open) {
      trayOpen = open;
      schedule();
    },
    handleVisibilityChange() {
      if (!started) return;
      if (deps.isVisible()) {
        clearScheduled();
        void poll();
      } else {
        clearScheduled();
      }
    },
    async loadOlder() {
      const cursor = state.olderCursor;
      if (cursor === null) return;
      const gen = generation;
      try {
        const page = await deps.api.list({ before: cursor });
        if (gen !== generation) return;
        const seen = new Set(state.recent.map((j) => j.id));
        const added = page.recent.filter((j) => !seen.has(j.id));
        const byId = { ...state.byId };
        for (const job of added) {
          byId[job.id] = job;
          lastStates.set(job.id, job.state);
          olderIds.add(job.id);
        }
        if (page.olderCursor === null) olderExhausted = true;
        setState({ ...state, recent: [...state.recent, ...added], byId, olderCursor: page.olderCursor });
      } catch (error) {
        if (gen === generation) setState({ ...state, error });
      }
    },
    onTransition(listener) {
      transitionListeners.add(listener);
      return () => {
        transitionListeners.delete(listener);
      };
    },
    setCurrentUser(userId) {
      const switched = currentUserId !== null && userId !== null && userId !== currentUserId;
      currentUserId = userId;
      if (switched) resetForAccount();
    },
    markAttentionSeen() {
      if (state.unseenAttention === 0) return;
      setState({ ...state, unseenAttention: 0 });
    },
  };
}

export const jobsStore = createJobsStore({
  api: { list: listJobsApi, get: getJobApi },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  isVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
  now: () => Date.now(),
});
