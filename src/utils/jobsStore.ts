import { TERMINAL_JOB_STATES } from '../types/jobs';
import type { JobState, JobView } from '../types/jobs';
import { getJobApi, listJobsApi } from './jobsApi';

export const ACTIVE_POLL_MS = 2000;
export const TRAY_POLL_MS = 15000;
export const POLL_FAILURES_BEFORE_LOST = 3;

export interface JobsState {
  active: JobView[];
  recent: JobView[];
  byId: Readonly<Record<string, JobView>>;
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
  olderCursor: null,
  loaded: false,
  error: null,
  pollingLost: false,
  unseenAttention: 0,
};

function isTerminal(state: JobState): boolean {
  return TERMINAL_JOB_STATES.includes(state);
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

  function hasActiveWork(): boolean {
    if (state.active.length > 0) return true;
    for (const id of tracked) {
      const job = state.byId[id];
      if (!job || !isTerminal(job.state)) return true;
    }
    return false;
  }

  // One timeout chain: at most one pending timer, replaced on every reschedule. Never an interval.
  function schedule(): void {
    clearScheduled();
    if (!started || !deps.isVisible()) return;
    const delay = hasActiveWork() ? ACTIVE_POLL_MS : trayOpen ? TRAY_POLL_MS : null;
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

  async function fetchOnce(): Promise<void> {
    const list = await deps.api.list();
    const byId: Record<string, JobView> = {};
    for (const job of [...list.recent, ...list.active]) byId[job.id] = job;
    // Tracked jobs older than the list window are fetched individually so inline panels keep working.
    const missing = [...tracked].filter((id) => !byId[id]);
    await Promise.all(
      missing.map(async (id) => {
        try {
          byId[id] = await deps.api.get(id);
        } catch {
          const previous = state.byId[id];
          if (previous) byId[id] = previous;
        }
      }),
    );
    // Pages loaded via loadOlder stay visible across polls.
    const recentIds = new Set(list.recent.map((j) => j.id));
    const olderLoaded = state.recent.filter((j) => !recentIds.has(j.id) && byId[j.id] === undefined);
    for (const job of olderLoaded) byId[job.id] = job;
    failures = 0;
    setState({
      ...state,
      active: list.active,
      recent: [...list.recent, ...olderLoaded],
      byId,
      olderCursor: state.olderCursor !== null && olderLoaded.length > 0 ? state.olderCursor : list.olderCursor,
      loaded: true,
      error: null,
      pollingLost: false,
    });
    emitTransitions(Object.values(byId));
    for (const id of [...tracked]) {
      const job = byId[id];
      if (job && isTerminal(job.state)) tracked.delete(id);
    }
  }

  function poll(): Promise<void> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        await fetchOnce();
      } catch (error) {
        failures += 1;
        setState({ ...state, error, pollingLost: failures >= POLL_FAILURES_BEFORE_LOST });
      } finally {
        inFlight = null;
        schedule();
      }
    })();
    return inFlight;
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
      if (!lastStates.has(job.id)) lastStates.set(job.id, job.state);
      const active = isTerminal(job.state) ? state.active : [job, ...state.active.filter((j) => j.id !== job.id)];
      setState({ ...state, active, byId: { ...state.byId, [job.id]: job } });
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
      try {
        const page = await deps.api.list({ before: cursor });
        const seen = new Set(state.recent.map((j) => j.id));
        const added = page.recent.filter((j) => !seen.has(j.id));
        const byId = { ...state.byId };
        for (const job of added) {
          byId[job.id] = job;
          lastStates.set(job.id, job.state);
        }
        setState({ ...state, recent: [...state.recent, ...added], byId, olderCursor: page.olderCursor });
      } catch (error) {
        setState({ ...state, error });
      }
    },
    onTransition(listener) {
      transitionListeners.add(listener);
      return () => {
        transitionListeners.delete(listener);
      };
    },
    setCurrentUser(userId) {
      currentUserId = userId;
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
