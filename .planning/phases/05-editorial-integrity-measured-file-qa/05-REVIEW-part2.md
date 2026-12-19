---
phase: 05-editorial-integrity-measured-file-qa
part: 2 of 3 (measured file QA, layout recorder, flite alignment, caption timings, loudnorm, headless render, media QA routes, fonts, Docker/CI)
reviewed: 2026-12-19T00:12:25Z
depth: standard
diff_base: a682f7bd31b2f7d39dacfd189299db9dae358e5d
files_reviewed: 24
files_reviewed_list:
  - .env.example
  - .github/workflows/ci.yml
  - Dockerfile
  - server/brandFonts.test.ts
  - server/brandFonts.ts
  - server/captionAlign.integration.ts
  - server/captionAlign.test.ts
  - server/captionAlign.ts
  - server/captionTimings.test.ts
  - server/captionTimings.ts
  - server/fileQa.integration.ts
  - server/fileQa.test.ts
  - server/fileQa.ts
  - server/frameLayout.test.ts
  - server/frameLayout.ts
  - server/headlessAudio.integration.ts
  - server/headlessAudio.ts
  - server/headlessRenderer.integration.ts
  - server/headlessRenderer.ts
  - server/jobs/handlers/render.ts
  - server/mediaEngine.test.ts
  - server/mediaEngine.ts
  - server/mediaQaRoutes.test.ts
  - server/mediaQaRoutes.ts
findings:
  critical: 2
  warning: 7
  info: 6
  total: 15
status: issues_found
---

# Phase 5: Code Review Report (Part 2 of 3)

**Reviewed:** 2026-12-19T00:12:25Z
**Depth:** standard
**Files Reviewed:** 24
**Status:** issues_found

## Summary

Scope: the measured file QA engine (`fileQa.ts`), the render-time layout recorder, flite forced alignment, caption baselines and the editor timing API, two-pass loudnorm, the headless renderer and render job handler, the Re-run QA and caption-timings routes, brand-font registration, and the Docker/CI changes.

**What holds up:**
- **Process execution is safe.** Every FFmpeg, ffprobe and flite call uses `execFile`/`spawn` with argument arrays and no shell. Filter strings contain only rounded integers and constants built in code. Narration text reaches flite through a file in a private `mkdtemp` directory, never through argv or a filter string.
- **File access is confined.** Artifact files go through `resolveArtifactFilePath`, which applies `assertSafeTopicCode`, `assertSafeFilename` and `resolveConfinedPath`.
- **Parsers fail closed for loudness and layout.** `parseEbur128Summary` returns `null` on `-inf`/NaN, and `parseLoudnormJson` requires every field to be finite. Region and caption measurement errors produce a `not_measured` result, which `combineReport` treats as a fail.
- **The threshold constants are correct:** −14 ±1 LU, ≤0.33 s, <5.0 s, x 90–990 / y 270–1250, caption band 950–1250, ≤2 lines, ≤7 words.
- **Existing caption revision hashes are unchanged.** `captionRevision` adds the `timings` key only when edits exist.
- **Re-run QA is bounded:** one run per topic and at most 2 per process.

**Key concern:** two of the four new measured gates cannot fail on ordinary studio renders, and D-13 says these gates have no override. Both were reproduced against the real code paths (scratch scripts outside the repo).

1. **First spoken word (CR-01).** The studio music bed has triangle-wave pluck harmonics that sit above −45 dB inside the 1.2–4.5 kHz speech band from t = 0. `parseSpeechOnsetSec` turns this into an onset of `0` and a pass. A mix whose narration starts at **1.5 s** measured **0.00 s → PASS**.
2. **First proof figure (CR-02).** The proof detector accepts any text box that contains a digit. The default `metric-callout` template draws a decorative `SCENE 01` label at t = 0. A storyboard with no numbers anywhere measured **"SCENE 01" at 0.0 s → PASS**.

