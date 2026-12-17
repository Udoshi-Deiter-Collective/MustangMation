---
phase: 01-observability-acceptance-harness-housekeeping
plan: 05
subsystem: client-ui
tags: [observability, acceptance-harness, error-reference]
requires: [01-04]
provides: [publicationBlockers, renderBlocker, stage data-testids, ErrorNotice plumbing in Stages 2-5]
key-files:
  created: [src/utils/productionRun.test.ts]
  modified: [src/utils/productionRun.ts, src/App.tsx, src/components/Stage2ScriptWriter.tsx, src/components/Stage3Animator.tsx, src/components/Stage4VideoProducer.tsx, src/components/Stage5PublisherMonitor.tsx]
requirements: [OBS-01, TEST-03]
completed: 2026-12-16
---

# Phase 1 Plan 05: Stage error references and blocker explanations Summary

Stage 2-5 errors, workspace import/sync notices, Stage 4 export notice and Stage 5 publish feedback/toasts now show a copyable "Reference: xxxxxxxx" when the server returned a correlationId. Blocked Master MP4 and Proceed-to-Publish actions explain themselves, with stable data-testids for the acceptance harness.

## Tasks
1. Blocker helpers (`renderBlocker`, `publicationBlockers`, 7 unit tests) and App/Stage 2/3 ErrorNotice plumbing - 08df423
2. Stage 4 references, explanations, selectors (render-master-button, render-blocked-reason, publish-blocked-reason, file-checks/file-check with data-check-id/data-passed, export-notice, youtube-unlisted-checkbox, proceed-to-publish-button, stage-error) - 85b2c8c
3. Stage 5 publish notices/toasts with references (partial all-platform failure uses first failed item's correlationId) - c1d7d52

## Deviations from Plan
- `syncNotice` is consumed as a string by TopBar (outside this plan's files), so it stays a string; a separate `syncReference` state carries the correlation ID and is rendered via ErrorReference in the main notice. No other deviations.
- External-run "Open Stage 5 Publish" button left unchanged (plan scopes the blocker list to the QA-gate Proceed button).

## Verification (all in this worktree)
- `npm run lint` (tsc --noEmit): 0 errors
- `npx vite build`: "built in 281ms"
- `npm test`: tests 97, pass 97, fail 0
- grep for `err instanceof Error ? err.message` in App and Stage 2-5: none

## Known Stubs
None.

## Self-Check: PASSED
