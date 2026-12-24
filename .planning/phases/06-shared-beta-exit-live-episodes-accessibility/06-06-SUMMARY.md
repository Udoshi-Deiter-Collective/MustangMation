---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 06
subsystem: usability-run
tags: [a11y, usability, timeline, read-only]
requires: []
provides:
  - server/usabilityTimeline.ts (buildTimeline, taskDuration, renderTimelineMarkdown)
  - scripts/usability-timeline.ts (read-only timeline CLI)
  - usability protocol, facilitator sheet, USABILITY-RUN.md template
affects: [06-17]
key-files:
  created:
    - server/usabilityTimeline.ts
    - server/usabilityTimeline.test.ts
    - scripts/usability-timeline.ts
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-USABILITY-PROTOCOL.md
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-FACILITATOR-SHEET.md
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/USABILITY-RUN.md
decisions:
  - Timeline CLI is read-only at three layers: connection default_transaction_read_only, explicit `set transaction read only`, SELECT-only code
  - Window capped at 4 hours; only four timestamp fields are extracted from runs JSON
metrics:
  tasks: 2
  completed: 2026-12-18
requirements: [A11Y-03]
---

# Phase 6 Plan 06: Usability run preparation Summary

A seven-task usability protocol with facilitator sheet and results template, plus a read-only CLI that turns audit, job and run timestamps into a per-participant timeline.

## Commits

- 1229e0a: timeline module, 7 tests, CLI
- b58fa2e: protocol, facilitator sheet, USABILITY-RUN.md

## Deviations from Plan

**1. Smoke test not run against production.** The plan's acceptance criterion asked for a smoke run against the `mustangmation` database. The execution instructions for this worktree forbid touching the production database, so the CLI was exercised against a scratch `mustangmation_test_*` database instead (dropped afterwards). It printed the table header and a row, rejected a 5-hour window (exit 2), and rejected an unknown participant (exit 1). The production smoke run remains for the orchestrator or user.

**2. [Rule 1] Connection option types.** postgres.js types `default_transaction_read_only` as boolean and `statement_timeout` as number, so the CLI passes `true` and `15000` rather than the plan's string values. The scratch run confirmed it connects and reads.

## Known Stubs

USABILITY-RUN.md and the facilitator sheet are intentionally blank templates, filled in plan 06-17.

## Verification

- `npx tsx --test server/usabilityTimeline.test.ts`: 7 pass
- `npm run lint`: clean
- Acceptance greps: no insert/update/delete in the CLI, window cap present, seven tasks in protocol
- `npm test`: 1130 pass, 0 fail

## Self-Check: PASSED
