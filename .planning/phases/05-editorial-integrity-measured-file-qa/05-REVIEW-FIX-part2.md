---
phase: 05-editorial-integrity-measured-file-qa
part: 2 of 3
fixed_at: 2026-12-19T01:00:00Z
review_path: .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW-part2.md
iteration: 1
findings_in_scope: 9
fixed: 9
skipped: 0
extra_fixes: 1
status: all_fixed
---

# Phase 5: Code Review Fix Report (Part 2 of 3)

**Fixed at:** 2026-12-19T01:00:00Z
**Source review:** .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW-part2.md
**Iteration:** 1
**Base:** a9a8759

**Summary:**
- Findings in scope (Critical + Warning): 9 (CR-01, CR-02, WR-01..WR-07)
- Fixed: 9
- Skipped: 0
- Extra fix requested by the coordinator: 1 (P1 follow-up, `sourceOf`)
- Info findings (IN-01..IN-06): out of scope (`critical_warning`), not attempted

| Finding | Outcome | Commit(s) |
|---------|---------|-----------|
| CR-01 | fixed: requires human verification (detector thresholds) | 99c87e1, f3dfdb9 |
| CR-02 | fixed | c0f90d5 |
| WR-01 | fixed (with CR-01) | 99c87e1 |
| WR-02 | fixed | 17da3a0 |
| WR-03 | fixed | 761342f |
| WR-04 | fixed | 712e7f5 |
| WR-05 | fixed: requires human verification (new 409 on PUT) | 233e05a |
| WR-06 | fixed | 3876ab2 |
| WR-07 | fixed | c168e5e |
| P1 follow-up | fixed | fa1c824 |

## Fixed Issues

### CR-01: The speech-onset gate always passes on studio renders, because the music bed reads as speech at t = 0

**Files modified:** `server/fileQa.ts`, `server/fileQa.test.ts`, `server/fileQa.integration.ts`, `server/captionAlign.integration.ts`, `APPLICATION_ARCHITECTURE.md`
**Commits:** 99c87e1, f3dfdb9
**Applied fix:** `silencedetect` is gone. `measureSpeechOnset` now decodes the 3–6 kHz band of the master to 16 kHz PCM and computes 10 ms RMS windows (`speechBandLevelsDb`). `speechOnsetFromLevels` works as follows:
- A window is voiced when it is within 12 dB of the file's 95th-percentile window level.
- The onset is the first voiced window that starts a run of at least 5 voiced windows out of 8.
- A run is rejected if its peak decays like a struck note: steady decay of 0.7–2.5 dB per window over 120 ms, or too close to the end of the file to tell.
- The onset is walked back over the rising edge by at most 20 ms.
- No audio, digital silence, a bed-only file or a non-finite level returns `null`, which shows as Not measured. It never returns a passing 0.

The 1.2 kHz band from the reviewer's suggestion was tried first (99c87e1). Plucks sit within about 7 dB of narration in that band, so short first words before a pause ("If ...") were missed. On the 65 s fixture, "If" at 0.20 s measured 0.38 s and failed. Above 3 kHz the triangle-wave harmonics sit 15–20 dB under flite speech (f3dfdb9).

**Tests (TDD, real inputs):** The integration tests use the real studio bed: `renderMasterAudio`, with narration from ffmpeg's built-in flite filter, two-pass loudnorm, then AAC in an MP4.
- Narration scene at 1.5 s: about 1.72 s, FAIL.
- Narration from t = 0: about 0.22 s, PASS.
- Short first word "If ...": about 0.20 s, PASS.
- Bed only: `null`, Not measured.
- Before the fix the 1.5 s case measured 0 (PASS) and bed-only measured 0.

The unit tests cover pluck shapes, a short first word, silence, too little data and NaN.

**Calibration:** 35 real studio masters (8 texts × start times 0/0.1/0.3/1.5 s, plus 30 s and 65 s fixtures). The measured onset was within −0.04 to +0.02 s of the dry-narration onset in every case except one. In that case a soft "Oh" coincides with a pluck and the onset reads 0.10 s early.

**Needs human verification:**
- The thresholds were calibrated on flite narration only. Confirm them on a real paid-voice master (ElevenLabs) before the phase gate.
- The reviewer's suggested cross-check against render-time `placement.voicedStartSec` was not added.

### CR-02: The proof-figure gate passes on decorative digit text ("SCENE 01", captions, default labels)

