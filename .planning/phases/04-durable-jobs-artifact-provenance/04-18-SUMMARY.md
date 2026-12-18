---
phase: 04-durable-jobs-artifact-provenance
plan: 18
subsystem: client-jobs-ui
tags: [jobs, react, playwright, stage4]
requires: [04-06, 04-10, 04-15, 04-16]
provides: [job-based voiceover/render/clip UI, JobControlPanel, jobs e2e]
key-files:
  created:
    - src/components/JobControlPanel.tsx
    - e2e/jobs.spec.ts
  modified:
    - src/App.tsx
    - src/components/TopBar.tsx
    - src/components/Stage4VideoProducer.tsx
    - src/components/SceneClipControls.tsx
    - src/components/Stage3Animator.tsx
    - src/utils/apiClient.ts
    - e2e/acceptance.spec.ts
    - e2e/failure.spec.ts
key-decisions:
  - "New shared JobControlPanel wraps JobStatusPanel with the cancel, paid-retry and New take dialogs (used 3 times: render, voiceover, clip)."
  - "Finished results are applied through a stage4-only patch that never creates a run and never clears masterRender for tts."
  - "A deduplicated-succeeded render submit restores the master locally and shows the same success notice."
requirements: [JOB-01, JOB-02]
completed: 2026-12-18
---

# Phase 4 Plan 18: Job UI wiring Summary

Studio now submits voiceover, master render and scene clip as durable jobs with inline panels, a global TopBar Jobs indicator and tray, cancel/retry/New take dialogs, and Playwright coverage of start, progress, reload, cancel, permissions and dedup.

## Commits
- a8a478b: TopBar indicator, App job orchestration (submitVoiceoverJob, useJobTransitions, fetchArtifactBase64)
- 13a4b76: Stage 4 and scene clip controls on jobs (JobControlPanel)
- HEAD: Playwright specs

## Deviations from Plan
- [Rule 3] Added `src/components/JobControlPanel.tsx` to avoid triplicating dialog/cancel/retry logic; `Stage3Animator.tsx` passes the new `topicId` prop to SceneClipControls.
- [Rule 1] `acceptance.spec.ts` no longer waits for a workspace batch containing `stage4.masterRender`: the server now writes the master itself, so the client sends no such batch. The reload assertions prove persistence.
- Publish-blocker spec renders a real master (local FFmpeg, a few seconds) instead of mocking `/api/jobs`: the mocked result is client-only and `sync.refresh()` correctly replaces it with the stored run. The 500 reference spec still mocks `POST /api/jobs`.
- Stage 4 on a deduplicated-succeeded submit restores the master (if the run no longer records it) and shows the success notice, so an identical earlier render is not silently ignored.
- Jobs e2e: local renders finish in 3-9 s, so the permission and dedup specs submit via the API and act immediately; the tray "no Cancel button" check is asserted but is trivially true once the job finishes (server 403 is the strict assertion).

## Verification
`npm run lint` clean; `npm test` 803/803; `npm run build` ok; `npm run test:render` 13/13; `npm run test:e2e` 28/28 (includes visual.spec.ts). No live paid provider calls.

## Known Stubs
None.

## Self-Check: PASSED