The integration fixtures missed CR-01 because they use a pure 300 Hz sine as the "music" bed, which has no energy in the speech band.

## Critical Issues

### CR-01: The speech-onset gate always passes on studio renders, because the music bed reads as speech at t = 0

**File:** `server/fileQa.ts:29`, `server/fileQa.ts:57-62` (bed generated in `server/headlessAudio.ts:219-235`)

**Issue:**
- **How the parser behaves.** `parseSpeechOnsetSec` only reports an onset when the first `silence_start` is within 1 ms of zero. In every other case it returns `0`, which is a pass.
- **Why studio renders always hit that case.** `renderMasterAudio` starts the pluck bed at sample 0 and only ducks it once speech arrives. A triangle wave's odd harmonics (for example 3 × 392 Hz) fall inside the `highpass=1200,lowpass=4500` band at about −27 dBFS peak, well above the `-45dB` floor. So silencedetect reports sound from 0 to about 0.10 s, the first `silence_start` is about 0.10, and the parser returns `0`.
- **Reproduction.** Scene 1 was given no narration (0–1.5 s) and scene 2 starts narrating at 1.5 s. `renderMasterAudio` followed by `measureSpeechOnset` returned `0`. The silencedetect output was `silence_start: 0.101562`, `silence_end: 0.271208`, then repeating pluck gaps.
- **Impact.** The D-10 / QA-02 hard gate cannot detect a late first word on any studio master. The integration test (`fileQa.integration.ts:52-57`) uses `sine=f=300` as the bed, which has no harmonics, so it never exercises this case.

**Fix:**
- Treat onset as the start of the first sustained voiced run, not "end of a silence that starts at 0". Plucks are about 0.1 s bursts every 0.268 s; speech syllables are longer.
- Never default to `0`.
- For studio renders, also cross-check against the render-time `placement.voicedStartSec` and fail when the two disagree by more than 0.1 s.
- Add a regression fixture that uses the real `renderMasterAudio` bed with an empty first scene.

```ts
const NUM = String.raw`(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)`;
export const MIN_VOICED_RUN_SEC = 0.2;

/** First voiced run lasting >= MIN_VOICED_RUN_SEC; null when the output cannot be interpreted. */
export function parseSpeechOnsetSec(stderr: string, durationSec: number): number | null {
  const starts = [...stderr.matchAll(new RegExp(`silence_start:\\s*${NUM}`, 'gi'))].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(new RegExp(`silence_end:\\s*${NUM}`, 'gi'))].map((m) => Number(m[1]));
  if (![...starts, ...ends].every(Number.isFinite) || !Number.isFinite(durationSec)) return null;
  // Voiced intervals are the gaps between silences.
  const voiced: Array<[number, number]> = [];
  let cursor = 0;
  for (let i = 0; i < starts.length; i++) {
    const s = Math.max(0, starts[i]);
    if (s > cursor) voiced.push([cursor, s]);
    if (ends[i] === undefined) return voiced.length ? firstSustained(voiced) : null; // silent to EOF
    cursor = ends[i];
  }
  if (durationSec > cursor) voiced.push([cursor, durationSec]);
  return firstSustained(voiced);
}
const firstSustained = (runs: Array<[number, number]>) =>
  runs.find(([a, b]) => b - a >= MIN_VOICED_RUN_SEC)?.[0] ?? null;
```

### CR-02: The proof-figure gate passes on decorative digit text ("SCENE 01", captions, default labels)

**File:** `server/fileQa.ts:101-111` (text drawn in `src/utils/canvasRenderer.ts:492-494`, `:474`, `:588`)

