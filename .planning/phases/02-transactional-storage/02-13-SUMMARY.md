---
phase: 02-transactional-storage
plan: 13
subsystem: client-ui
tags: [conflict-drafts, import-export, dialog]
requires: [02-06, 02-09, 02-12]
provides: [ConflictDraftsPanel, ImportConfirmDialog, server-side Export/Import wiring]
key-files:
  created: [src/components/ConflictDraftsPanel.tsx, src/components/ImportConfirmDialog.tsx]
  modified: [src/App.tsx]
requirements-completed: [DATA-03, DATA-05]
completed: 2026-12-16
---

# Phase 2 Plan 13: Conflict drafts panel and server-side Export/Import UI Summary

"Changes not saved" panel with Re-apply/Discard, replace-all Import confirmation dialog, and App wiring: Export via fetchWorkspaceExport(view), Import via importWorkspaceOnServer then sync.resetFromSnapshot(clearDrafts) and setView for this browser only.

## Commits
- f8b6276 components; 725931f App wiring (broken import opener); follow-up fix commit restores it (lint green after).

## Data-testids
- Panel: `conflict-drafts` (region), `conflict-draft` (attrs `data-kind`, `data-item-id`, `data-field`), `reapply-draft`, `discard-draft`
- Dialog: `import-confirm-dialog`, `confirm-import`, `import-confirm-error`

## Deviations
- Removed `createDefaultWorkspace`, `parseWorkspacePayload` use and now-unused sampleRun/topics imports from App (planned cleanup).
- Intermediate commit 725931f had a syntax error from a bad sed; fixed in the next commit.
- Re-apply button hidden for reason 'deleted' only when yours is undefined and field is not '*'.

## Gates
- npm run lint: tsc --noEmit exit 0
- npx vite build: built in 273ms
- npm test: tests 319, pass 319, fail 0 (no TEST_DATABASE_ADMIN_URL)

## Known Stubs
None.

## Self-Check: PASSED
