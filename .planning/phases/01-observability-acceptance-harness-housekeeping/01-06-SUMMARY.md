---
phase: 01-observability-acceptance-harness-housekeeping
plan: 06
requirements: [OBS-01]
key-files:
  modified: [src/components/AdminPanel.tsx, src/components/AdminCredentialRow.tsx, src/components/VideoCatalogue.tsx, src/components/SceneClipControls.tsx, src/components/StudioLogin.tsx, src/components/UploadVideoModal.tsx]
---
# Phase 1 Plan 06: Error reference on non-pipeline surfaces Summary

Admin, credential rows, Video Catalogue, scene clips, sign-in and upload modal now render `ErrorReference` (via `toErrorNotice` / `pushErrorToast`) for server errors.

## Deviations
- AdminPillarsTopicsPanel.tsx left unchanged: its errors come from client-side taxonomy validation (`result.error`), with no server calls, so no reference applies.
- Per-service connectivity card message in AdminPanel carries only text; the accompanying error toast carries the reference.
- Client-side validation and the "server unavailable" login message stay plain messages.

## Sweep (instanceof Error ? .message) remaining hits
All in files owned by parallel plan 01-05 (out of scope here): App.tsx (workspace load/save, Stage 2/3/Critic/voiceover/package/telemetry, sign-out), Stage4VideoProducer.tsx:405 (export note, browser-side MediaRecorder/canvas), Stage5PublisherMonitor.tsx:138,174. Those need 01-05 to convert; the sign-out/workspace ones may be server errors.

## Gates
- `npm run lint`: tsc --noEmit, 0 errors
- `npx vite build`: built OK
- `npm test`: 90 pass, 0 fail

## Self-Check: PASSED
