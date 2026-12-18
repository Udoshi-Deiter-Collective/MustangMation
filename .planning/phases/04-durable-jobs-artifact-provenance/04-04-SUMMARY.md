---
phase: 04-durable-jobs-artifact-provenance
plan: 04
subsystem: jobs
tags: [postgres, jobs, leases, fencing, dedup, skip-locked]
requires: [04-01, 04-03]
provides:
  - server/jobs/repository.ts job store (enqueue, claim, heartbeat, fenced progress/outcome writes, cancel, list, queue positions, cleanup)
  - server/jobs/errors.ts jobError / JobServiceError compatible with formatApiError
affects: [04-08, 04-11, 04-12, 04-15]
key-files:
  created: [server/jobs/errors.ts, server/jobs/repository.ts, server/jobs/repository.test.ts]
decisions:
  - "Lease-holder writes fenced by locked_by + state running; instanceId null means recovery, acts only on expired leases"
  - "Recent-jobs cursor carries the microsecond timestamp as text from PG so paging never skips or repeats rows"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 04: PostgreSQL Job Store Summary

Fingerprint-deduplicated enqueue (10-way concurrency converges on one row via the partial unique index and an on-conflict loop), advisory-lock plus SKIP LOCKED claiming with global per-kind limits, serial keys and dependencies, and fully fenced lease-holder writes, with cancellation, listing/paging, queue positions and cleanup primitives.

## Commits
- a3b1eb4: errors, enqueue with dedup, getJob, listJobs, queuePositions
- 89267a9: claimJobs, heartbeat, fenced progress/provider-task/spend/complete/fail/requeue, requestCancel, expiredLeases, cancelBlockedDependents, releaseOrphanIdempotencyKeys, deleteFinishedJobsBefore

## Verification
- `npx tsx --test server/jobs/repository.test.ts` 15/15, run 3 consecutive times green; `npm run lint` clean; `npm test` 679 pass / 0 fail; `npm run build` succeeds. No leftover `mustangmation_test_%` databases. `npm run test:render` not run (no render changes).

## Deviations from Plan
- Worktree was reset to the specified base commit (9496057) before work; no prior commits.
- listJobs offers an `olderCursor` also when only jobs older than the 24 h window remain (cursor synthesised just above the newest older row), so the "older" page is reachable from an otherwise empty recent window.
- claimJobs resets step `waiting_dependency` to `queued` on claim (plan said leave unchanged), so a claimed job never displays as waiting.

## Known Stubs
None.

## Self-Check: PASSED
