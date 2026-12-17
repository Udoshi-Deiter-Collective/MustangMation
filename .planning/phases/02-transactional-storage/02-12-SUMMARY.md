---
phase: 02-transactional-storage
plan: 12
subsystem: client-cutover
tags: [sync-engine, view-state, react-hook]
requires: [02-06, 02-08]
provides:
  - workspaceView pure helpers (combine/split/resolve)
  - useWorkspaceSync hook
  - App cutover to server-only load with per-item saves
affects: [02-13, 02-14]
key-files:
  created: [src/utils/workspaceView.ts, src/utils/workspaceView.test.ts, src/hooks/useWorkspaceSync.ts]
  modified: [src/App.tsx, src/utils/apiClient.ts]
requirements-completed: [DATA-03]
completed: 2026-12-16
---

# Phase 2 Plan 12: useWorkspaceSync and App cutover Summary

Pure combine/split of shared data and per-browser view state, one hook exposing the `[workspace, setWorkspace]` shape, and an App wrapper that loads from the server only (blocking error with correlation id and Retry) while StudioWorkspace keeps its handlers unchanged.

## Tasks
1. View helpers (9 tests) and hook: ef9bc85
2. App cutover, legacy client functions removed: 30f8766

## Decisions
- setWorkspace tracks the latest combined workspace in a ref and updates it synchronously, so chained functional updates in one tick compose.
- Sync notice is derived (offline / lastError); correlation id shown through the existing ErrorReference.
- `createDefaultWorkspace` kept because the old Import handler (replaced in 02-13) still uses it.
- handleAddTopic reserves a server id first; reservation failure toasts "Could not add the topic." (server error message shown via toErrorNotice).

## Deviations from Plan
None. App keeps its default export (StudioLogin imports it that way). `fetchWorkspaceFromServer` and `saveWorkspaceToServer` removed; PR #9 admin exports untouched.

## Gate results
- npm run lint: tsc --noEmit exit 0
- npx vite build: built in 346ms
- npm test: tests 296, pass 296, fail 0 (run without TEST_DATABASE_ADMIN_URL)

## Known Stubs
None.

## Self-Check: PASSED
