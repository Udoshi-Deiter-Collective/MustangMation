---
phase: 04-durable-jobs-artifact-provenance
plan: 11
subsystem: jobs
tags: [render, ffmpeg, versions, provenance, abort, timeout]
requires: [04-03, 04-05, 04-08, 04-09]
provides:
  - server/jobs/handlers/render.ts createRenderHandler (prepare with afterVoiceover option, reuseSucceeded, run, recover)
  - server/headlessRenderer.ts abortable engine; exports validateStoryboard, RENDER_INPUT_FIELDS, RUN_CHANGED_MESSAGE, HeadlessRenderOptions, RenderStep
  - finalizeMasterArtifact filename/failedFilename; signal threaded through headlessAudio and runStage4TtsSynthesis
affects: [04-15, 04-16, 04-17, 04-22]
key-files:
  created: [server/jobs/handlers/render.ts, server/jobs/handlers/render.integration.ts]
  modified: [server/headlessRenderer.ts, server/headlessAudio.ts, server/mediaEngine.ts, server/pipelineService.ts, package.json]
decisions:
  - "Progress is whole percent of frames fed to FFmpeg, reported only on change; the runtime throttles writes"
  - "Timeout and cancel set a 'terminated' error before SIGKILL so the FFmpeg close event reports TIMED_OUT/AbortError, not a generic FFmpeg failure"
  - "Run write-back diffs against the latest stored run (keeps unrelated edits) with expectations taken from the run read at render start"
  - "prepare calls adoptTopicIfNeeded so legacy voiceover files are versions before the narration check"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 11: Render job handler Summary

The master render is now an abortable, step- and progress-reporting engine wrapped in a job handler. Each render reserves a versioned master file (`..._master_vN.mp4`, `_vN_failed.mp4` on QA failure), stamps the storyboard, voiceover, caption, visual and input revisions, and refuses stale narration with 409 NARRATION_STALE in both prepare and run. Cancel, shutdown and RENDER_TIMEOUT_SECONDS SIGKILL FFmpeg and remove the work dir. A timeout is a retryable TIMED_OUT failure.

## Commits
- 9e55e0f: engine (abort, progress, timeout, versioned names)
- 92f69f1: handler and real-FFmpeg integration test (8 cases, added to test:render)

## Verification
- `npm run lint` clean; `npm test` 745 pass / 0 fail; `npm run build` ok; `npm run test:render` 13/13 (real FFmpeg, scratch PostgreSQL).
- `npm run test:e2e` was not run (not requested; no caller uses the handler yet).

## Deviations from Plan
- **[Rule 3] `runStage4TtsSynthesis` gained an optional `signal`** (server/pipelineService.ts, not in the plan's file list), passed to ElevenLabs and local synthesis. The Gemini TTS call is not abortable (the SDK call takes no signal here), so a cancel during a paid Gemini render waits for it to return.
- The worktree was reset to the specified base 7d17bd1 before any work.
- `activeRenders` guard kept; the handler passes `skipActiveGuard` (removal is 04-22).

## Known Stubs
None. The handler is not registered until 04-15.

## Self-Check: PASSED
