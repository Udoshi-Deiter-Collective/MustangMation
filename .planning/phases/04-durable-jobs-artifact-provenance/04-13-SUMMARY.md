---
phase: 04-durable-jobs-artifact-provenance
plan: 13
subsystem: jobs
tags: [scene-clip, runway, veo, resume, cancel]
requires: [04-03, 04-05, 04-08]
provides:
  - server/jobs/handlers/sceneClip.ts createSceneClipHandler, RUNWAY_API
  - server/sceneClips.ts exports runwayHeaders, downloadClipOutput, readClipMetadata, writeClipMetadata, RUNWAY_API, StoredClip
key-files:
  created: [server/jobs/handlers/sceneClip.ts, server/jobs/sceneClipHandler.test.ts]
  modified: [server/sceneClips.ts]
decisions:
  - "Handler takes test seams (routing, headers, sleep, fetchImpl) so no test touches the network or credential store"
  - "A pending version left by a crash mid-download is reused by filename on resume instead of colliding on the unique file name"
  - "Provider-timeout leaves .clips metadata pending (the task may still finish); FAILED marks it failed"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 13: Scene clip job handler Summary

Runway/Veo scene clips run as durable jobs: one paid submit, task id plus spent_at persisted before the first poll, elapsed-only polling (never setProgress), allowlisted download into a versioned `VID_<code>_scene_<n>_<taskId>.mp4`, resume by stored task id (restart and adopted resume-only jobs), and provider-side DELETE on cancel.

## Commits
- Task 1 refactor of sceneClips.ts shared helpers (legacy start/get kept; dataDir plumbed through)
- 67112e3: handler and tests (9 real-PG tests with a counting fake Runway)

## Verification
`npm run lint` clean; `npm test` 754 pass / 0 fail; `npm run build` ok; pipelineRoutes tests green. `test:render` and e2e not run. No live Runway calls.

## Deviations from Plan
None of substance. Added reuse of an existing pending version by filename (Rule 2, crash-resume correctness). Poll tolerance counts every failure type up to 5.

## Known Stubs
None. Handler is registered in 04-15.

## Self-Check: PASSED
