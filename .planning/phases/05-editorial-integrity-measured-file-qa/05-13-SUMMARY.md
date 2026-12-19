---
phase: 05-editorial-integrity-measured-file-qa
plan: 13
subsystem: media-qa-api
tags: [caption-timings, requalify, file-qa, audit]
requires: [05-07, 05-09, 05-10, 05-11]
provides:
  - server/mediaQaRoutes.ts (registerMediaQaRoutes, validateTimingEdit)
  - GET/PUT /api/topics/:topicId/caption-timings
  - POST /api/topics/:topicId/master/requalify
  - audit action master.requalified (group "Re-run QA")
affects: [05-14, 05-17]
key-files:
  created: [server/mediaQaRoutes.ts, server/mediaQaRoutes.test.ts]
  modified: [server/auth/routePolicy.ts, server/registerRoutes.ts, src/types/auth.ts]
requirements: [QA-04, QA-01, QA-02, QA-03]
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 13: Caption timing API and Re-run QA Summary

Editors can read and correct word timings (basis-checked, validated, optimistic write that stales only the master) and re-measure the stored active master with no render and no provider call, which is the only route for a pre-Phase 5 master to become publishable.

## Behaviour

- GET builds basis and baseline through `renderCaptionBasis`/`computeCaptionBaseline` (LRU 50, only available baselines cached). PUT validates (`TIMINGS_STALE` 409, count, finite, start<end, 0..duration+0.5, non-decreasing starts, strict body), rounds to 0.01, writes `stage4.captionTimings` through `applyWriteBatch` with expects on captionTimings and scenes (`RUN_CHANGED` 409). Reset drops `edited`, keeping only a provider transcript.
- Requalify: studio masters must be current (`MASTER_NOT_CURRENT`); layout is redrawn in memory every `LAYOUT_SAMPLE_EVERY_N_FRAMES` frames with `effectiveCaptionWords(...)` from the same basis the render uses; `probeMediaFile` measures the stored file; version details get qaSchema, passedAllHardChecks, requalifiedAt/By; the run's `masterRender.report` is updated when it still names the file; audit `master.requalified` written. Per-topic single flight (`REQUALIFY_IN_PROGRESS`), global max 2 (`REQUALIFY_BUSY`, 429).

## Deviations from Plan

1. [Rule 3] Added `master.requalified` to `AUDIT_ACTIONS` plus a `requalify` audit group in `src/types/auth.ts`; the audit writer rejects unknown actions.
2. Fonts are always registered before the redraw (needed for real glyph metrics); the recorded font status is still `not_recorded` for masters lacking `qaSchema`.
3. Run report write uses expect `stage4.masterRender` (the field model has no `.filename` leaf).
4. Both tasks landed in one commit (shared file); tests were written alongside, not as separate RED commits.
5. Overlap rule follows the plan (start may not precede the previous word's start), not the UI-SPEC's stricter "overlaps previous word"; 05-14 can tighten the client side.
6. The FFmpeg-backed legacy-master fixture is replaced by an injected probe and drawer, so all cases run everywhere without FFmpeg.

## Verification

`npm run lint`, `npm test` (1061/1061), `npm run build`: pass. `npm run test:render`: 30 pass, 1 skipped (flite absent), 0 fail on re-run; the first run had one failure (the known load-sensitive restart integration test) that did not reproduce.

## Known Stubs
None.

## Self-Check: PASSED
