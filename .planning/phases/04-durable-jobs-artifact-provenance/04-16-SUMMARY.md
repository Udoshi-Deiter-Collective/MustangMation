---
phase: 04-durable-jobs-artifact-provenance
plan: 16
subsystem: jobs
tags: [job-routes, compat, route-policy, publish, imported-masters]
requires: [04-09, 04-15]
provides:
  - server/jobs/routes.ts registerJobRoutes, requestJobPrincipal
  - GET/POST /api/jobs, GET /api/jobs/:jobId, POST cancel and retry (editor policy)
  - legacy render-headless, tts (with topicCode) and scene-clip routes backed by jobs
  - markMasterPublished after non-failed receipts; imported masters recorded as versions
affects: [04-17, 04-18]
key-files:
  created: [server/jobs/routes.ts, server/jobs/routes.test.ts]
  modified: [server/pipelineRoutes.ts, server/pipelineRoutes.test.ts, server/routeRecording.ts, server/registerRoutes.ts, server/auth/routePolicy.ts]
decisions:
  - "tts with a topicCode that matches no live topic falls back to the legacy synchronous path, so topic-less callers still work"
  - "Legacy render by topicCode renders the stored run; the posted storyboard is only validated and compared (409 RUN_CHANGED after 5 s of mismatch)"
  - "Scene-clip refresh no longer calls the provider; status comes from the active clip version, newest clip job, then .clips metadata"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 16: Job routes and legacy compat Summary

Jobs are reachable over HTTP (202 submits, list, get, cancel with owner/admin check, paid-retry confirmation), and the legacy render, voiceover and scene-clip endpoints now submit durable jobs and keep their response shapes, waiting up to JOB_COMPAT_WAIT_SECONDS before answering 202 with the job.

## Commits
- 57bb26a: job HTTP API with route policy
- HEAD: legacy endpoints on jobs, published and imported master versions

## Verification
`npm run lint` clean; `npm test` 793/793; `npm run build` ok; `npm run test:render` 13/13; `npm run test:e2e` 23/23. No live provider calls (fake JobService and stubs).

## Deviations from Plan
- Removed the now-unused `renderHeadlessMaster`, `renderWorkspaceMaster`, `getSceneClip`, `startSceneClip` entries from `defaultPipelineProviders`; added `jobService`.
- `/api/pipeline/tts` saved file is now the versioned job file (`VID_<code>_voiceover_vN.wav`), so `savedFilename` is versioned rather than `VID_<code>_voiceover.wav`.
- Imported-master versions use the original file name; a second upload or transcode reusing the same file name hits the unique file-name constraint, which is logged and not thrown (the master is on disk and in render_artifacts).
- `/api/jobs` cursor longer than 200 characters gives the same 'Invalid jobs cursor.' 400.

## Known Stubs
None.

## Self-Check: PASSED
