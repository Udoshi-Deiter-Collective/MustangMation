---
phase: 04-durable-jobs-artifact-provenance
plan: 06
subsystem: client-jobs
tags: [jobs, polling, zod, react-hooks]
requires: [04-01]
provides: [jobsApi, jobsStore, jobFormat, useJobs hooks]
affects: [04-10, 04-18]
key-files:
  created:
    - src/utils/jobsApi.ts
    - src/utils/jobsApi.test.ts
    - src/utils/jobFormat.ts
    - src/utils/jobFormat.test.ts
    - src/utils/jobFixture.ts
    - src/utils/jobsStore.ts
    - src/utils/jobsStore.test.ts
    - src/hooks/useJobs.ts
key-decisions:
  - "Single setTimeout chain (no setInterval): 2 s when active work and tab visible, 15 s when tray open and idle, none when hidden."
  - "Tracked jobs missing from the list window are fetched individually via getJobApi."
requirements: [JOB-01, JOB-02]
completed: 2026-12-18
---

# Phase 4 Plan 06: Client jobs API, poller store and formatter Summary

Typed, zod-validated job API client, one shared visibility-aware poller store with one-shot terminal transitions and polling-lost detection, a UI-SPEC copy formatter, and React hooks (useSyncExternalStore).

## Commits
- 1d9d76c: job API client and formatter (Task 1)
- 883a227: jobs store and hooks (Task 2)

## Deviations from Plan
- [Rule 3] Added `src/utils/jobFixture.ts` (shared `makeJob` test builder, not matched by the test glob).
- `failureText` for cancelled jobs names `createdBy.label` because JobView carries no canceller identity; if the server later exposes one, swap it in.
- Hook `useJobsTrayPolling(open)` also triggers an immediate refresh on open.

## Verification
`npm run lint`, `npm test` (683 pass, 0 fail), `npm run build` all green. `test:render` not run (no UI or render changes).

## Known Stubs
None.

## Self-Check: PASSED
