---
phase: 02-transactional-storage
plan: 14
subsystem: e2e
tags: [playwright, postgres, concurrency, cleanup]
requires: [02-09, 02-10, 02-11, 02-12, 02-13]
provides: [per-run e2e database, concurrent-editors spec, legacy storage removal]
key-files:
  created: [scripts/e2e-db.ts, e2e/concurrent-editors.spec.ts]
  modified: [server/db/testDb.ts, playwright.config.ts, e2e/global-teardown.ts, e2e/acceptance.spec.ts, e2e/visual.spec.ts, server/storage.ts, server/storage.test.ts, src/utils/workspaceSync.ts]
requirements-completed: [DATA-01, DATA-03, DATA-05]
completed: 2026-12-17
---

# Phase 2 Plan 14: E2E on PostgreSQL, two-editor proof, legacy removal

Each Playwright run creates and migrates `mustangmation_e2e_<epoch>_<hex>` (via `scripts/e2e-db.ts prepare`, which first sweeps e2e databases older than 6 h by exact regex), the server runs against it, and globalTeardown drops it. Credential blanking is preserved. The acceptance spec waits on `POST /api/workspace/batch`. A new serial spec drives two browser contexts through ban-list merge, monetization field merge, and a same-field clash that becomes a draft which is re-applied (clash 1) or discarded (clash 2). Whole-document persistence is removed from `server/storage.ts`.

## Commits (5327f1a..HEAD)
- b072be0 test: per-run e2e PostgreSQL database
- fix: bind default timers in WorkspaceSync
- test: acceptance on batch endpoint and two-editor concurrency spec
- refactor: remove whole-document workspace persistence from storage
- docs: this summary

## Gate results
- `npm run lint`: tsc --noEmit 0 errors
- `npx vite build`: built in 287ms
- `npm test` (real PG): 315 tests, 315 pass (3 runs; the first full run showed 1 failure that did not reproduce in two reruns and left no log; likely load from parallel plan 02-15)
- `npm run test:render`: 5 tests, 5 pass
- `npx playwright test`: 15 passed (acceptance 1, concurrent-editors 3, failure 3, harness 1, visual 7)
- concurrent-editors spec x3: 3 passed each time
- legacy grep (loadWorkspaceFromDisk|saveWorkspaceToDisk|saveWorkspaceFromClient|getWorkspaceRevision over server server.ts mcp-stdio.ts src): empty
- No mustangmation_e2e_* / mustangmation_test_* databases remain on host PG.

## Deviations from Plan
1. [Rule 1 - Bug] `src/utils/workspaceSync.ts`: default `setTimer/clearTimer` were the bare `setTimeout`/`clearTimeout` called as methods of the sync object, throwing "Illegal invocation" in real browsers on every debounced save (unit tests inject fakes, so it was never caught). Bound to globalThis. This surfaced as the render error "Illegal invocation" in acceptance.
2. [Rule 3 - Blocking] `e2e/visual.spec.ts` (not in files_modified): the "all stages" tests relied on topic 013 being the selected topic, formerly persisted in the shared workspace file by the acceptance spec; selection is now per-browser view state. Added `selectTopic013(page)` after sign-in.
3. Acceptance save matcher uses `stage4.masterRender` (the batch carries per-field changes, so the literal `"masterRender"` never appears) instead of `"masterRender"`.
4. Worktree was at a3310b7; reset --hard to 5327f1a as instructed.

## Known Stubs
None.

## Self-Check: PASSED
