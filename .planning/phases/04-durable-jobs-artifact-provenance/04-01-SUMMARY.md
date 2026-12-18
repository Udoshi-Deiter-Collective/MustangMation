---
phase: 04-durable-jobs-artifact-provenance
plan: 01
subsystem: database
tags: [postgres, migrations, jobs, provenance, approvals, append-only]
requires: []
provides:
  - studio.jobs, studio.artifact_versions, studio.approvals (migration 0005)
  - advisory locks 7243006-7243009
  - src/types/jobs.ts shared job contracts
  - audit actions job.cancelled, job.new_take, job.retried, approval.granted, retention.purged
affects: [04-02, later phase 4 plans]
tech-stack:
  added: []
  patterns: [append-only via grants + owner trigger, unique partial indexes for dedup]
key-files:
  created:
    - server/db/migrations/0005_jobs_provenance.sql
    - server/jobs/schema.test.ts
    - server/provenance/approvalsAppendOnly.test.ts
    - src/types/jobs.ts
  modified:
    - server/db/locks.ts
    - server/db/migrate.ts
    - server/db/migrate.test.ts
    - deploy/postgres/provision.sql
    - scripts/db-provision-rehearsal.ts
    - src/types/auth.ts
    - package.json
key-decisions:
  - "Approvals append-only through three layers: runMigrations revoke, provision.sql, owner trigger"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 01: Jobs and Provenance Schema Summary

Forward-only migration 0005 adds durable jobs (unique partial index on active fingerprint), versioned artifacts (one active per topic/kind/scene) and append-only approvals, with shared job types and audit actions.

## Commits
- c34dd7a feat: migration 0005, locks, restrictApprovalsAppendOnly, provision.sql, rehearsal
- test commit: schema tests (jobs, artifact_versions, approvals)
- final commit: job contracts, audit actions, test globs

## Verification
- `npm run lint`, `npm test` (633 pass, 0 fail), `npm run build` green.
- `npx tsx scripts/db-provision-rehearsal.ts` all PASS, including new jobs/artifact_versions/approvals checks.
- `npm run test:render` was not run (not required by this plan).

## Deviations from Plan
- [Rule 3] `server/db/migrate.test.ts` EXPECTED_TABLES also needed the three new tables (not listed in the plan).
- Worktree was reset to the specified base commit 67175d5 before work (no prior commits).

## Known Stubs
None.

## Self-Check: PASSED
