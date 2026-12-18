---
phase: 04-durable-jobs-artifact-provenance
plan: 10
subsystem: client-jobs-ui
tags: [jobs, react, a11y, components]
requires: [04-06]
provides: [JobStatusPanel, JobProgressBar, JobsTray, JobsIndicator, JobCancelDialog, JobCostDialog, jobAnnounce]
affects: [04-18]
key-files:
  created:
    - src/utils/jobAnnounce.ts
    - src/utils/jobAnnounce.test.ts
    - src/components/JobProgressBar.tsx
    - src/components/JobStatusPanel.tsx
    - src/components/JobsTray.tsx
    - src/components/JobsIndicator.tsx
    - src/components/JobCancelDialog.tsx
    - src/components/JobCostDialog.tsx
  modified:
    - src/index.css
key-decisions:
  - "Percent is announced to assistive tech only at 25/50/75/100% milestones; step changes and terminal states always."
  - "Tray width follows UI-SPEC (400px) rather than the plan's 420px."
requirements: [JOB-01, JOB-02]
completed: 2026-12-18
---

# Phase 4 Plan 10: Job UI components Summary

Inline job panel, progress bar, Jobs indicator, non-modal tray and the cancel and cost alertdialogs, built on the 04-06 store and formatter. None are mounted (04-18 mounts them).

## Commits
- ca2b15a: announcement helper, progress bar, inline panel, `job-slide` keyframes
- 7c5025a: indicator, tray, cancel and cost dialogs

## Deviations from Plan
- Tray width is 400px (UI-SPEC) instead of the plan's 420px.
- Paid-retry from the tray goes through `JobCostDialog` and sends `confirmPaid: true`; other retries send `{}`.
- Tests for jobAnnounce were written together with the implementation (no separate RED commit).

## Known limitation
- Cancelled jobs read "Cancelled by {creator}" because `JobView` has no canceller field. The panel and tray use `failureText` from 04-06 unchanged; fix belongs in the server view and the formatter.

## Verification
`npm run lint`, `npm test` (718 pass, 0 fail), `npm run build` green. `test:render` not run (components unmounted, no render changes).

## Known Stubs
None. Components take all data from the 04-06 store or props.

## Self-Check: PASSED
