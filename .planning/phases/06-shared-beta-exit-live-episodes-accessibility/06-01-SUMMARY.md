---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 01
subsystem: ui
tags: [a11y, aria-live, screen-reader, announcer]
requires: []
provides:
  - announce() utility with 2 s de-dup per politeness
  - Root LiveAnnouncer (polite role=status, assertive role=alert), always mounted
  - UI-SPEC job announcement copy (jobStartedText, announcementPoliteness)
affects: [06-accessibility plans, JobStatusPanel, JobsIndicator, ToastRegion, ApprovalChain, ClaimsSignOffSheet]
tech-stack:
  added: []
  patterns: [module-level listener store (mirrors toast.ts), single announcement channel]
key-files:
  created: [src/utils/announce.ts, src/utils/announce.test.ts, src/components/LiveAnnouncer.tsx]
  modified: [src/main.tsx, src/utils/jobFormat.ts, src/utils/jobFormat.test.ts, src/utils/jobAnnounce.ts, src/utils/jobAnnounce.test.ts, src/components/ToastRegion.tsx, src/components/JobsIndicator.tsx, src/components/JobStatusPanel.tsx, src/components/ApprovalChain.tsx, src/components/ClaimsSignOffSheet.tsx]
key-decisions:
  - "JobView has no topic title, so copy uses 'topic {topicCode}' in place of the UI-SPEC {topic title}."
  - "JobStatusPanel keeps routing progressAnnouncement through announce(); the terminal message is identical to JobsIndicator's, so the 2 s de-dup collapses it. Non-owner viewers still hear it."
  - "Job-started announcement is derived from the jobs store active list (first-seen running job of the current user, baseline snapshot skipped), since store transitions only fire on terminal states."
requirements-completed: [A11Y-02]
duration: 40min
completed: 2026-12-19
---

# Phase 6 Plan 01: Centralised live-region announcer Summary

All screen-reader announcements now flow through one `announce(message, politeness)` utility rendered into two always-mounted root regions. Job failures are spoken assertively and each critical-path event is spoken once.

## Tasks

| Task | Commit | Result |
| --- | --- | --- |
| 1. announce() + LiveAnnouncer | aee6b23 | 7 unit tests; regions mounted next to StudioLogin |
| 2. Job announcement copy | adbfae8 | New copy, started text, politeness helper, milestone wording |
| 3. Rewire five components | 816e458 | No aria-live left in the five components |

## Verification

- `npm run lint`: pass
- `npm test`: 1132 pass, 0 fail
- `npm run build`: pass
- `npx playwright test e2e/jobs.spec.ts e2e/claims.spec.ts e2e/approvals.spec.ts`: 15 passed

## Deviations from Plan

None in scope. Remaining `aria-live` uses exist in OneTimeLinkPage, AccountSettings and ErrorReference (not in this plan's file list; left for later plans).

## Known Stubs

None.

## Threat Flags

None. Messages render as React text children only, are trimmed and capped at 300 characters, and failure text uses only the server-sanitised `job.error.message`.

## Self-Check: PASSED
