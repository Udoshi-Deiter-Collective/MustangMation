---
phase: 02-transactional-storage
plan: 10
subsystem: api
tags: [idempotency, receipts, artifacts, tts, express]
requires: [02-03, 02-04, 02-09, 02-11]
provides: [server/routeRecording.ts, idempotent paid/record routes in server.ts]
key-files:
  created: [server/routeRecording.ts, server/routeRecording.test.ts]
  modified: [server.ts, server/mediaUpload.ts]
requirements-completed: [DATA-01, DATA-04]
completed: 2026-12-16
---
# Phase 2 Plan 10: Idempotent routes, receipts, artifacts Summary

All 12 pipeline/media/publish POST routes honor Idempotency-Key; TTS replays reference the saved WAV; publish receipts are recorded with 3 attempts (200 + `receiptsRecorded:false` on failure); render artifacts recorded for transcode, headless render and external upload; render-headless with topicId reads topic and run from PostgreSQL.

## Commits
- 1810a60 routeRecording helpers + 4 real-PG tests
- 5e0ab75 server.ts / mediaUpload.ts wiring

## Gates
- npm run lint (tsc --noEmit): 0 errors
- npx vite build: built in 309ms
- npm test (real PG): tests 323, pass 323, fail 0
- npm run test:render: tests 5, pass 5, fail 0
- `grep -n loadWorkspaceFromDisk server.ts`: empty
- No `mustangmation_%` databases remain on host PG (queried by name pattern)

## Deviations / notes
- Worktree base was a3310b7; reset --hard to fc2e2b2 as instructed.
- render-headless with topicId does not call recordArtifactOrFail: `renderWorkspaceMaster` (02-11) already records the artifact. Route-level recordArtifactOrFail calls: transcode and topicId-less render-headless (2 in server.ts) plus mediaUpload.
- Transcode result has no `narration`; the recorded artifact value gets one derived from whether audio was supplied (response unchanged).
- Publish: `topicId` is stripped before calling the publishers; for `/publish/all` receipts are recorded only when at least one platform succeeded. Missing/undefined topicId skips recording and omits `receiptsRecorded`.
- server/idempotency.ts not in files_modified; left as is (its own error bodies keep the formatApiError shape).
- No route-level HTTP test for replay-once (routes call real providers); idempotency replay is covered by 02-04's suite and TTS compact/expand by the new tests. No paid provider was called.

## Known Stubs
None.

## Self-Check: PASSED
