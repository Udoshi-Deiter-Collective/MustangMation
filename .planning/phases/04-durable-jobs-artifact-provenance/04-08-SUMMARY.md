---
phase: 04-durable-jobs-artifact-provenance
plan: 08
subsystem: jobs
tags: [runtime, worker, recovery, leases, shutdown]
requires: [04-03, 04-04, 04-05]
provides:
  - server/jobs/types.ts JobHandler contract (prepare, reuseSucceeded, run, recover, cancelProvider), JobContext, LeaseLostError
  - server/jobs/runtime.ts createJobRuntime worker loop, currentJobRuntime/setCurrentJobRuntime
  - server/jobs/recovery.ts recoverJobs, defaultRecoveryDecision, recoveryDecisionFor, interruptedFailure, JOB_IDEMPOTENCY_SCOPES
  - server/jobs/handlers/index.ts createJobHandlers (empty registry until 04-15)
  - server.ts boot (adopt, recover, start) and shutdown (runtime.stop before closeSql)
affects: [04-11, 04-12, 04-15, 04-16, 04-17]
key-files:
  created: [server/jobs/types.ts, server/jobs/runtime.ts, server/jobs/runtime.test.ts, server/jobs/recovery.ts, server/jobs/recovery.test.ts, server/jobs/handlers/index.ts]
  modified: [server.ts]
decisions:
  - "Abort reasons are a discriminated union (cancel, lease_lost, shutdown); a successful handler return always completes the job even if cancel was requested late"
  - "Resume recovery keeps the job's current step; rerun resets to queued"
  - "Shutdown applies the restart rules directly to jobs still inside a call after the grace period, using the instance fence"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 08: Job runtime Summary

A per-kind polling worker (setTimeout chains, kick for immediate start) claims jobs within global concurrency, heartbeats leases, throttles progress writes, cancels via signal plus best-effort provider cancel, retries only through `decideRetry` and only before spend, and releases leases by rerun/resume/interrupt rules on recovery and SIGTERM. Boot runs legacy adoption, then recovery, then starts the worker; shutdown drains it before the pool closes.

## Commits
- 6165c5b: handler contract and registry stub
- 89a35b8: runtime and recovery with 15 real-PG tests
- HEAD: server.ts wiring

## Verification
- runtime.test.ts and recovery.test.ts: 15/15, green 3 consecutive runs on real PostgreSQL.
- `npm run lint` clean; `npm test` 727 pass / 0 fail; `npm run build` ok; `npm run test:render` 5 pass.
- `npm run test:e2e` was not run (not requested in the executor environment list; registry is empty so behaviour is unchanged).

## Deviations from Plan
- Worktree was reset to the specified base (71e9b27) before work; no prior commits.
- Added `providerDisplayName` and `recoveryDecisionFor` exports to recovery.ts (shared by runtime shutdown path).
- If `JOB_WORKER_ENABLED=false`, no recovery runs (matches plan snippet), so expired leases wait for a worker-enabled instance.

## Known Stubs
`createJobHandlers` returns `{}` by design; 04-15 registers real handlers.

## Self-Check: PASSED