**Issue:**
- **What counts as proof.** `findFirstProof` accepts the first recorded box that contains any digit, is at least 28 px, and has its centre within y 270–1250.
- **What else matches.** The default `metric-callout` template always draws `SCENE ${sceneNumber}` at 32 px in bright green (luma about 155, which clears `PROOF_MIN_LUMA`). Other matches include caption words such as "2024" or "3" (48 px `CAPTION_FONT`), and the `split-comparison` fallback label `'02 · HIDDEN COST'`.
- **Reproduction.** A single `metric-callout` scene with no numbers in its narration, kinetic text or labels, run through `recordTextBoxes` and `findFirstProof`, returned `{"timeSec":0,"text":"SCENE 01","px":32}`. Frame verification then passes because the label really is drawn.
- **Impact.** D-11 / QA-02 ("first proof figure <5.0 s") is satisfied by a scene counter on most storyboards. A master with no stat before 5 s passes the no-override gate.

**Fix:** Identify proof elements by what the renderer draws them as, not by a digit regex. Two steps:
- Have the renderer mark the figure-value draws, the calls that fill `labels.value` and the other stat values.
- Have the recorder store that role, and make `findFirstProof` consider only role-tagged boxes.

```ts
// frameLayout.ts: let the renderer tag the next fillText
export interface TextBox { /* ... */ role?: 'proof' | 'caption' | 'decor' }
// in recordTextBoxes: read (target as any).__mmRole at draw time and push it into the box, then clear it.

// canvasRenderer.ts (figure templates only)
(ctx as unknown as { __mmRole?: string }).__mmRole = 'proof';
fillFitted(ctx, labels.value ?? '', 540, 480, 640);

// fileQa.ts
if (box.role === 'proof' && box.px >= PROOF_MIN_PX && centre >= SAFE_ZONE.y0 && centre <= SAFE_ZONE.y1) { ... }
```

As a stopgap, at least skip `font === CAPTION_FONT`, `/^SCENE \d+$/`, and boxes under 40 px. Add a unit test showing that a `metric-callout` scene without a stat returns `'none'`.

## Warnings

### WR-01: A missing `silence_end` or exponent-formatted timestamp yields a passing onset of 0

**File:** `server/fileQa.ts:58-61`

**Issue:** This is separate from the music-bed problem in CR-01. The parser fails open in three cases:
- **Silent to the end.** `silence_start: 0` followed by no `silence_end`, which happens when the speech band is silent to EOF on FFmpeg builds that do not flush at EOF, returns `0` (pass) instead of "not measured".
- **Exponent-formatted timestamps.** The `-?\d+(?:\.\d+)?` regex reads an e-notation value such as `-2.08333e-05` (possible with `%.6g` timestamp formatting on older FFmpeg) as `-2.08333`. That fails the `< 0.001` test, and the function returns `0`.
- **The test pins the wrong behaviour.** The unit test asserts `'no silence at all' → 0`. That is the correct answer only when silencedetect actually ran.

**Fix:** Return `number | null`, accept exponents, and return `null` for a leading silence that never ends (see the CR-01 snippet). `speechOnsetCheck` already maps `null` to `not_measured`.

### WR-02: Cancelling a render during `qa_checks` is recorded as a QA-failed master, not a cancellation

**File:** `server/fileQa.ts:460-468`, `server/headlessRenderer.ts:307-312`, `server/jobs/handlers/render.ts:269-275`

**Issue:**
- **Where the abort is lost.** `attempt()` catches every error, including the `AbortError` raised when `ctx.signal` fires. Each measured check then degrades to `not_measured`.
- **What happens next.** `finalizeMasterArtifact` renames the file to the failed name, and `renderHeadlessMaster` does not check `signal.aborted` after finalizing. It calls `markIdempotencySpent()` and returns normally.
- **Result.** The handler records the master as `qa_failed` and returns a success result. A user cancel produces a kept "failed" artifact version instead of `cancelVersion` and a cancelled job.

