---
phase: 04-durable-jobs-artifact-provenance
plan: 22
subsystem: jobs
tags: [cleanup, legacy-removal, render, scene-clips]
requires: [04-16, 04-17, 04-18, 04-19]
provides: [render and clip engines reachable only through job handlers]
key-files:
  modified: [server/headlessRenderer.ts, server/sceneClips.ts, server/jobs/handlers/render.ts, src/utils/apiClient.ts, server/adminProviders.test.ts, server/headlessRenderer.test.ts, server/headlessRenderer.integration.ts]
requirements-completed: [JOB-01, JOB-04]
completed: 2026-12-18
---

# Phase 4 Plan 22: Legacy render/clip removal Summary

The pre-job in-process render and clip paths are deleted. `renderHeadlessMaster` now only runs from the render job handler, and it uses only the voiceover file it is given.

## Commits
- refactor(04-22): remove legacy in-process render and clip entry points
- test(04-22): run rapid-sample render integration through the job service

## Deleted symbols
- `server/headlessRenderer.ts`: `renderWorkspaceMaster`, `activeRenders`, option `skipActiveGuard`, option `useSavedVoiceover`, the implicit `VID_<code>_voiceover.wav` lookup. `voiceoverPath: string | null` is now required. Unused imports were pruned. `renderHeadlessMaster`, `validateStoryboard`, `RENDER_INPUT_FIELDS` and `RUN_CHANGED_MESSAGE` stay.
- `server/sceneClips.ts`: `startSceneClip`, `getSceneClip`, the `locks` set and `publicClip`. `runwayHeaders`, `downloadClipOutput`, `readClipMetadata`, `writeClipMetadata`, `RUNWAY_API` and `StoredClip` stay.
- `server/jobs/handlers/render.ts`: the `skipActiveGuard: true` argument.
- `src/utils/apiClient.ts`: client wrappers `renderHeadlessMaster` and `generateStage4Voiceover`. They had no imports left. The server routes remain.
- `defaultPipelineProviders` and `pipelineRoutes.test.ts` had no legacy entries left, because 04-16 had already removed them.

## Test changes
- `headlessRenderer.integration.ts`: the rapid-sample assertion now submits `{kind: 'render', topicId: 13}` through `createJobService` with a running runtime. It asserts duration 30, hard checks passed, narration `local-synthesis` and a `_master_v1.mp4` filename. The `renderWorkspaceMaster` stale-run test is removed, with a comment pointing to `server/jobs/handlers/render.integration.ts`, which covers RUN_CHANGED.
- `adminProviders.test.ts` called `startSceneClip` and `getSceneClip`. That clip section now checks Runway credential routing (`runwayHeaders`) and `downloadClipOutput`. Submit and poll behaviour is covered by `sceneClipHandler.test.ts`.
- `headlessRenderer.test.ts` passes `voiceoverPath: null`, because the field is now required.

## Decision: topic-less synchronous TTS fallback
`/api/pipeline/tts` still runs synchronously when `topicCode` matches no live topic (decided in 04-16). I kept it. The plan's sweep targets render and clip entry points and lists `runStage4TtsSynthesis` nowhere. The fallback has no topic, so it has no serial key, artifact version or run to attach to. It is still subject to the route's paid-route idempotency and rate limits. It does not count as a topic voiceover bypass. API behaviour is unchanged from the plan.

## Verification
- `npm run lint`: clean.
- `npm test`: 806/806.
- `npm run build`: ok.
- `npm run test:render`: 14/14. This is 15 minus the removed stale-run test.
- `npm run test:e2e`: the first full run had 1 failure (`failure.spec.ts` "an unset YouTube unlisted check blocks publishing"), with 1 test not run and 26 passed. The spec passed alone (3/3), and a full rerun gave 28/28. I believe it was a timing flake: the spec renders a real master (about 32 s). I did not diagnose it further.
- The grep acceptance checks return 0 for `renderWorkspaceMaster`, `activeRenders`, `skipActiveGuard`, `startSceneClip`, `getSceneClip` and `_voiceover.wav` in `headlessRenderer.ts`.

## Deviations from Plan
- [Rule 3] I also edited `adminProviders.test.ts` and `headlessRenderer.test.ts`, which the plan did not list, because they referenced the deleted symbols or the now-required option.
- `DEVELOPMENT_CHECKLIST.md` line 237 still describes the in-memory locks as a problem. I left it alone because it is a doc item, and the orchestrator can tick it.

## Known Stubs
None.

## Self-Check: PASSED