**Files modified:** `src/utils/canvasRenderer.ts`, `server/frameLayout.ts`, `server/fileQa.ts`, `server/fileQa.test.ts`, `server/fileQa.integration.ts`, `server/headlessRenderer.integration.ts`, `APPLICATION_ARCHITECTURE.md`
**Commit:** c0f90d5
**Applied fix:** The renderer tags each text draw with a semantic role through a `TEXT_ROLE` symbol (`withTextRole` / `fillProof`):
- `proof`: the figure-template values `value`, `compareValue`, `unit`, the stacked-comparison annotations, the calendar highlight and the replay-loop label.
- `caption`: burned captions.
- `label`: everything else, including `SCENE 0n`, headlines, footers and the kicker.

The layout recorder records the role and the draw-time `globalAlpha`. The role is held on the proxy, so the real context is never touched. `findFirstProof` only counts `role === 'proof'` boxes with alpha ≥ 0.5 that contain a digit. The decoded-frame luma verification is unchanged.

**Tests:**
- A metric-callout storyboard with no stat returns `null` from `findFirstProof`, even though `SCENE 01` and the digit captions "2024"/"3" are drawn. This goes through the real renderer and recorder.
- The same storyboard through a full headless render gives `bin-proof` = fail, "None found", and the master is kept as `_failed`.
- A reveal-card scene 1 with value `9% MORE` is found at 0 s with role `proof`.
- The existing "all eleven checks pass" render still passes.

### WR-01: A missing `silence_end` or exponent-formatted timestamp yields a passing onset of 0

**Files modified:** `server/fileQa.ts`, `server/fileQa.test.ts`
**Commit:** 99c87e1 (with CR-01, as instructed)
**Applied fix:** The regex `silencedetect` parser was removed. The onset now comes from decoded PCM levels, and every path that cannot be measured returns `null` (Not measured). The unit test that pinned "no silence → 0" was replaced with fail-closed cases.

### WR-02: Cancelling a render during `qa_checks` is recorded as a QA-failed master, not a cancellation

**Files modified:** `server/fileQa.ts`, `server/mediaEngine.ts`, `server/headlessRenderer.ts`, `server/fileQa.integration.ts`
**Commit:** 17da3a0
**Applied fix:**
- `attempt()` rethrows as an `AbortError` once the signal has fired.
- `measureMaster` checks the signal at entry and again before returning.
- `finalizeMasterArtifact` throws before renaming when the measurement was aborted. The temp file is left for the work-dir cleanup.
- `renderHeadlessMaster` removes a master that was just renamed into place and throws `AbortError` if the signal fired during finalize, so the handler runs `cancelVersion`.

**Tests:** With an aborted signal, `measureMaster` rejects with `AbortError`, and `finalizeMasterArtifact` rejects and leaves no `.mp4` in the topic directory.

### WR-03: Re-run QA reports the server's current font registration, not the fonts the master was rendered with

**Files modified:** `server/headlessRenderer.ts`, `server/jobs/handlers/render.ts`, `server/mediaQaRoutes.ts`, `server/mediaQaRoutes.test.ts`
**Commit:** 761342f
**Applied fix:** The render returns `fontStatus`, and the handler stores it as `details.fontStatus` on the master version. Re-run QA uses `recordedFontStatus()`, which takes the first of:
1. The version's `fontStatus`.
2. The stored `bin-fonts` check for the same file in the run's report.
3. `'not_recorded'`.

A derived status is persisted on re-run. `registerBrandFonts()` is still called for the redraw metrics, but it no longer decides the verdict.

**Tests:**
- Two consecutive re-runs of a legacy master both get `'not_recorded'`.
- A master recorded with a missing face keeps that status.
- Unit tests cover the fallback paths and malformed details.

### WR-04: Re-run QA redraws captions from a different baseline than the render used

**Files modified:** `server/captionTimings.ts`, `server/mediaQaRoutes.ts`, `server/mediaQaRoutes.test.ts`, `server/jobs/handlers/render.ts`
**Commit:** 712e7f5
**Applied fix:**
- The handler stores the render's `captionWordsUsed` on the version. It stores `null` when no timed words were drawn and omits the field above `MAX_STORED_CAPTION_WORDS` = 2000.
- `redrawLayout` uses the stored words exactly as recorded. It falls back to the baseline only for masters rendered before this change.
- `computeCaptionBaseline` sets `alignFailed` when a flite run returned `null`. The timing API does not cache such an estimate while flite is installed.
- The remaining GET approximation (per-scene speech length taken from flite word ends) is documented on `timingsFor`; Re-run QA no longer depends on it. This is the reviewer's "or document" option, chosen to avoid adding subprocess work to GET.

**Tests:**
- Requalify draws the recorded words and runs no alignment.
- An estimate left by a failed flite run is not cached, and the next GET re-aligns.

### WR-05: Editor timing edits and the cached provider baseline carry over to a new paid voiceover take