**Fix:**
```ts
async function attempt<T>(check: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
  try { return await work(); }
  catch (err) {
    if (signal?.aborted) throw err;          // cancellation is not a measurement failure
    getLogger().warn({ check, reason: err instanceof Error ? err.name : 'unknown' }, 'file QA measurement failed');
    return null;
  }
}
```
Also add `if (signal?.aborted) throw abortError();` right after `finalizeMasterArtifact` in `renderHeadlessMaster`.

### WR-03: Re-run QA reports the server's current font registration, not the fonts the master was rendered with

**File:** `server/mediaQaRoutes.ts:268-275`

**Issue:**
- **How fonts are decided.** `recordedFonts` is derived from `typeof version.details.qaSchema === 'string'`, and the fonts verdict then comes from `registerBrandFonts()` on the current host.
- **Problem with the first re-run.** The first Re-run QA of a pre-Phase-5 master writes `details.qaSchema` (`completeVersion` merges details).
- **Problem with the second re-run.** The next re-run of the same file therefore takes the "recorded" branch and reports "JetBrains Mono, Bricolage Grotesque, DM Sans" as loaded. The file was actually rendered with DejaVu fallback faces.
- **Spurious fails.** The reverse also happens: a Phase-5 master that rendered with all fonts loaded fails on a re-run from a host that is missing a font file.

**Fix:** Persist the render-time font status with the version and reuse it, or carry the stored `bin-fonts` check forward. Never use the live registration result.
```ts
// render.ts completeVersion details
fonts: result.report.qaChecks.find((c) => c.id === 'bin-fonts')?.measured ?? null, fontStatus: fonts /* {loaded,missing} */,
// mediaQaRoutes.ts
const stored = version.details.fontStatus as FontStatus | undefined;
fonts = stored && Array.isArray(stored.loaded) ? stored : 'not_recorded';
```
`registerBrandFonts()` is still needed before `redrawLayout` for metrics, but its result must not become the verdict.

### WR-04: Re-run QA redraws captions from a different baseline than the render used, so its layout is not the master's layout

**File:** `server/mediaQaRoutes.ts:139-160`, `server/mediaQaRoutes.ts:310-342`; `server/jobs/handlers/render.ts:214`; `server/captionTimings.ts:184-203`

**Issue:** The redraw comment says it reproduces the render ("the caption words drawn are the ones it burned in"). It does not, for three reasons:
- **The render's words are discarded.** The handler drops `captionWordsUsed` (`captionWordsUsed: _wordsUsed`), so the words the render actually drew are never persisted.
- **Different timing inputs.** `timingsFor` calls `computeCaptionBaseline` with `placement: null`. For local per-scene synthesis that uses `speechSec = lastEnd` (the last flite word end, which excludes trailing `pau`). The render used the real synthesized PCM length. When a scene overflows its slot, the two `sceneSpeed` values differ, so `placeOnMaster` times diverge.
- **Stale estimates stick.** A transient flite failure or timeout during a GET caches an `estimated` baseline under the same basis, and later redraws keep using it.

**Impact:** The proof time (captions with digits, see CR-02) and the caption chunk shown at each sampled time can differ from the encoded frames. Re-run QA can then pass or fail a master for reasons that do not exist in the file.

**Fix:**
- Store the render's `captionWordsUsed` (≤2000 words) on the master version details, or store a compact layout digest. Have `redrawLayout` use it verbatim.
- Do not cache `estimated` baselines produced by a failed flite run (`alignWithFlite` returned `null`).
- Pass the real per-scene `speechSec` measured by a cheap `synthesizePcm` length probe, or document that GET timings are approximate.

### WR-05: Editor timing edits and the cached provider baseline carry over to a new paid voiceover take

**File:** `server/captionTimings.ts:230-242`, `server/jobs/handlers/render.ts:252-256`, `server/mediaQaRoutes.ts:149-160`

