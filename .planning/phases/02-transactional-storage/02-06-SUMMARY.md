---
phase: 02-transactional-storage
plan: 06
subsystem: client-sync
tags: [idempotency, sync-engine, drafts, background-refresh]
requires: [02-02]
provides:
  - WorkspaceSync engine (per-item diffs, persisted pending batch and drafts, 12 s refresh)
  - idempotent studioRequest, structured API error code/details
  - workspace API client functions, per-browser view state
affects: [02-09, 02-12, 02-13]
key-files:
  created: [src/utils/workspaceSync.ts, src/utils/workspaceSync.test.ts, src/utils/studioRequest.test.ts, src/utils/viewState.ts]
  modified: [src/utils/apiError.ts, src/utils/studioRequest.ts, src/utils/apiClient.ts]
requirements-completed: [DATA-03, DATA-04]
completed: 2026-12-16
---

# Phase 2 Plan 06: Browser sync engine and request plumbing Summary

Framework-free `WorkspaceSync` sends only per-item diffs with idempotency keys, rebases on conflicts and remote changes, persists drafts and the pending batch, and refreshes in the background.

## Tasks
1. Idempotent studioRequest, apiError code/details, workspace client, view state: 0146ba8
2. WorkspaceSync engine and tests (19 tests, fake server built on the real `mergeItem`): see git log

## Decisions
- Conflict handling assumes the server leaves a conflicted row unchanged and returns its stored value/version (per 02-03), so non-clashing local fields stay pending and are re-sent with the new baseVersion.
- Result application never moves a baseline backwards (version guard), which keeps a replayed pending batch after reload safe; replayed conflicts/rejections draft from the server conflict info or the write itself.
- Refresh failures back off 2 s..60 s before the next poll (T-02-32).

## Deviations from Plan
None. viewState tests live in studioRequest.test.ts (only listed test file for Task 1).

## Gate results
- `npm run lint`: tsc --noEmit exit 0
- `npx vite build`: built in 290ms
- `npm test`: tests 217, pass 217, fail 0 (no database needed by these tests)
- PR #9 admin exports in apiClient.ts unchanged; legacy fetchWorkspaceFromServer/saveWorkspaceToServer kept (removed in 02-12).

## Known Stubs
None.

## Self-Check: PASSED
