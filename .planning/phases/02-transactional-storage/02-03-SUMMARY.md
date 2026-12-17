---
phase: 02-transactional-storage
plan: 03
subsystem: storage
tags: [postgres, repository, concurrency, change-feed]
requires: [02-01, 02-02]
provides:
  - server/db/workspaceRepository (snapshot, applyWriteBatch, change feed, reserveId, receipts, artifacts, commitWorkspaceEdit)
  - replaceWorkspaceData (one-transaction replace-all)
  - ConflictError / RejectedWriteError with code+details passthrough in formatApiError
key-files:
  created: [server/db/conflicts.ts, server/db/runRows.ts, server/db/replaceWorkspace.ts, server/db/workspaceRepository.ts, server/db/workspaceRepository.test.ts, server/db/concurrency.test.ts]
  modified: [server/pipelineService.ts]
requirements-completed: [DATA-01, DATA-03]
completed: 2026-12-16
---

# Phase 2 Plan 03: PostgreSQL workspace repository Summary

Row-locked (`FOR UPDATE`) per-item writes with field-level `mergeItem`, serialized change_seq stamping under WRITER_LOCK, tombstoned deletes, change feed, id reservation, append-only receipts, render-artifact metadata, replace-all, and atomic server-side `commitWorkspaceEdit` raising structured 409s.

## Commits
- 6bd1dc0 conflicts, runRows, replaceWorkspace, formatApiError passthrough
- 2066fc9 workspaceRepository + 16 repository tests
- concurrency tests commit (6 tests, each looped 5x inside the test)

## Gate results
- `npm run lint`: tsc --noEmit clean
- `npx vite build`: built in 293ms
- `npm test`: tests 211, pass 211, fail 0 (real PG); concurrency suite additionally run 4 extra times standalone: 6/6 pass each time
- No `mustangmation_test_*` databases remain (each test asserts its own DB is gone via databaseExists)

## Deviations from Plan
- Worktree base was a3310b7; reset --hard to 212b40c as instructed.
- Task 3 tests: topic status writes use valid enum values ('scripting'/'queued'); the plan's repeat loop is implemented as a 5-iteration loop inside each concurrency test.
- Repository test replaced "run write with ttsAudioBase64 via create" by replace-all (create over a live run is a field merge, not an overwrite) plus an update write for telemetry rows.

## Known Stubs
None.

## Self-Check: PASSED