**Issue:**
- **The basis does not change between takes.** With no saved voiceover and a paid voice route, `renderCaptionBasis` hashes `ttsProvider = routing.voiceover`. Every render generates a new paid take but produces the same basis.
- **Edits are copied forward.** The render handler stores the new provider transcript and copies `stage4.captionTimings.edited` forward. Its `basis` still matches, so `effectiveCaptionWords` applies timings the editor made for take N to take N+1 whenever the word count matches.
- **The GET cache is stale too.** The cache is keyed by `ws|topic|basis` and is never invalidated, so after a re-render the GET route keeps serving take N's baseline. The editor then edits against stale words.
- **Nothing flags it.** The caption revision is unchanged, so the master does not show as stale.
- **Conflict with the design.** The module header says a changed take drops edits.

**Fix:** Give generated takes an identity in the basis, or drop edits when the take cannot be reproduced.
```ts
// render.ts, when keeping provider timings
const reproducible = Boolean(voiceover) || routing.voiceover === 'studio';
captionTimings: { ...renderedTimings, ...(reproducible && stage4.captionTimings?.edited ? { edited: stage4.captionTimings.edited } : {}) }
```
Also include a hash of the generated WAV (or the job id) in the basis for generated takes. In the GET cache, either key on `stored.baseline` content as well (for example `sha256Canonical(stored?.baseline ?? null)`), or invalidate on render.

### WR-06: The forced-alignment DP has no size bound, so a long narration can exhaust the heap through GET caption-timings

**File:** `server/captionAlign.ts:49-60`, `server/captionTimings.ts:209-211`, `server/mediaQaRoutes.ts:181-190`

**Issue:**
- **Memory grows with the square of the phone count.** `editAlign` allocates `(n+1) × (m+1)` JS number arrays, where n and m are the phone counts of the tokens and the sentence.
- **The saved-voiceover branch aligns everything at once.** It aligns the whole storyboard narration as one sentence.
- **GET does not validate the storyboard.** The GET route never calls `validateStoryboard`, and the render-time cap (32 × 650 chars) is itself large. About 3,500 words gives roughly 14k phones, about 2×10^8 cells, and about 1.6 GB of `number[]`.
- **Impact.** One editor GET can stall or OOM-crash the whole server process.

**Fix:** Bound the work before allocating, and use typed rows.
```ts
const MAX_ALIGN_PHONES = 3000;
if (flat.length > MAX_ALIGN_PHONES || voiced.length > MAX_ALIGN_PHONES) {
  return { words: estimateWordTimings(tokens, timelineStart, timelineEnd), costRatio: 1 }; // -> 'estimated'
}
const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
```
Alternatively, align per scene in the saved branch too, splitting the flite sentence timeline on the inter-scene `pau`.

### WR-07: GET caption-timings runs uncached FFmpeg and flite work with no in-flight dedup, no concurrency cap and no abort

**File:** `server/mediaQaRoutes.ts:139-162`, `server/mediaQaRoutes.ts:181-190`

**Issue:**
- **The cost of a cache miss.** It runs `measureSavedPlacement`: up to 3 FFmpeg decodes, plus 1 flite run for the sentence and 1 per distinct token (often 100+ processes, 4 at a time).
- **No dedup.** Concurrent GETs for the same topic before the first finishes all recompute, because the cache is filled only after `await`.
- **No cap across topics.** Nothing limits concurrent work across topics, unlike `MAX_CONCURRENT_REQUALIFY`.
- **No abort.** No `AbortSignal` is tied to `req` close, so abandoned requests keep their child processes running until the 15–20 s timeouts.

**Fix:**
```ts
const inflight = new Map<string, Promise<CaptionBaseline>>();
// in timingsFor:
let pending = inflight.get(key);
if (!pending) {
  const ac = new AbortController();
  pending = limiter.run(() => computeCaptionBaseline({ ...args, signal: ac.signal }))
    .finally(() => inflight.delete(key));
  inflight.set(key, pending);
}
baseline = await pending;
```
Use a small semaphore (for example 2) shared with the requalify redraw. Pass the request's abort signal (`req.on('close')`) through when there is a single waiter.

