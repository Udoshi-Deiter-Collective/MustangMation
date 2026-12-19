---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 05
subsystem: docs
tags: [runbook, spend-ledger, orca, accessibility, live-episodes]
requires:
  - phase: 06-04
    provides: scripts/scratch-instance.ts CLI (start/stop/status)
provides:
  - Live run sheet for EPIS-01 scratch run and two EPIS-02 production episodes
  - Spend ledger with $10.00 cap and stop-and-ask rule
  - Orca screen-reader script and report template
affects: [06-12, 06-14, 06-16]
tech-stack:
  added: []
  patterns: [read-only verification via default_transaction_read_only]
key-files:
  created:
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-LIVE-RUN-SHEET.md
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-SPEND-LEDGER.md
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-ORCA-SCRIPT.md
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-ORCA-REPORT.md
  modified: []
key-decisions:
  - "Production is export-only in the run sheet; import happens only on scratch instances"
duration: 10min
completed: 2026-12-18
---

# Phase 6 Plan 05: Live Run Sheet, Spend Ledger and Orca Script Summary

Four operator documents: a per-step live run sheet (11 PAID markers, read-only verification SQL), a $10.00-capped spend ledger, and an Orca script plus report template for the Firefox and Chrome screen-reader pass.

## Tasks

1. Live run sheet and spend ledger: commit 2417466
2. Orca script and report template: commit d00d2a6

## Deviations from Plan

None. Documentation only. No production database queries were run; the queries exist only as text in the run sheet. The Orca step numbers (1.1 to 8.2) were added so the report can reference them.

## Known Stubs

None. The blank tables and fields are fill-in templates by design.

## Self-Check: PASSED

Acceptance greps: PAID count 11, write-SQL count 0, both browsers named twice or more, all three copy strings present, ledger table has 11 columns.