**Files modified:** `server/captionTimings.ts`, `server/captionTimings.test.ts`, `server/headlessRenderer.ts`, `server/jobs/handlers/render.ts`, `server/mediaQaRoutes.ts`
**Commit:** 233e05a
**Applied fix:**
- `takeReproducible()` is true for a saved voiceover or the free studio voice.
- Edits are applied (`effectiveCaptionWords(..., { reproducible })`) and carried forward (`carriedCaptionTimings`) only for a reproducible take. `providerBaselineReusable` uses the same rule.
- The GET cache key includes a digest of the stored transcript (`baselineCacheKey`), so a re-render's new provider words are served immediately.
- PUT caption-timings refuses edits for a take that cannot be reproduced, with 409 `TIMINGS_NOT_REPRODUCIBLE` ("Save a voiceover first..."). Reset is still allowed. Without this, saved edits would be silently dropped on the next render.

**Needs human verification:** The 409 is a new user-facing refusal. The client shows it through the generic error toast; please confirm that is the UX you want. The reviewer's alternative, hashing the generated WAV into the basis, was not used.

**Tests:** Unit tests for `takeReproducible`, `effectiveCaptionWords` with a non-reproducible take, `carriedCaptionTimings` and `baselineCacheKey`.

### WR-06: The forced-alignment DP has no size bound

**Files modified:** `server/captionAlign.ts`, `server/captionAlign.test.ts`
**Commit:** 3876ab2
**Applied fix:**
- `alignWithPhones` estimates over the voiced span (`costRatio: null`) when either side exceeds `MAX_ALIGN_PHONES` = 3000. A 68 s narration is about 700 phones.
- `alignWithFlite` skips the per-token flite runs above `MAX_ALIGN_TOKENS` = 750 words.
- The DP rows are `Int32Array`.

**Tests:**
- An oversized alignment is estimated quickly, with no quadratic table.
- An oversized narration makes exactly one flite call.

### WR-07: GET caption-timings runs uncached FFmpeg and flite work with no dedup, cap or abort

**Files modified:** `server/mediaQaRoutes.ts`, `server/mediaQaRoutes.test.ts`
**Commit:** c168e5e
**Applied fix:**
- Concurrent callers for the same cache key share one in-flight computation.
- A shared semaphore (`MAX_CONCURRENT_BASELINES` = 2) covers GET and the Re-run QA redraw, and hands each released slot directly to the next waiter.
- The computation gets an `AbortSignal`. GET passes a client-gone signal (`res` `close` before finish). The work is aborted only when every waiter has gone, and a cancelled entry is dropped so later requests start afresh.

**Tests:**
- Three concurrent GETs align once and every computation receives a signal.
- An abandoned GET aborts its alignment signal, and a later GET still succeeds.

### P1 follow-up (coordinator): Re-run QA `sourceOf` trusted the client-writable run

**Files modified:** `server/mediaQaRoutes.ts`, `server/mediaQaRoutes.test.ts`
**Commit:** fa1c824
**Applied fix:** `sourceOf(version)` reads only the server-written version row (`details.source`, else `provider`). Only `external-upload` and `browser-transcode` are treated as uploads. A missing or unknown value is `studio-render`, so the layout checks apply and, with no layout, come out Not measured, which counts as a fail. `run.origin` and the run's `masterRender.source` are no longer read.

**Tests:**
- A provider-less studio master on a run flipped to `origin: 'external'` is measured as `studio-render`.
- A recorded upload stays `external-upload`.

`server/provenance/adoption.ts` still derives a legacy master's provider from the run's `masterRender.source`, which is the one-time upgrade adoption. It was left alone as instructed.

## Verification

Run on the final HEAD (c168e5e) in this worktree:
- `npm run lint` (tsc --noEmit): pass
- `npm run build`: pass
- `npm test`: 1097/1098 pass. The 1 failure is `server/auth/audit.test.ts` "listAudit paginates, filters and validates". It is pre-existing: it also fails on base a9a8759 in a clean worktree. It is a UTC/local date-boundary problem: the test runs at 19:47 EST, when the UTC date is already Dec 19. It is unrelated to these fixes.
- `npm run test:render`: 35 pass, 0 fail, 1 skipped. The skipped test is `alignWithFlite times a synthesized narration monotonically and ends at its duration`, which needs the flite CLI (not installed on this host). The JOB-03 restart test passed in the full run and did not need re-running.

The flite CLI is not installed on this host, so the flite-gated `captionAlign.integration` assertions run on their `estimated` path. Synthesis uses ffmpeg's built-in flite filter, which is present. No paid provider calls were made. Only scratch databases (`mustangmation_test_*` via claude_dev) were used.

---

_Fixed: 2026-12-19T01:00:00Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
