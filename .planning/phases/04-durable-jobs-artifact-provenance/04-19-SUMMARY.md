---
phase: 04-durable-jobs-artifact-provenance
plan: 19
subsystem: testing
tags: [load-test, restart, sigkill, dedup, ci]
requires: [04-14, 04-15, 04-16, 04-17]
provides:
  - server/jobs/load.integration.ts (JOB-06), server/jobs/restart.integration.ts (JOB-03), server/jobs/dedup.test.ts (JOB-04)
  - StudioProcess.pid/kill(signal), waitFor, ffmpegProcessesUnder (server/testSupport/studioProcess.ts)
  - server/testSupport/jobProcessFixture.ts (shared scratch DB, topic clones, login, submit helpers)
key-files:
  created: [server/jobs/load.integration.ts, server/jobs/restart.integration.ts, server/jobs/dedup.test.ts, server/testSupport/jobProcessFixture.ts]
  modified: [server/testSupport/studioProcess.ts, package.json, .github/workflows/ci.yml]
requirements-completed: [JOB-03, JOB-04, JOB-06]
completed: 2026-12-18
---

# Phase 4 Plan 19: Load, restart and dedup proofs Summary

Real-process tests prove the render limit (<=2 running), dedup (10 submits -> 4 jobs), responsive /api/health (<1.5 s), clean 1 s timeout, SIGKILL mid-encode recovery, INTERRUPTED paid jobs, provider-task resume, orphan idempotency key release and SIGTERM drain; a counting fake Runway proves one provider call per identical paid submission.

## Commits
- test(04-19): process helper extension and concurrent load/timeout test
- test(04-19): process-level SIGKILL/SIGTERM restart recovery test
- test(04-19): paid dedup proof with counting fake provider; CI render budget 25 min

## Verification
`npm run lint` clean; `npm test` 806/806; `npm run build` ok; `npm run test:render` 15/15, 1m27s wall locally (files run in parallel; load test ~45-65 s, restart ~70-85 s alone); dedup test ~4 s. CI `Headless render (FFmpeg)` timeout raised 15 -> 25 min. No leftover processes, temp dirs or scratch DBs.

## Deviations from Plan
- [Rule 3] Studio process is now spawned `detached` and `kill()` signals its process group: tsx re-spawns node, so a plain SIGKILL would orphan the real server.
- Added shared `server/testSupport/jobProcessFixture.ts` (not in the plan's file list) to avoid duplicating setup across the two process tests.
- Timeout job message is the sanitized "The job timed out. Try again." (retry policy rewrites TIMED_OUT), so the test asserts /timed out/ rather than RENDER_TIMEOUT_SECONDS.
- Killed render leaves a pending v1; the rerun produces v2 as the active master, so the test asserts an active master owned by the rerun job rather than version 1.
- tsx reports exit code 143 on SIGTERM even when the server exits 0; test accepts 0 or 143 (137 would be a SIGKILL) and proves the drain via the job row (queued, resumed_after_restart, lease released).
- Recovery runs only at startup, so the restart test waits for the killed render's lease to lapse before starting process B (a 5 s lease). Observation: a crashed instance's jobs are not recovered by a still-running sibling until restart.
- Dedup test uses an injected counting fetch (as in sceneClipHandler tests) rather than a local HTTP server; no network is reachable.

## Known Stubs
None.

## Self-Check: PASSED
