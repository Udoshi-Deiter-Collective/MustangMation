---
phase: 01-observability-acceptance-harness-housekeeping
plan: 03
subsystem: api
tags: [express, body-limits, 413, upload]
requires: [01-01]
provides: [server/requestLimits.ts, server/mediaUpload.ts]
affects: [server.ts, .env.example]
key-files:
  created: [server/requestLimits.ts, server/requestLimits.test.ts, server/mediaUpload.ts]
  modified: [server.ts, .env.example]
requirements: [OPS-02, OBS-01]
duration: ~10min
completed: 2026-12-16
---

# Phase 1 Plan 03: Request limits Summary

Centralized body parsing in `server/requestLimits.ts` (STUDIO_JSON_LIMIT_MB 1-200 default 10, STUDIO_MEDIA_JSON_LIMIT_MB 1-1024 default 50, fixed 16 KB auth/admin) with JSON 413/400 responses carrying correlationId; upload handler extracted verbatim to `server/mediaUpload.ts`.

## Tasks
1. Limits module, handler extraction, server.ts wiring, .env.example - commit in git log (feat(01-03))
2. Real-listener tests (9 tests: classification, clamps, standard, configured, account, malformed, under-limit, declared upload, chunked upload + temp cleanup) - test(01-03)

## Deviations
- Worktree base was wrong at start (a9002cd); reset to a611ce1 as instructed.
- None otherwise. `installBodyParsers` keeps `rebindRequestContext` right after the parsers; correlation middleware remains first.

## Gates
- `npm run lint`: tsc --noEmit, 0 errors
- `npx vite build`: built in 331ms
- `npm test`: tests 99, pass 99, fail 0

## Self-Check: PASSED
