---
phase: 01-observability-acceptance-harness-housekeeping
plan: 07
subsystem: testing
tags: [playwright, e2e, acceptance, visual]
requires: [01-01, 01-02, 01-03, 01-05, 01-06]
provides: [playwright harness, acceptance spec, failure spec, visual spec]
key-files:
  created: [playwright.config.ts, e2e/support/studio.ts, e2e/global-teardown.ts, e2e/visual.spec.ts, e2e/acceptance.spec.ts, e2e/failure.spec.ts]
  modified: [package.json, package-lock.json, .gitignore]
  deleted: [scripts/e2e-visual-check.mjs]
metrics:
  completed: 2026-12-16
---

# Phase 1 Plan 07: Playwright acceptance harness Summary

`npm run test:e2e` now builds and boots an isolated, credential-free production server (random port, temp DATA_DIR, per-run admin credentials) and runs 11 Playwright tests: Topic 013 acceptance render, three failure paths, and the migrated visual suite.

## Commits
- 4f0d675 chore(01-07): Playwright config, helpers, teardown
- 7b65e0d test(01-07): visual.spec.ts migration, script removed
- (final) test(01-07): acceptance and failure specs

## Deviations
- [Rule 1 - test bug] `signIn` waits for the header Sign out button instead of the "Topic Production Queue" h1: the workspace restores the last-open stage, so the landing heading is not always Stage 1. The visual add-topic test now opens 'The List' explicitly.
- [Rule 1 - test bug] The unlisted-check test asserts zero blocked-reason panels containing the label, since the panel disappears entirely once all blockers clear (master present from the acceptance test).
- Visual spec: all sections of the current script ported, including Admin "Pillars and Topics". Sign-in uses generated credentials, not admin/admin.

## Quality gates
- `npm run lint`: 0 errors. `npx vite build`: built OK. `npm test`: 114 pass, 0 fail.
- `npm run test:e2e` run 1: 11 passed (25.8s). Run 2: 11 passed (25.7s). No flakiness observed.

## Issues Found
None (no app defects).

## Self-Check: PASSED