## Info

### IN-01: `registerBrandFonts` re-registers every face on each call while any family is missing

**File:** `server/brandFonts.ts:94-116`

**Issue:** `cached` is set only when nothing is missing. On a host with a broken font file, every render and every Re-run QA calls `GlobalFonts.registerFromPath` again for all 11 files, which accumulates duplicate registrations, and logs an error each time.

**Fix:** Cache the status whatever the outcome, and keep `resetBrandFontsForTest` for tests.

### IN-02: Render versions are not stamped with `source: 'studio-render'`, so `sourceOf` falls back to heuristics

**File:** `server/jobs/handlers/render.ts:233-238`, `server/mediaQaRoutes.ts:117-122`

**Issue:**
- **The gap.** `completeVersion` details for job renders omit `source`, and `version.provider` holds the paid provider name or null.
- **The heuristic.** `sourceOf` therefore uses `run.origin === 'external'` or the run's recorded master source.
- **The risk.** A studio master on an external-origin run would be re-measured as an upload, so its layout checks would be "Not assessed" and pass.

**Fix:** Add `source: 'studio-render'` to the render handler's `completeVersion` details.

### IN-03: The redraw failure log includes the raw error object

**File:** `server/mediaQaRoutes.ts:321`

**Issue:** `getLogger().warn({ err, topicCode }, ...)` can serialize execFile errors, which include the FFmpeg/flite `cmd` (absolute temp and artifact paths) and stderr. That contradicts the fixed-fields rule stated in `fileQa.ts:464`.

**Fix:** Log `{ topicCode, reason: err instanceof Error ? err.name : 'unknown' }` only.

### IN-04: The loudness fallback and linear-mode downgrade fail silently, and the editor guidance does not match the cause

**File:** `server/headlessAudio.ts:256-263`, `server/fileQa.ts:223`

**Issue:**
- **The fallback.** When the first pass cannot be parsed, single-pass dynamic loudnorm is used. It is known to land around −15.8 LUFS, so the master will fail QA.
- **The downgrade.** FFmpeg also switches `linear=true` back to dynamic when the target true peak cannot be held.
- **Misleading advice.** In both cases the editor is told to "adjust the voiceover level", which cannot fix it.

**Fix:**
- When measurement fails, throw a render error rather than produce a master known to fail.
- Or record `normalization: 'single-pass'` in the report and include it in the fail detail.
- Check `normalization_type` in the second pass's JSON output.

### IN-05: The six measurement decodes per master all run in parallel with 60 s timeouts, so under load they fail closed with "Not measured"

**File:** `server/fileQa.ts:335`, `server/fileQa.ts:383-388`, `server/fileQa.ts:487-490`

**Issue:**
- **How many decodes.** `measureMaster` runs four full-resolution decodes for the outside-zone crops and the caption-line decode in parallel, then a sixth seek decode for the proof box.
- **How much contention.** With two concurrent Re-run QAs plus a render, that can mean 10+ simultaneous 1080×1920 decodes.
- **The effect.** A timeout gives "Not measured", a spurious hard fail with no override, and the advice "Render again".

**Fix:** Measure all four regions in one pass with `split=4` and four `crop,signalstats,metadata=print:file=...` branches, or one `signalstats` per crop in a single `-filter_complex`. Consider scaling the timeout with duration.

### IN-06: The loudness pass/fail uses the unrounded value but the display is rounded

**File:** `server/fileQa.ts:219-224`

**Issue:** A measurement of −15.04 LUFS shows as "-15.0 LUFS" and "1.0 LU away" yet fails, while −15.0 passes. Editors cannot tell from the screen why it failed.

**Fix:** Compare on the displayed precision (`Math.round(lufs * 10) / 10`), or show two decimals when the value is within 0.05 of a boundary.

---

_Reviewed: 2026-12-19T00:12:25Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
