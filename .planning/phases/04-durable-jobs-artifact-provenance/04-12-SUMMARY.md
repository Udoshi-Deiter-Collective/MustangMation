---
phase: 04-durable-jobs-artifact-provenance
plan: 12
subsystem: jobs
tags: [tts, voiceover, artifact-versions, handler]
requires: [04-03, 04-05, 04-08, 04-09]
provides:
  - server/jobs/handlers/tts.ts createTtsHandler, wavDurationSec
  - runStage4TtsSynthesis signal and purpose ('request' | 'job') options
  - Stage4 ttsFilename, ttsVersionId, ttsFingerprint (type, zod schema, field labels)
affects: [04-15, 04-16]
key-files:
  created: [server/jobs/handlers/tts.ts, server/jobs/ttsHandler.test.ts]
  modified: [server/pipelineService.ts, src/types/pipeline.ts, src/utils/workspaceSchema.ts, src/utils/itemFields.ts]
decisions:
  - "Handler takes an optional settings seam (defaults to currentVoiceoverSettings) so tests can pick a paid provider without admin settings"
  - "Version is reserved after synthesis, so a cancel during the paid call leaves no version row; later failures cancel (aborted) or fail the version and remove the WAV"
  - "Run write-back uses per-field stage4.tts* changes with bounded re-read retry; masterRender is never touched"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 12: Voiceover job handler Summary

Voiceover synthesis now runs as a job (synthesizing, fitting, saving) that writes a new numbered WAV, stamps the version with the per-scene narration baseline and voiceover fingerprint, marks paid calls spent as soon as they return, and records the version on the run without touching an existing master.

## Commits
- 987f2c3: job-mode synthesis (signal, no SDK retries) and Stage 4 voiceover fields
- HEAD: tts handler and tests

## Verification
- ttsHandler.test.ts 8/8 on real PostgreSQL with a counting fake synthesizer (no network).
- `npm run lint` clean; `npm test` 753 pass / 0 fail; `npm run build` ok. `test:render` not run (plan does not require it).

## Deviations from Plan
- **[Rule 3]** `JobErrorCode` has no not-found code, so missing run/topic uses status 404 with code `VALIDATION`.
- Provider audio that is not RIFF (e.g. raw Gemini PCM) is saved as-is with durationSec null and a warning, as specified; wrapping it is left for a later plan.

## Known Stubs
None. The handler is registered in 04-15; the legacy `/api/pipeline/tts` route is unchanged until 04-16.

## Self-Check: PASSED
