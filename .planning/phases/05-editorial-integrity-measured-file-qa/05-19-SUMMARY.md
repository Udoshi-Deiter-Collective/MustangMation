---
phase: 05-editorial-integrity-measured-file-qa
plan: 19
subsystem: e2e
tags: [playwright, claims, fonts, csp]
requirements-completed: [EDIT-01, EDIT-02, EDIT-03, QA-04, QA-05]
key-files:
  created: [e2e/claims.spec.ts, e2e/fonts.spec.ts, e2e/support/claims.ts]
  modified: [e2e/approvals.spec.ts, e2e/failure.spec.ts]
metrics:
  completed: 2026-12-18
---

# Phase 5 Plan 19: Phase 5 browser coverage Summary

Playwright now proves the claims journey (source, dead link not blocking, flag acknowledgement, sign-off, invalidation), the word-timing save, self-hosted fonts with Google hosts blocked, and the fail-closed claims blocker in the existing failure spec.

Commit: a451985 (single commit for all three tasks; they share the support helper).

## Verification
- `npm run lint` clean; `npm test` 1081/1081; `npm run build` ok; full `npm run test:e2e` 39/39 passed (3.6m).

## Deviations
- Copy: UI reads "Resolve 1 claim flag before signing off." (singular); the spec asserts the real copy, not the plan's "flag(s)".
- Word-timing test nudges word 1 earlier, not later: estimated timings are back-to-back so a later nudge overlaps and disables Save.
- Source add waits 2.5 s so the workspace save lands before the server-side claims review reads it.
- failure.spec matches the claims blocker as `/Claims (haven't been signed off|need re-sign-off)/` because claims.spec (runs earlier on the shared workspace) leaves the node at "Needs re-sign-off". Sole-blocker assertions unchanged.
- `ensureClaimsSignedOff` decides from badge wording (a stale node still shows "Approved by" meta text).
- No product code changed. approvals/acceptance/roles/jobs/visual needed no other edits.

## Notes
- Host load (avg ~60 from parallel executors) caused PG statement timeouts (57014) in one earlier full run; a quiet-host rerun was green. Leftover scratch DBs I created were dropped; none remain.

## Self-Check: PASSED
