---
phase: 05-editorial-integrity-measured-file-qa
plan: 11
subsystem: render-pipeline
tags: [captions, flite, alignment, provenance, provider-cost]
requires: [05-01, 05-04, 05-07]
provides:
  - server/captionTimings.ts (captionBasis, computeCaptionBaseline, effectiveCaptionWords, renderCaptionBasis, providerBaselineReusable)
  - AudioPlacement from renderMasterAudio (per-scene / saved)
  - captionRevision(scenes, edited?) folding editor timings only when present
affects: [05-13, 05-17]
key-files:
  created: [server/captionTimings.ts, server/captionTimings.test.ts, server/captionAlign.integration.ts]
  modified: [server/provenance/revisions.ts, server/provenance/revisions.test.ts, server/headlessAudio.ts, server/headlessRenderer.ts, server/jobs/handlers/render.ts, src/utils/itemFields.ts, package.json]
decisions:
  - Only provider baselines are persisted; flite and estimated timings are recomputed for free.
  - A stored provider transcript is reusable only for a saved voiceover take or deterministic local synthesis; a freshly generated paid voiceover is a new take every render.
  - requireCredential is skipped when a current provider baseline is reused.
metrics:
  tasks: 3
  completed: 2026-12-18
---

# Phase 5 Plan 11: Caption alignment, editor timings and provider reuse Summary

Burned-in captions now take word times from flite alignment (or a proportional estimate, or a stored paid-provider transcript) placed on the same timeline the audio mix uses; editor edits are drawn when current and stale the master through the caption revision.

## Tasks

1. **Caption revision** (commit 1): `captionRevision(scenes, edited?)` adds `timings` only when edits exist (key absent otherwise). Golden hash `8ab7eea2...b227` recorded from HEAD before the change; baseline-only timings and by/at changes leave the hash alone.
2. **Basis, baseline, effective words**: `headlessAudio` exports `sceneSpeed`, `fitSpeed`, `measureLeadTrim`, `fitVoiceover`, `measureSavedPlacement`, and `renderMasterAudio` now returns `placement` (per-scene speech/speed, or saved lead-trim/speed/voiced span measured from the mixed narration). `captionTimings.ts` decides flite vs estimated vs provider, with `provider_pending` when a provider route has no stored baseline.
3. **Render integration**: renderer builds the baseline, reuses a current provider baseline without a paid call or credential, otherwise transcribes as before; returns `captionTimings` and `captionWordsUsed` (stripped by the handler). Handler stores `stage4.captionTimings` for provider baselines (keeping existing edits), `prepare` marks captions unpaid when a current baseline exists, and `stage4.captionTimings` joins `RENDER_INPUT_FIELDS`.

## Deviations from Plan

- [Rule 3] Added the `stage4.captionTimings` label to `src/utils/itemFields.ts` field labels so the new tracked field has a display name.
- Provider-reuse test relies on the absence of a Deepgram credential (any transcription attempt would throw) rather than a spy, since `transcribeCaptions` is a direct import.
- flite CLI is not installed on this host: the flite-dependent integration test is skipped and the render test asserts the `estimated` fallback; the 0.10 s onset bound runs only where flite exists (CI).

## Verification

- `npm run lint`, `npm run build`, `npm test`: pass.
- `npm run test:render`: 30 pass, 1 skipped (flite CLI absent), 0 fail.

## Self-Check: PASSED
