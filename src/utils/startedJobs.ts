export interface StartedJobsResult {
  /** Updated set of running job ids; null while the store has not loaded (no baseline yet). */
  seen: Set<string> | null;
  /** Ids to announce as newly started. */
  started: string[];
}

/**
 * Baselines on the first snapshot that has actually loaded, so jobs already running at page load are never
 * announced as new. The store's initial state is `active: []` with `loaded: false`, which must not become the baseline.
 */
export function detectStartedJobs(seen: Set<string> | null, loaded: boolean, runningIds: string[]): StartedJobsResult {
  if (!loaded) return { seen, started: [] };
  if (seen === null) return { seen: new Set(runningIds), started: [] };
  const started = runningIds.filter((id) => !seen.has(id));
  for (const id of started) seen.add(id);
  return { seen, started };
}
