import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useOptionalSessionUser } from '../components/SessionUserContext';
import type { JobView } from '../types/jobs';
import { jobsStore, selectControlJob, type ControlMatch, type JobsState, type JobTransition } from '../utils/jobsStore';

let mounted = 0;

function retain(): () => void {
  mounted += 1;
  if (mounted === 1) {
    jobsStore.start();
    document.addEventListener('visibilitychange', onVisibility);
  }
  return () => {
    mounted -= 1;
    if (mounted === 0) {
      document.removeEventListener('visibilitychange', onVisibility);
      jobsStore.stop();
    }
  };
}

function onVisibility(): void {
  jobsStore.handleVisibilityChange();
}

export function useJobs(): JobsState {
  const user = useOptionalSessionUser();
  const userId = user?.id ?? null;
  useEffect(() => {
    jobsStore.setCurrentUser(userId);
  }, [userId]);
  useEffect(() => retain(), []);
  return useSyncExternalStore(jobsStore.subscribe, jobsStore.getSnapshot, jobsStore.getSnapshot);
}

export function useJob(jobId: string | null): JobView | null {
  const state = useJobs();
  return jobId === null ? null : (state.byId[jobId] ?? null);
}

/** The newest active job for a control, else the job it last submitted, else its newest recent one (P3 WR-06). */
export function useControlJob(match: ControlMatch): JobView | null {
  return selectControlJob(useJobs(), match);
}

export function useJobsTrayPolling(open: boolean): void {
  useEffect(() => {
    jobsStore.setTrayOpen(open);
    if (open) void jobsStore.refresh();
    return () => jobsStore.setTrayOpen(false);
  }, [open]);
}

export function useJobTransitions(listener: (t: JobTransition) => void): void {
  const ref = useRef(listener);
  useEffect(() => {
    ref.current = listener;
  });
  useEffect(() => jobsStore.onTransition((t) => ref.current(t)), []);
}
