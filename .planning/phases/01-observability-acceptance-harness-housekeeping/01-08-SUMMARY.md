---
phase: 01-observability-acceptance-harness-housekeeping
plan: 08
subsystem: ci-docs
tags: [ci, playwright, lockfile, docs]
requirements: [TEST-02, OPS-03, OPS-05, OPS-02]
key-files:
  modified: [.github/workflows/ci.yml, .dockerignore, playwright.config.ts, APPLICATION_ARCHITECTURE.md, HANDOFF.md, DEVELOPMENT_CHECKLIST.md, README.md]
  deleted: [bun.lock]
metrics:
  completed: 2026-12-16
---
# Phase 1 Plan 08: CI e2e gate, single lockfile, doc fixes Summary

CI now runs an "E2E acceptance (Playwright)" job on every PR/push (report + traces uploaded on failure only), fails on non-npm lockfiles, bun.lock is removed, and docs describe the shipped limits, logging and correlation IDs.

## Commits
- ci(01-08): E2E Playwright job, single-lockfile guard, remove bun.lock
- docs(01-08): limits table, logging/correlation notes, 29c2bb0 drift fixes

## Deviations from Plan
- [Rule 3] `playwright.config.ts` hardcoded `LOG_LEVEL: 'info'` in the webServer env, which would override the job-level setting. Changed to `process.env.LOG_LEVEL ?? 'info'` and set `LOG_LEVEL: warn` in the e2e job env to avoid log flooding (per orchestrator instruction).
- upload-artifact pinned to `@v7` (latest release is v7.0.2, consistent with checkout/setup-node v7) instead of v4.
- Worktree base was wrong at start; reset to b2a1cf2.
- docker-compose already defaulted to the `studio-data` volume; docs edits only.
- DEVELOPMENT_CHECKLIST.md: 36 changed lines (targeted); an extra sentence on `npm run test:e2e` added to the run paragraph.

## Gates
- `npm run lint` (tsc --noEmit): 0 errors
- `npx vite build`: built in 291ms
- `npm test`: tests 114, pass 114, fail 0
- ci.yml parses (python yaml); `test ! -e bun.lock`; lockfile-guard shell logic exits 0 locally
- Not run locally: `npm run test:e2e` (unchanged by this plan; CI job covers it)

## Known Stubs
None.

## Self-Check: PASSED
