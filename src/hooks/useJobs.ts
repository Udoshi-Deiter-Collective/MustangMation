import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useOptionalSessionUser } from '../components/SessionUserContext';
import type { JobKind, JobView } from '../types/jobs';
import { jobsStore, type JobsState, type JobTransition } from '../utils/jobsStore';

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

function newest(jobs: JobView[]): JobView | null {
  let best: JobView | null = null;
  for (const job of jobs) if (best === null || job.createdAt > best.createdAt) best = job;
  return best;
}

/** The newest active job for a control, else its newest recent one. */
export function useControlJob(match: { topicId: number; kind: JobKind; sceneNumber?: number | null }): JobView | null {
  const state = useJobs();
  const fits = (job: JobView): boolean =>
    job.topicId === match.topicId && job.kind === match.kind && (job.sceneNumber ?? null) === (match.sceneNumber ?? null);
  return newest(state.active.filter(fits)) ?? newest(state.recent.filter(fits));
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
