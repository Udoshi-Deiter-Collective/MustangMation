---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 02
subsystem: ui-accessibility
tags: [a11y, focus-management, document-title, forced-colors, focus-trap]
requires: []
provides:
  - stageFocus helpers (STAGE_NAMES, stageDocumentTitle, labelStageHeading, focusStageHeading, SIGN_IN_TITLE)
  - useFocusTrap restoreFallbackRef and isBusy options (for plan 06-07)
affects: [src/App.tsx, src/components/StudioLogin.tsx, src/index.css, src/utils/useFocusTrap.ts]
key-files:
  created: [src/utils/stageFocus.ts, src/utils/stageFocus.test.ts]
  modified: [src/App.tsx, src/components/StudioLogin.tsx, src/index.css, src/utils/useFocusTrap.ts]
requirements-completed: [A11Y-01, A11Y-02]
duration: ~15 min
completed: 2026-12-19
---

# Phase 6 Plan 02: Stage focus, titles and focus-ring contract Summary

Stage changes now move focus to the new stage h1 and set `document.title` to "{stage} - MustangMation Studio"; sign-in errors are wired to both fields; focus rings survive forced-colors; `useFocusTrap` gains fallback-restore and busy-Esc options.

## Commits
- 6efeaf4: stageFocus helpers + 6 node:test tests
- 99225cc: App/StudioLogin wiring (effect on `activeStage`, `main` labelled by the h1 with tabIndex -1, `focusHeadingOnMount` set only on sign-in/link entry, Dismiss aria-labels, aria-invalid/aria-describedby, password refocus after failure, sign-in title)
- 073c626: forced-colors `Highlight` ring, no ring on programmatic `h1/h2/main[tabindex=-1]`, `restoreFallbackRef` and `isBusy` in useFocusTrap

## Decisions
- Title uses only the fixed stage name (T-06-02-01).
- Focus is moved in a requestAnimationFrame after the stage renders; the first run (reload) moves no focus unless the user just signed in.
- Existing `outline-none` hits (JobStatusPanel, OnboardingModal, AccessDenied, JobsTray, ImportConfirmDialog, ClaimsSignOffSheet, JobCostDialog, JobCancelDialog, ScriptTuningPanel x2) are all programmatically focused tabindex=-1 headings/dialog containers, not interactive controls, so none were changed.

## Deviations
None to the plan. (Task 2's "restored session moves no focus" relies on session restore not passing through `enterApp`; confirmed in code.)

## Verification
- `npm run lint`: pass. `npm test`: 1129 pass, 0 fail. `npm run build`: pass.
- Playwright acceptance, invite, visual (first run): 9/9 pass. jobs, import-dialog, visual (after task 3): 13 pass, 1 fail.
- The 1 failure, `visual.spec.ts` "mobile viewport ... drawer dismisses with Escape", fails on an unexpected browser `console.error: 404 (Not Found)` for a resource. It fails identically when run in isolation against the base commit e2c34b1 (src reverted), so it is pre-existing/order-dependent and not caused by this plan. It passed in the earlier full-file run. Not fixed (out of scope); deferred to the orchestrator/verifier.
- Not covered: no new Playwright spec asserting focus-on-stage-change was added; only the helper unit tests.

## Self-Check: PASSED
