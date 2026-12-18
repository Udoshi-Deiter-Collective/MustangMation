---
phase: 04-durable-jobs-artifact-provenance
plan: 14
subsystem: retention
tags: [retention, purge, advisory-lock, audit]
requires: [04-03, 04-04, 04-05, 04-08]
provides:
  - runRetentionPurge, startRetentionScheduler, RetentionReport (server/retention.ts)
affects: [server.ts]
key-files:
  created: [server/retention.ts, server/retention.test.ts]
  modified: [server.ts]
key-decisions:
  - "Files are deleted only after the DB commit; version rows stay as purged"
  - "A pending version owned by a queued/running job is never purged, even past 7 days"
requirements-completed: [JOB-07]
completed: 2026-12-18
---

# Phase 4 Plan 14: Retention Summary

Daily single-instance purge (advisory lock + `retention_last_run` marker) of failed/cancelled/orphaned-pending versions (7d), superseded unpublished versions (30d), finished jobs (90d) and stale temp entries (7d), audited once as `retention.purged` by "Retention policy". Active and published versions are never selected. Scheduler starts only on worker-enabled instances and stops on shutdown.

## Commits
- feat(04-14): retention purge and scheduler (includes server.ts wiring)
- test(04-14): retention purge tests

## Deviations from Plan
- [Rule 2] Pending versions with a queued/running job are excluded from purge (protects in-flight work); not in plan.
- Audit `bytesFreed` is 0 because the audit row is written inside the transaction before file deletion; actual bytes are in the info log/report.
- Task 1 and 2 changes were committed together for the code (server.ts wiring) in the first commit.

## Verification
retention tests 8/8 (including hostile-filename traversal, active/published retention, lock contention); `npm run lint` clean; `npm test` 753 pass / 0 fail; `npm run build` succeeds. `test:render` not run.

## Known Stubs
None.

## Self-Check: PASSED
