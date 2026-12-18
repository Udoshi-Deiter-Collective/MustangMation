# Phase 5: Editorial Integrity & Measured File QA - Research

**Researched:** 2026-12-18
**Domain:** Gemini grounding + claims sign-off on the Phase 4 approval ledger; FFmpeg-measured file QA; flite-based forced alignment; bundled OFL brand fonts
**Confidence:** MEDIUM-HIGH (everything below tagged VERIFIED was run in this worktree; grounding-in-JSON-mode is the one real unknown, see Open Questions)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Citations and sourcing (EDIT-01)**
- **D-01: Sources come from grounded search, and editors can edit them.**
  - Stage 2 research uses Gemini with Google Search grounding, and the returned source URLs are attached to each stat.
  - The editor can add, replace or remove a stat's sources in the UI.
  - Citations must never be invented as free text by the model. A citation is either a grounding result or something an editor entered.
- **D-02: What a valid citation contains:** an http(s) URL; the publisher or page title; a date, either the publication date or the date it was accessed. `ResearchStat` (`src/types/pipeline.ts`, currently `{value, label}`) gains a list of citations. Existing workspaces without citations must still load (the CLAUDE.md compatibility rule). A stat with no citations is simply unsourced.
- **D-03: An unsourced stat warns but does not block sign-off.** The UI marks the stat as unsourced in Stage 2 and in the sign-off view. The sign-off record keeps the list of stats that were unsourced when the editor signed off, so the audit shows exactly what was accepted without a source.
- **D-04: Citation links are checked at sign-off, for information only.** When the sign-off view opens, the server fetches each citation URL. The fetch reuses the existing bounded and allow-listed fetch approach: a timeout, no redirect to private addresses, and SSRF-safe handling as in `server/referenceLinks.ts` and `providerFetch`. Dead links (4xx/5xx, timeout, DNS failure) are shown next to the citation. They never block sign-off. Never fetch from the client, and never fetch internal or private addresses.

**Claims sign-off (EDIT-02, EDIT-03)**
- **D-05: Who may sign off.** Any signed-in editor or admin with a named identity, which is the same rule as the Phase 4 approvals. The shared legacy MCP token cannot sign off. It gets `403 APPROVER_REQUIRED`, as with storyboard approval. The script's author may sign off their own claims; a four-eyes rule is not required.
- **D-06: Sign-off is a new step in the Phase 4 approval chain.** A `claims` stage is added to the append-only `studio.approvals` ledger. It is scoped by workspace, like everything else since the account-workspace merge. It appears in the existing approval-chain UI with the approver's name and time. Publishing requires a current claims approval as well as a current master. Extend the existing publish gate (`assertMasterPublishable` / `masterPublishState`). Do not add a parallel gate. The server enforces this on the publish routes, not only the client.
- **D-07: Edits to claim-bearing text invalidate the sign-off.** A claims approval is tied to a revision hash of all claim-bearing content: research stats and their citations; script and narration text; on-screen graphic labels; the publish caption and description text. Any change to that revision makes the claims approval stale and needs re-sign-off, using the same mechanism Phase 4 uses for "needs re-approval". Visual-only and timing-only edits do not invalidate it.
- **D-08: Critic claim flags must be fixed or acknowledged.** The critic, and the Stage 5 prompt, flag absolute or over-precise claims, for example "exactly" applied to an approximation, or guarantees. Before sign-off, each such flag must be either fixed (the flagged text changed and the flag is resolved) or acknowledged with a short reason from the editor. Acknowledgements and their reasons are stored in the claims approval record. No flag may remain silently open at sign-off.

**Measured file QA (QA-01, QA-02, QA-03). Recommended defaults**
- **D-09: Loudness.** Measure the integrated loudness of the actual master with FFmpeg `ebur128`/`loudnorm` analysis. Pass when it is within -14 LUFS +/-1 LU, and record the measured LUFS and true peak in the report.
- **D-10: First spoken word.** Measure on the master's audio: first speech onset at or before 0.33 s.
- **D-11: First proof figure.** Detect it on the actual file's frames, not on storyboard intent, and confirm it appears before 5.0 s. The planner or researcher picks the detection method. Frame sampling plus the renderer's known proof-element layout is acceptable if it is verified against the encoded frames.
- **D-12: Safe zones.** Measure from the rendered frames: text and key visuals within x 90-990 and y 270-1250; captions within y 950-1250, at most 2 lines.
- **D-13: A failed measured check blocks publishing, with no override.** These checks join the existing hard checks in `mediaEngine.ts`, which make up `passedAllHardChecks`. Each check reports both the measured value and the target, so the editor can see why it failed.

**Word-level captions (QA-04). Recommended defaults**
- **D-14: Word timings come from local forced alignment for the free studio voice, so there is no paid call.** When a paid caption provider (Deepgram or ElevenLabs) is routed, use its word timestamps. Reuse `CaptionWord {text,start,end}` from `src/types/media.ts`.
- **D-15: Editors correct timings in a word list.** Each word has start and end times with small nudge controls, plus a preview of the affected segment. Corrections are saved with the run. They change the caption revision, so the master becomes stale through the existing Phase 4 provenance.

### Claude's Discretion
- **QA-05 fonts.** Bundle the OFL brand fonts (JetBrains Mono, Bricolage Grotesque, DM Sans) in the repo with their licenses. Serve them locally to the browser and drop the Google Fonts CDN link in `index.html`. Inter is used in the UI, so bundle it too or keep it as a UI font; decide which. Register the same files with the headless renderer through `@napi-rs/canvas` `GlobalFonts` so preview and master match. The DejaVu fallback in `src/utils/canvasRenderer.ts` stays only as a last resort. Add a check that fails if a brand font did not load headlessly.
- The exact forced-alignment tool and how proof figures are detected (the researcher evaluates options).
- Sign-off UI layout within the existing approval-chain and Stage 5 surfaces (the UI-SPEC decides).

### Deferred Ideas (OUT OF SCOPE)
- A four-eyes rule, where the claims sign-off must come from someone other than the author. Revisit when the beta team grows (Phase 6).
- Blocking sign-off on dead citation links. Links are informational for now.
- Out of scope for the phase: live-provider episodes and the accessibility pass (Phase 6), live platform publishing and the YouTube claim check (Phase 7), analytics (Phase 8).
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| EDIT-01 | Stage 2 research returns source citations for each stat; editor can view them | Interactions API `tools:[{type:'google_search'}]` + `url_citation` annotations mapped to stats by byte-span overlap; editor-editable `citations[]`; SSRF-safe redirect resolver + link checker (sections "Grounding", "Link checker") |
| EDIT-02 | Stage 5 prompt and critic flag absolute / over-precise claims | New `ClaimFlag` model + deterministic lexical lint as the credential-free floor, model flags layered on top; claim flags kept OUT of the storyboard auto-resolve (Pitfall 3) |
| EDIT-03 | Editor must sign off research and claims before publish is enabled | New `claims` approval stage (migration 0008 widens `approvals_stage_check`), `claimsRevision` hash, publish gate extension that hashes the POSTED package, client `masterPublishState` fail-closed |
| QA-01 | Measure integrated loudness on the actual master, pass/fail vs -14 LUFS | `ebur128=peak=true:framelog=quiet` parse. MEASURED: today's single-pass loudnorm lands at -15.8 LUFS, so the render MUST switch to two-pass linear loudnorm or QA-01 fails every studio render |
| QA-02 | First spoken word <=0.33 s and first proof figure <5.0 s on the actual file | Master-mix onset via 1.2-4.5 kHz bandpass + silencedetect (verified within 3 ms of the dry stem); proof via render-time text-layout recording verified against decoded frame pixels |
| QA-03 | Text and key visuals within safe zones; captions y950-1250 | `signalstats` YMAX on four crop regions outside the safe zone (verified: background YMAX 31-33 vs content 235), caption line count via row projection |
| QA-04 | Word-level caption alignment; editor can correct timings | `flite -psdur` gives exact phoneme timings of bit-identical audio; word mapping + atempo time-fit scaling; persisted `stage4.captionTimings` folded into caption revision |
| QA-05 | Bundled JetBrains Mono, Bricolage Grotesque, DM Sans in headless + preview | `public/fonts/*.woff2` (fontsource, OFL) registered via `GlobalFonts.registerFromPath(path, alias)`; alias argument is REQUIRED for weights to resolve; probe-width guard |
</phase_requirements>

## Project Constraints (from CLAUDE.md)

- Domain rules (HANDOFF §5): cross-post 62.0-68.0 s, rapid 27.0-32.0 s; 1080x1920, 30 fps, H.264/AAC, >=5 Mbps; safe zones x 90-990, y 270-1250; captions y 950-1250, <=2 lines, 5-7 words; silence <=0.5 s; speech <=0.33 s; proof <5 s; banned phrases; Brand Visual Bible palette.
- Security invariants (HANDOFF §6): no shell interpolation (`execFile`/`spawn` with arg arrays only); all file I/O through `resolveConfinedPath` / `assertSafeTopicCode` / `assertSafeFilename`; secrets server-side only; every `/api` route needs a `ROUTE_POLICY` entry (`server/auth/routePolicy.ts`, enforced by `routePolicyCoverage.test.ts`); approvals must name a person (`APPROVER_REQUIRED`).
- Compatibility: new persistence must migrate existing `workspace.json` (incl. older workspaces) without loss; unknown keys tolerated. Existing masters' revision hashes must not change (Pitfall 1).
- Tooling: npm only; TypeScript strict; `npm run lint`, `npm test`, `npm run build`, `npm run test:render` must stay green; CI is the merge gate.
- Cost: live provider tests spend credits; no duplicate paid calls on retry. This research made no live provider calls.
- Work is done inside the GSD workflow; this worktree is `Mustangmation-phase5` (never touch the production checkout).

## Summary

The phase splits into three nearly independent tracks that share two integration points (the approvals ledger / publish gate, and the render finalize step). Everything in the measured-QA and alignment tracks can be built with the tools already in the image (Node 22, FFmpeg, `@napi-rs/canvas`) plus one tiny apt package (`flite`, 246 kB on Debian bookworm). No new npm dependency is needed. I prototyped every measurement against real output of this repo's own renderer and audio mixer in this worktree; the recommended methods are deterministic and run in well under a second per measurement on a 12 s clip.

Three findings change the plan and must not be missed. (1) The current render's single-pass `loudnorm` yields **-15.8 LUFS** on a realistic 30 s mix, 1.8 LU off target, so a +/-1 LU gate would fail nearly every studio render until `renderMasterAudio` does two-pass linear loudnorm (verified: -14.3 LUFS after AAC). (2) The mixed master always contains the music bed from t=0, so a plain `silencedetect` can never see a speech onset on the master; a **1.2-4.5 kHz bandpass before `silencedetect` at -45 dB** isolates speech from the bed and matched the dry narration stem to within 3 ms, even after AAC. (3) `GlobalFonts.registerFromPath(path)` without the **alias argument** registers each weight as a separate family (e.g. "DM Sans SemiBold", "JetBrains Mono SemiBold"), so `600 28px "JetBrains Mono"` silently falls back; with the alias all weights resolve correctly.

The editorial track extends the Phase 4 ledger with a `claims` stage. The key design calls are: append `claims` LAST in the chain with no upstream dependency (so external uploads and later publish-copy edits do not cascade into the master approval); hash the claim-bearing content with a new versioned `claims-1` tag; make the publish gate hash the **posted** package (the publish routes take the package from the request body); and keep claim flags out of the storyboard approve-resolves-all path so no flag is silently closed. Grounding is available through the Interactions API the code already uses; the one unverified point is whether `url_citation` annotations survive JSON-schema mode (Open Question 1), and the plan must carry a fallback.

**Primary recommendation:** Build in this order: (A) fonts + two-pass loudness (unblocks honest QA), (B) measured QA module `server/fileQa.ts` + layout recorder, (C) flite alignment + caption timings + editor, (D) claims model/ledger/gate, (E) grounding + citation UI + link checker. A and B are prerequisites for trustworthy `test:render` assertions; D is the highest-risk integration (touches `APPROVAL_STAGES`, chain, gate, client).

## Standard Stack

### Core
| Library / tool | Version | Purpose | Why Standard |
|----------------|---------|---------|--------------|
| `@google/genai` (existing) | 2.32.0 installed (`^2.4.0` in package.json) [VERIFIED: node_modules] | Interactions API; `tools: [{ type: 'google_search' }]` is typed (`GoogleSearch_2`), `url_citation` annotations typed (`URLCitation`) | Already the project's Gemini client (HANDOFF §6 pins Interactions API) |
| FFmpeg | host 8.0.1 [VERIFIED]; Docker image = Debian bookworm package (5.1.x) [ASSUMED] | `ebur128`, `loudnorm`, `silencedetect`, `signalstats`, `crop`, `astats`, `flite` filter all present on host | Already required; no new binary |
| `flite` CLI | Debian bookworm `2.2-5`, 246 kB download, depends only on `libflite1` (already pulled in by ffmpeg) [CITED: packages.debian.org/bookworm/flite] | `-psdur` prints exact phoneme end times | Same library as ffmpeg's flite filter, output bit-identical (VERIFIED, below) |
| `@napi-rs/canvas` (existing) | 0.1.100 installed [VERIFIED] | `GlobalFonts.registerFromPath(path, alias)`, `GlobalFonts.has` | Already the headless renderer |
| `@fontsource/{dm-sans 5.3.1, bricolage-grotesque 5.3.2, jetbrains-mono 5.3.1}` | as listed [VERIFIED: npm view/npm pack] | Source of static latin-subset `.woff2` per weight, OFL-1.1 | Copy files into `public/fonts/` (committed, with licenses); NOT a runtime dependency |
| `zod` (existing 4.6.7) | | Validate citations, ack bodies, caption-timing bodies | Existing server convention (`z.strictObject`) |
| `node:net` `BlockList`, `node:dns`, `node:http(s)` | Node 22 core [VERIFIED: node v22.22.1] | SSRF-safe link checker with a validating `lookup` | No new dep; undici dispatcher would need a new package |

### Supporting
| Tool | Purpose | When to Use |
|------|---------|-------------|
| `@fontsource/inter` (npm pack, copy `.woff2`) | Bundle the UI font | Recommended: bundle Inter 400/500/600/700 so CSP can drop `fonts.googleapis.com` / `fonts.gstatic.com` completely |
| Playwright (existing) | e2e: sign-off flow, fonts served locally, publish disabled | Existing `e2e/` harness |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `flite -psdur` for alignment | whisper.cpp / vosk / aeneas / MFA | All need model downloads + heavy deps in a slim image; no whisper model cached here; FFmpeg 8's `whisper` filter absent (not in 5.1). Only worth it for paid voices, which already have provider timestamps |
| `flite -psdur` | Energy-valley / proportional estimate | Keep as the **fallback** when the CLI is missing or phone counts disagree; label `alignment: 'estimated'` |
| OCR for proof figures | tesseract.js | Heavy WASM + traineddata download, non-deterministic; reject |
| `fetch` + undici dispatcher for link check | `node:http(s)` with `lookup` | undici is not importable without a new dependency; core `http.request({lookup})` pins validated addresses at connect time (closes DNS-rebinding TOCTOU) |
| Variable-font TTFs | Static per-weight woff2 | Variable weight selection under napi/Skia unverified; static files verified |

**Installation (one-off asset fetch, not a runtime dependency):**
```bash
mkdir -p /tmp/fonts && cd /tmp/fonts && npm pack @fontsource/dm-sans @fontsource/bricolage-grotesque @fontsource/jetbrains-mono @fontsource/inter
# copy package/files/*-latin-{weights}-normal.woff2 + each package/LICENSE into public/fonts/
```
Dockerfile runtime apt line: add `flite`. CI render job: add `flite` to the `apt-get install` line.

**Version verification:** `npm view @fontsource/dm-sans version` = 5.3.1, bricolage-grotesque 5.3.2, jetbrains-mono 5.3.1, license OFL-1.1 [VERIFIED: npm registry, 2026-12-18].

## Architecture Patterns

### Recommended structure
```
server/
  fileQa.ts                # NEW measurements: loudness, speechOnset, safeZone, captionLines, proof (pure parsers + execFile runners)
  fileQa.test.ts           # NEW unit tests for parsers/threshold logic with canned ffmpeg stderr
  captionAlign.ts          # NEW flite -psdur runner, phone->word mapping, fallback estimator, time-fit scaling
  linkCheck.ts             # NEW SSRF-safe citation checker + vertexaisearch redirect resolver
  provenance/claims.ts     # NEW claimsRevision(), claim flag keys, lint, sign-off validation
  db/migrations/0008_claims_approval_stage.sql   # NEW (first line "-- destructive-ok: ...")
src/
  utils/frameLayout.ts     # NEW Proxy recorder of fillText boxes (shared by server QA + tests)
  utils/claimLint.ts       # NEW deterministic absolute/over-precise phrase detector (client + server)
  utils/fonts.ts           # NEW browser: ensureBrandFonts() -> document.fonts.load(...)
  types/pipeline.ts        # ResearchCitation, ClaimFlag; stage4.captionTimings
public/fonts/              # NEW woff2 + LICENSE files (served by Vite and by Express; read by headless)
```

### Pattern 1: Measured QA = one module, one report shape
**What:** `probeMediaFile` keeps ffprobe/duration/bitrate; a new `measureMaster(filePath, { source, layout? })` returns extra `qaChecks` entries with the same `{id,label,passed,measured,requirement}` shape, appended before `passedAllHardChecks` is computed. IDs: `bin-loudness`, `bin-speech-start`, `bin-proof`, `bin-safezone`, `bin-caption-lines`. Checks that cannot be assessed (external uploads without layout) carry `passed: true, measured: 'Not assessed (uploaded file)'` and an `assessed: false` flag, and are excluded from the gate by design (Open Question 2).
**Why:** `qaChecks[]` is already stored, shown, and gated; no UI contract change. Note existing tests assert `qaChecks.length === 6` (`headlessRenderer.integration.ts`) and UI strings say "all six file checks" (`publicationBlockers`) - update both.

### Pattern 2: Loudness (QA-01)
`ffmpeg -nostats -hide_banner -i master.mp4 -vn -af ebur128=peak=true:framelog=quiet -f null -`, parse the `Summary:` block (`I: -14.1 LUFS`, `Peak: -1.5 dBFS`, `LRA`). [VERIFIED on a muxed AAC mp4: I -14.1, Peak -1.5.] Pass: `|I - (-14)| <= 1`. Also report true peak; do not gate on it unless desired (target TP -1.5).

**Mandatory render change:** `renderMasterAudio` currently runs single-pass `loudnorm=I=-14:TP=-1.5:LRA=11`, which on a 30 s three-scene flite mix gave **-15.8 LUFS** (`normalization_type: dynamic`, input LRA 16 > target 11). Two-pass fixes it: pass 1 `loudnorm=...:print_format=json` on the PCM (stderr JSON block, parse `input_i/input_tp/input_lra/input_thresh/target_offset`), pass 2 with `measured_I=...:measured_TP=...:measured_LRA=...:measured_thresh=...:offset=...:linear=true` -> **-14.3 LUFS, TP -1.5**, unchanged after AAC 192k [VERIFIED]. Run both passes with `execFile` arg arrays. If the measured values fall back to dynamic mode the pass still lands within 0.5 LU in this test.

### Pattern 3: First speech onset on the actual master (QA-02a)
**Problem (VERIFIED):** the music bed is audible from t=0 (dry narration RMS -74 dBFS for the first 0.2 s; mix RMS -26 to -34 dBFS), so `silencedetect` on the mix never reports leading silence.
**Method:** bandpass the decoded master audio to speech formants, then `silencedetect`:
```
ffmpeg -hide_banner -nostats -i master.mp4 -vn -af "highpass=f=1200,lowpass=f=4500,silencedetect=n=-45dB:d=0.04" -f null -
```
Onset = the `silence_end` of a silence region that starts at 0; if the first audio is not silent, onset = 0. [VERIFIED: dry stem 0.2193 s, WAV mix 0.2184 s, AAC-decoded mix 0.2184 s at -45 dB; -40 dB gives 0.2215 s.] The bed's pluck (261-466 Hz triangle) leaves this band quiet.
**Honesty note to write into the report:** `measured on: master mix, speech band 1.2-4.5 kHz`. For a studio render the dry narration stem is also available at render time; the integration test asserts master-onset vs stem-onset agree within 50 ms. For external uploads with a bright music bed the detector can report an early onset (lenient direction); surface "uploaded file: music may mask onset" rather than claim certainty.
**Also required:** trim leading silence of paid-provider narration before placing it (Gemini/ElevenLabs often open with >0.33 s of room tone) or the gate will fail legitimate masters; flite itself opens with ~0.195-0.22 s of `pau` so studio voice passes (0.22 s < 0.33 s, and atempo only shrinks it).

### Pattern 4: Safe zones measured from decoded frames (QA-03)
**Outside-zone emptiness (key visuals AND text):** four `crop` regions, `signalstats`, read `YMAX` per sampled frame:
```
ffmpeg -nostdin -v error -i master.mp4 -vf "fps=10,crop=1080:270:0:0,signalstats,metadata=print:key=lavfi.signalstats.YMAX:file=-" -f null -
# regions: top 1080:270:0:0 | bottom 1080:670:0:1250 | left 90:980:0:270 | right 90:980:990:270
```
[VERIFIED on a real render of the sample topic (overlay 'none'): background YMAX is 31-33 in all four regions across all frames, content inside the zone reaches 244-247, no ringing at the zone edge at 6 Mbps.] Pass when `max(YMAX) <= 40` for every region (7 levels above the observed background max; make it a named constant). Report `measured: 'Outside-zone max luma 33 (limit 40) across 120 frames'`. Run four `execFile` passes (no shell). Sample 10 fps (every 3rd frame) - violations persist for whole scenes.
**Caption lines (<=2) and band:** crop the caption band to gray raw (`fps=5,crop=900:300:90:950,format=gray -f rawvideo -`), per frame count rows with >=3 pixels of luma >180, group runs of >=12 rows [VERIFIED: sample render gave 1-2 lines at y 1008-1123, all frames]. Pass when lines <= 2 in every sampled frame and every run lies inside 950-1250. 5-7 words/line is not measurable from pixels; keep it as a script-side check (the renderer's `chunkSize = 9` split into <=2 lines yields 4-5 words/line, which sits below HANDOFF's "5-7 words" wording - flag to the product owner, not a Phase 5 blocker).
**Limits:** this is a layout contract check for studio renders (background is `#0E1117`); on a photographic upload it is meaningless (Open Question 2).

### Pattern 5: First proof figure (QA-02b), render-time layout recorder + frame verification
**Recommendation:** record exactly what the renderer draws, then verify those boxes in the encoded file.
1. `src/utils/frameLayout.ts` wraps the real canvas context in a `Proxy`. `fillText` is intercepted: measure with `measureText` (`actualBoundingBox*`), apply `getTransform()`, store `{text, x0,y0,x1,y1, px}`; every method call is forwarded to the real context bound to it (`typeof v === 'function' ? v.bind(target) : v`). **No change to `renderVideoFrame` drawing code.** [VERIFIED in this worktree against `@napi-rs/canvas` 0.1.100: boxes are pixel-accurate, e.g. "0% APR" 84 px at 362,417-720,481.]
2. In `renderHeadlessMaster`'s `frames()` generator, every 3rd frame renders through the recording proxy (cheap), producing `layout[] = {timeSec, boxes[]}`. Pass `layout` into `finalizeMasterArtifact`.
3. Proof = first sampled time with a box whose text matches `/\d/` and `px >= 28` located in y 270-950 (graphic area) or the caption band. Declared time must be `< 5.0`.
4. **Verify against the file:** decode the frame at that time, `crop` the box (padded 4 px), `signalstats` YMAX; require `YMAX - backgroundYMAX >= 60`. Passing = "Proof '0% APR' at 0.0 s, verified in the encoded frame (luma 235)". If the declared box is background-only in the file the check fails (renderer lied / frame dropped).
5. The same recorder gives exact offender names for a safe-zone failure ("'BNPL: UP TO 6%' bottom edge y=1262") - use it only for the message; the pass/fail stays pixel-based.

### Pattern 6: Forced alignment for the studio voice (QA-04)
**Verified facts:** (a) `flite -voice slt -t "<text>" -psdur -o x.wav` prints `phone:endTimeSec` for every segment including `pau`; (b) the CLI wav, resampled to 48 kHz mono s16, is **bit-identical** (max abs sample diff 0, 242160 samples) to what `ffmpeg -f lavfi -i flite=textfile=...:voice=slt` produces, and the last segment end (5.049) matches the 5.045 s duration; (c) flite expands numbers/symbols (`$1,200` -> "one thousand two hundred dollars", `6%` -> "six percent") so a caption token may map to many phones.
**Algorithm (`server/captionAlign.ts`, all `execFile`, args as array, text via stdin-free `-f textfile` inside a confined temp dir like `synthesizePcm` does):**
1. Per scene (when narration is synthesized per scene) or whole narration (saved studio WAV): run `flite -voice slt -f narration.txt -psdur -o /dev/null`, parse `phone:end`.
2. For each caption token (whitespace split) run the same CLI on the token alone (cache by token; dedupe; small concurrency pool) to get its phone sequence (strip `pau`).
3. Align the concatenated token phone strings to the full phone sequence with a small edit-distance DP (needed: in context `6%` after `$1,200 at` produced an extra `th` phone, so a naive count equality check failed - VERIFIED). Each token starts at its first matched phone's start and ends at its last matched phone's end. If the DP cost exceeds ~15 % of phones, fall back to proportional distribution (weight = phone count) over the voiced span and mark `alignment: 'estimated'`.
4. **Time-fit:** align on flite's own timeline, then map to master time. Per-scene synthesis: `t_master = scene.startSec + t_flite / speed_scene` where `speed_scene` is the value `renderSceneVoice` computed (1 when it fits). Saved whole voiceover: `t_master = t_flite / narrationTiming.speed`. [VERIFIED atempo=1.12: speech end 4.511 s vs predicted 4.508 s; onset 0.205 s vs predicted 0.174 s - the 30 ms onset skew is WSOLA delay, below one frame at 30 fps; acceptable, and the editor can nudge.] Return `renderMasterAudio` the placed word list (it already holds the exact `voice` array, so alignment never has to re-derive offsets from files).
5. A saved voiceover from Gemini/ElevenLabs with captions routed to `studio` cannot use flite; use the proportional/energy fallback labelled `estimated` (no paid call). If captions are routed to Deepgram/ElevenLabs, `transcribeCaptions` already returns provider words (D-14) - unchanged.
**Storage:** `stage4.captionTimings?: { words: CaptionWord[]; source: 'flite' | 'provider' | 'estimated' | 'editor'; basedOnNarration: string }`. `basedOnNarration` = `narrationRevision` so timings are discarded when narration changes. Editor corrections set `source: 'editor'`. Renderer: use `captionTimings` if present and current, else align, else the legacy progress-based fake.
**Revision (Pitfall 1):** include timings in `captionRevision` ONLY when `source === 'editor'` (or whenever present, but append the key only when present) so every existing master hash stays valid.

### Pattern 7: Claims in the approval ledger (EDIT-02/03)
- `APPROVAL_STAGES` becomes `['storyboard','voiceover','master','claims']` (`src/types/provenance.ts`). The tuple drives `latestApprovals`, the route `z.enum`, and the chain UI.
- **Position/dependency:** claims is last in the list, with **no upstream blocker** in `computeProvenance` (it must work for external uploads, whose chain is otherwise "Generate a storyboard first", and a later publish-copy edit must not flip the master node to "needs re-approval"). `canApprove` requires that claim-bearing content exists (a Stage 5 package or Stage 2 stats).
- `claimsRevision(run, title)` in `server/provenance/revisions.ts` (or `claims.ts`): `sha256Canonical({ v: 'claims-1', stats: [[value,label,[[url,title,date]...]]...], script: {payoff, sendTrigger, bullets, pearls, beats:[voiceover,onScreenHeadline]}, scenes: [[sceneNumber, voiceover (normaliseNarration), kineticText, graphicLabels]...], package: {tiktok.caption, tiktok.pinnedComment, yt.title, yt.description, ig.caption, fb.caption} })`. Exclude timings, visualAction, assetPrompt, revisionNote, generatedAt, relatedVideoLink, coverFrameSpec, fastTrackSlotDay, citation `origin`.
- **Approval route** (`server/provenance/routes.ts`): the claims branch needs a richer body: `acknowledgements: [{ key, reason }]` (reason 5-280 chars). The server recomputes everything itself and ignores client claims: open flags = lint flags (live) + stored model flags whose `quote` is still present; each must be in `acknowledgements` or be "fixed" (quote no longer present); unsourced stats = stats with zero citations; link results = checked server-side before the transaction (cache). Details written to the ledger row: `{ unsourcedStats:[idx/value], acknowledgements:[{key,quote,reason}], linkChecks:[{url,status,detail}], citationCount }`. Rows stay append-only.
- **Gate extension:** inside `assertMasterPublishable` (same function, D-06), after the existing master checks: load `latestApprovals`, compute `claimsRevision` of the run **with `stage5.package` replaced by the posted package** (add `postedPackage` to the input; routes already parse it in `parsePublishBody`), refuse `409 CLAIMS_NOT_APPROVED` (never approved) / `409 CLAIMS_NOT_CURRENT` (edited since) / `403 APPROVER_REQUIRED` stays at grant time. Applies to external runs too (their early `return` must not skip it).
- **Client:** `masterPublishState` gains the claims node check and stays fail-closed (provenance missing => not publishable); `publicationBlockers` adds "Sign off research and claims". `describeInvalidation`'s downstream map gets `claims` appended for narration/captions(kineticText)/storyboard causes and a new cause for stat/package edits.
- **DB:** migration `0008_claims_approval_stage.sql`, first line `-- destructive-ok: replaces the stage CHECK constraint, no rows are changed.` (the migrator's `DESTRUCTIVE_RE` matches `alter table ... drop`): `alter table studio.approvals drop constraint approvals_stage_check, add constraint approvals_stage_check check (stage in ('storyboard','voiceover','master','claims'));`. Constraint name VERIFIED by querying a migrated test database. The append-only triggers only guard row UPDATE/DELETE/TRUNCATE, so DDL is fine.

### Pattern 8: Claim flags that cannot be silently closed (EDIT-02, D-08)
- Types: `ClaimFlag { id; source: 'critic' | 'package' | 'lint'; location: { kind: 'stat'|'beat'|'scene'|'label'|'package'; ref: string }; quote: string; issue: string; suggestion?: string }`; flag key = first 16 hex of `sha256(source|location|quote)`.
- **Deterministic floor (`src/utils/claimLint.ts`):** runs on client and server with no credentials: absolutes/guarantees (`always|never|guarantee(d)|100%|risk-free|everyone|no one|proven|certain|definitely|will make you`), and over-precision (`exactly|precisely|exact` near a digit, 3+ significant-figure decimals next to `about|~|estimated|projected|average|up to`). List is a starter set to be ratified by the editorial owner (ASSUMED). The motivating live-run example ("exact" on an approximation) is a required fixture.
- **Model layer:** critic (Stage 3B) gets a 6th audit item "Claim integrity" returning `category: 'Claim Integrity'` flags with a verbatim `quote`; Stage 5 package generation returns `claimFlags[]` the same way. Model flags are validated as bounded strings, never trusted as enums.
- **Critical:** `server/provenance/routes.ts` storyboard approval currently marks ALL `stage3.criticFlags` resolved. Claim-integrity flags must live in a separate list (`stage3.claimFlags`, `stage5.claimFlags`) or be skipped by that auto-resolve, otherwise Stage 3 approval silently closes them (violates D-08).
- "Fixed" = verbatim `quote` no longer appears in the current text of its location. "Acknowledged" = ack with a reason. Anything else blocks the `claims` grant with `409 CLAIM_FLAGS_OPEN` listing keys.

### Pattern 9: Grounded Stage 2 (EDIT-01)
**API (VERIFIED from SDK typings + docs):** `client.interactions.create({ ..., tools: [{ type: 'google_search' }] })`. The response carries `steps[]`: `google_search_call` (queries), `google_search_result` (search_suggestions HTML), `model_output` whose `content[]` text blocks have `annotations[]` of `{ type: 'url_citation', url, title, start_index, end_index }`; indices are **bytes** of that text block (typings remark), so convert with `Buffer.from(text)`. The docs' JS sample prints `annotation.startIndex` camelCase while the d.ts says `start_index`: read both (`a.start_index ?? a.startIndex`) and unit-test with a fixture.
**JSON mode:** Google's structured-output page states structured outputs work with built-in tools incl. Google Search for Gemini 3 and 4 series, "preview", and the project's default text model per `.env.example` is `gemini-4-carbon` [CITED: aistudio.google.com/docs/structured-output.md.txt, google-search.md.txt]. **Not documented anywhere I could find:** whether `url_citation` annotations are still emitted when the text is a JSON document. This is the main risk (Open Question 1).
**Mapping stats to sources:** parse the raw JSON text once, compute the byte range of each `researchStats[i]` object (a 40-line brace/string-aware scanner), and give stat `i` every annotation whose `[start,end)` overlaps its range. No overlap => stat is unsourced (D-03), and the full deduped source list is returned as a separate `groundingSources` pool the editor can attach from (never auto-attached). The model never writes a URL: `ResearchStat` in the response schema stays `{value,label}`; citations are added server-side from annotations only (satisfies D-01).
**Cost/idempotency:** one call, tools in the same request, so the existing `idempotent('pipeline.script')` + `markIdempotencySpent()` flow is unchanged; grounded queries are billed per query on Gemini 3+ (first 5,000/month free, $14/1,000 after) [CITED: google-search.md.txt]. Use `geminiRequestOptions('generate')` unchanged.
**Routing:** grounding only exists on the Gemini branch of `createTextInteraction`. For `claude-cli` / OpenAI-compatible routes return no citations (all stats unsourced, warning per D-03). Add an optional `grounding: true` param that makes the Gemini branch return `{ output_text, annotations }`; other branches return `annotations: []`.
**No-key mode:** Stage 2 has no deterministic generator today (it needs a provider; the credential-free paths are the Topic 013 sample and MCP `save_script`). Do not invent one. Credential-free coverage = unit tests with injected fake `createTextInteraction`/fixtures (the `pipelineRoutes` deps pattern) + MCP `save_script` accepting optional `citations` (treat as `origin: 'editor'`, attributed to the token owner).
**Citation shape (D-02):** `{ url (http/https, <=2048), title (<=200, publisher or page title), date (ISO date), dateKind: 'published'|'accessed', origin: 'grounding'|'editor', resolvedFrom?: string }`. Grounding gives no publish date, so `dateKind: 'accessed'`, `date = today`; editors may overwrite. Stored in `stage2.researchStats[i].citations` (existing `looseObject` schema in `src/utils/workspaceSchema.ts` already tolerates the new key; add an explicit optional array with `.max(10)` and string bounds). Old workspaces load unchanged (key absent = unsourced).

### Pattern 10: Redirect resolver + link checker (D-04), `server/linkCheck.ts`
- Grounding URLs are typically `https://vertexaisearch.cloud.google.com/grounding-api-redirect/...` redirects [ASSUMED from Google's Gemini API behaviour; the Interactions docs examples show direct URLs and do not document it]. Resolve only when host is exactly that and path starts with `/grounding-api-redirect/`: single GET with `redirect: 'manual'`, read `Location`, validate it as a public http(s) URL (below), store it; if resolution fails keep the redirect URL (it still works for a human). Never follow arbitrary redirects here.
- **SSRF-safe check:** implement with `node:http`/`node:https` `request({ lookup })`. The `lookup` wrapper calls `dns.lookup(host, { all: true })`, rejects when any address is in a `net.BlockList` (loopback, RFC1918, 169.254/16 incl. metadata, 100.64/10 CGNAT, 0/8, multicast, IPv6 ::1, fc00::/7, fe80::/10, `::ffff:` mapped private) and returns only validated addresses, so the connection is pinned to what was validated (no rebinding window). Also: http/https only; no userinfo; ports 80/443 only; max 3 manual redirects each re-validated; HEAD first, GET with `Range: bytes=0-0` on 403/405/501; abort after headers; 5 s timeout; no cookies, no auth headers, UA `MustangMationStudio-LinkCheck/1.0`; max 20 URLs per sign-off view, concurrency 4, in-memory 10-minute result cache keyed by workspace + URL. Verdicts: `ok | http_error(status) | timeout | dns | blocked | tls | too_many_redirects`. Publisher sites commonly answer bots with 403/429, so the UI copy must say "could not be verified" not "dead".
- `referenceLinks.ts` is NOT directly reusable: it is a host allow-list for three platforms and uses `redirect: 'error'`; `providerFetch` is for provider APIs with `redirect: 'error'`. Reuse their conventions (bounded body, timeout, `AbortSignal.timeout`), not their code.
- Route: `GET /api/topics/:topicId/claims` (editor) returns revision, stats with citations, flags, unsourced list, link results. Add `ROUTE_POLICY` entries. The grant handler runs the (cached) check BEFORE opening its DB transaction and stores results in `details.linkChecks`; no outbound I/O inside a transaction.

### Pattern 11: Fonts (QA-05)
- Files: `public/fonts/` with DM Sans 400/600/700, Bricolage Grotesque 500/600/700, JetBrains Mono 400/500/600/700, Inter 400/500/600/700, `.woff2`, plus each package's `LICENSE` (OFL-1.1) and a `public/fonts/README.md`. `public/` is already copied by the Dockerfile and served by Vite/Express; no hashing needed.
- Browser: `@font-face` blocks in `src/index.css` (`font-display: swap`) pointing at `/fonts/*.woff2`; remove the three `<link>`s in `index.html`; tighten the CSP in `server.ts:76` to `style-src 'self' 'unsafe-inline'` and `font-src 'self'` (drop both Google hosts; add a test that the header has none). Add `src/utils/fonts.ts` `ensureBrandFonts()` = `Promise.all([document.fonts.load('700 48px "DM Sans"'), ...])` and call it before the first `renderVideoFrame` in Stage3/Stage4/Catalogue previews, plus redraw on `document.fonts.ready`; otherwise the first preview frame draws in the fallback face (canvas never triggers font loads by itself).
- Headless: `server/brandFonts.ts` `registerBrandFonts()` (idempotent) calls `GlobalFonts.registerFromPath(filePath, 'DM Sans')` per weight - **the alias argument is required** (VERIFIED: without it each weight registered as its own family, e.g. "DM Sans SemiBold" / "JetBrains Mono SemiBold", `GlobalFonts.has('JetBrains Mono')` was false, and `600` requests resolved to 700; with alias, `400/600/700` produced three distinct widths 226.9 / 236.6 / 240.6). `woff2` loads fine in 0.1.100 [VERIFIED]. Path via `fileURLToPath(new URL('../public/fonts/x.woff2', import.meta.url))` like the logo.
- **Load check:** `GlobalFonts.has(family)` is NOT sufficient (system-installed or fallback can satisfy it); also require `registerFromPath` non-null and a probe: `measureText('Hamburgefonstiv 6%')` at fixed size differs from the DejaVu result and equals the recorded expected width for that family/weight (constants captured once). Throw `renderError(500, 'Brand fonts did not load')` from `renderHeadlessMaster` and fail a unit test. Parity note: Latin-subset woff2 lacks `→ ↑ ↻` (U+2190 range); those glyphs fall back to the system font in both browser and headless, so parity of the arrows depends on system fonts (DejaVu in Docker/CI). Choose to ship `latin` only; state this in the test comment.
- **Inter decision:** bundle it (UI font; dropping the CDN without it would regress the whole app to system sans and break offline).

### Anti-Patterns to Avoid
- **Trusting `GlobalFonts.has`** as the font check (see above).
- **Measuring onset on the dry stem only and calling it "from the file".** Use the master-mix bandpass method; the stem is a test oracle.
- **Letting the model write citation URLs** or letting the client send link-check results into the ledger.
- **Auto-resolving claim flags on storyboard approval** (route currently does this for all `criticFlags`).
- **Fetching citations from the browser** or with `fetch` + `redirect: 'follow'`.
- **Changing `captionRevision` unconditionally** - it would stale every existing master.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Loudness / true peak | Own K-weighting | FFmpeg `ebur128` / `loudnorm` | BS.1770 gating is subtle; FFmpeg already in the image |
| Speech onset | Own VAD / ML | `highpass,lowpass,silencedetect` | Verified within 3 ms of the stem |
| Frame brightness stats | JS pixel loops over RGBA | `crop + signalstats` (+ small gray raw read only for line counting) | Faster, no 6 MB frame buffers |
| Phoneme timing | Whisper / MFA / custom aligner | `flite -psdur` | Same engine, exact times; zero models |
| Text bounding boxes | Reimplement layout math | `Proxy` over the real context + `measureText` + `getTransform` | Cannot drift from the renderer |
| IP range tests | Regex on IP strings | `node:net` `BlockList` | Handles CIDR, IPv4/IPv6 |
| Approval persistence | New table | `studio.approvals` + `grantApprovalIn` | Append-only, audited, workspace-scoped |
| Revision hashing | Ad-hoc JSON.stringify | `sha256Canonical` (`canonicalJson`) | Stable key order |
| Font file fetching at runtime | CDN / download on boot | Committed `public/fonts/*.woff2` | Offline, CSP-tight, reproducible |

**Key insight:** every "from the actual file" requirement has an FFmpeg-native or already-installed answer; the real engineering is thresholds, report wording, and not breaking existing hashes and gates.

## Runtime State Inventory

Not a rename/refactor phase, but it changes persisted shapes. Explicit answers:

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | `studio.runs` JSON (stats gain `citations`, run gains `claimFlags`, `stage4.captionTimings`); `studio.approvals` stage CHECK; existing `qaChecks` in stored `masterRender.report` (6 checks) | Code edit: all new fields optional. Migration 0008 for the CHECK. No data migration. Old masters keep their 6-check reports; decide re-measure behaviour (Open Question 3) |
| Live service config | None (no external service holds these names) | None - verified by grep of server/ for stage names |
| OS-registered state | None | None |
| Secrets/env vars | No new secrets; grounding uses the existing Gemini credential | None. If a kill-switch is wanted add `GROUNDING_ENABLED` to `.env.example` |
| Build artifacts | Dockerfile runtime image lacks `flite` CLI; CI `render` job apt line lacks `flite`; CSP header string in `server.ts` | Edit Dockerfile + `.github/workflows/ci.yml`; edit CSP |

## Common Pitfalls

### Pitfall 1: Changing an existing revision hash
**What goes wrong:** editing `captionRevision`/`runRevisions` makes `masterInputRevision` differ for every stored master, so all masters read "stale" and publishing is blocked workspace-wide.
**How to avoid:** version tags are part of the hash (`captions-1`); only append the timings key when corrections exist. Add a regression test with a frozen golden hash for a fixed storyboard (the existing `revisions.test.ts` pattern).

### Pitfall 2: `claims` stage ripples
**What goes wrong:** adding to `APPROVAL_STAGES` breaks every `Record<ApprovalStage, ...>` (`currents`, `approvedNow`, `downstream`), the route's `z.enum`, the chain UI, and tests that iterate the tuple. **How to avoid:** lean on `tsc` (`npm run lint`) to find them; in `computeProvenance` special-case `claims` (no upstream blocker, own revision, own `canApprove`).

### Pitfall 3: Storyboard approval resolves all flags
**What goes wrong:** `provenance/routes.ts` maps every `criticFlags` entry to `resolved: true` on approve, silently closing claim flags. **How to avoid:** separate storage (`claimFlags`) and never touch it there; test that approving the storyboard leaves a claim flag open.

### Pitfall 4: Gate hashes the stored package, not the posted one
**What goes wrong:** `/api/publish/*` takes `package` from the request body; hashing stored state lets a caller publish unsigned copy. **How to avoid:** hash the posted package; add a test that posting altered copy returns 409.

### Pitfall 5: Single-pass loudnorm misses the target
Measured -15.8 LUFS. **How to avoid:** two-pass linear in `renderMasterAudio`; assert -14 +/-1 in `test:render`; keep the report value, not the intent.

### Pitfall 6: Music bed defeats onset detection
Bed RMS -26..-34 dBFS from t=0. **How to avoid:** bandpass method; never plain full-band `silencedetect` on the master. Trim leading silence of paid-voice narration.

### Pitfall 7: Font weights silently fall back
See Pattern 11. **How to avoid:** alias argument + probe-width guard + `registerFromPath` null check.

### Pitfall 8: Flite phone-count equality is not a valid check
Context changes pronunciation (`th` insertion near `6%`). **How to avoid:** edit-distance mapping with fallback to proportional estimate.

### Pitfall 9: Grounding annotation offsets are bytes of the JSON text
Using string indices breaks on non-ASCII (the sample run contains `→`, `↑`). **How to avoid:** `Buffer.byteLength` / slice on a Buffer; fixture with multibyte characters.

### Pitfall 10: Link checker false "dead" verdicts
Many publishers 403/429 server-side clients. **How to avoid:** informational copy ("could not be verified"), GET-range fallback, never block (D-03/D-04).

### Pitfall 11: `markIdempotencySpent` / retry on grounded call
The grounded call is paid (per query). Keep it a single request with the existing idempotency wrapper; do not add a "retry without grounding" second call on schema failure automatically - surface the error.

### Pitfall 12: Existing visual and test baselines
Replacing Google Fonts changes rendered text in `e2e/visual.spec.ts` runs and the `qaChecks.length === 6` assertions and "six file checks" strings. Update deliberately.

## Code Examples

### Loudness + onset parsers (pure, unit-testable with canned stderr)
```typescript
// Source: verified against ffmpeg 8.0.1 output in this worktree
export function parseEbur128Summary(stderr: string): { lufs: number; truePeakDbfs: number; lra: number } | null {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const num = (re: RegExp) => { const m = re.exec(summary); return m ? Number(m[1]) : NaN; };
  const lufs = num(/I:\s+(-?\d+(?:\.\d+)?) LUFS/);
  const truePeakDbfs = num(/Peak:\s+(-?\d+(?:\.\d+)?) dBFS/);
  const lra = num(/LRA:\s+(-?\d+(?:\.\d+)?) LU/);
  return [lufs, truePeakDbfs, lra].every(Number.isFinite) ? { lufs, truePeakDbfs, lra } : null;
}

/** Onset = end of a silence that starts at 0; no leading silence means speech (or audio) from frame 1. */
export function parseSpeechOnsetSec(stderr: string): number {
  const start = /silence_start:\s*(-?\d+(?:\.\d+)?)/.exec(stderr);
  const end = /silence_end:\s*(\d+(?:\.\d+)?)/.exec(stderr);
  return start && Math.abs(Number(start[1])) < 0.001 && end ? Number(end[1]) : 0;
}
// args: ['-hide_banner','-nostats','-i', file, '-vn', '-af', 'highpass=f=1200,lowpass=f=4500,silencedetect=n=-45dB:d=0.04', '-f','null','-']
```

### Two-pass loudnorm in `renderMasterAudio`
```typescript
// Pass 1 prints JSON to stderr (needs default loglevel, not -v error). Pass 2 applies it linearly.
const analysis = await run('ffmpeg', ['-hide_banner', ...PCM_INPUT, '-i', pcmPath, '-af',
  'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { timeout: 30000, signal });
const m = JSON.parse(/\{[\s\S]*?\}/.exec(analysis.stderr)![0]) as Record<string, string>;
const filter = `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}` +
  `:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
// validate every m.* with Number.isFinite before interpolating (they come from ffmpeg, but keep args a single string element)
```

### Layout recorder (Proxy over the real 2D context)
```typescript
// Source: prototype verified in this worktree against @napi-rs/canvas 0.1.100
export function recordTextBoxes(real: CanvasRenderingContext2D): { ctx: CanvasRenderingContext2D; boxes: TextBox[] } {
  const boxes: TextBox[] = [];
  const ctx = new Proxy(real, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'fillText') return (text: string, x: number, y: number, maxWidth?: number) => {
        const m = target.measureText(text); const t = target.getTransform();
        const l = -m.actualBoundingBoxLeft, r = m.actualBoundingBoxRight, a = -m.actualBoundingBoxAscent, d = m.actualBoundingBoxDescent;
        const pts = [[l, a], [r, a], [l, d], [r, d]].map(([px, py]) => [t.a * (x + px) + t.c * (y + py) + t.e, t.b * (x + px) + t.d * (y + py) + t.f]);
        boxes.push({ text, x0: Math.min(...pts.map(p => p[0])), y0: Math.min(...pts.map(p => p[1])), x1: Math.max(...pts.map(p => p[0])), y1: Math.max(...pts.map(p => p[1])), px: Number(/(\d+(?:\.\d+)?)px/.exec(target.font)?.[1] ?? 0) });
        target.fillText(text, x, y, maxWidth as number);
      };
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) { return Reflect.set(target, prop, value, target); },
  });
  return { ctx, boxes };
}
```

### Brand font registration
```typescript
// Source: GlobalFonts API (node_modules/@napi-rs/canvas/index.d.ts: registerFromPath(path, nameAlias?) -> FontKey | null)
const FONTS = [['DM Sans', [400, 600, 700], 'dm-sans'], ['Bricolage Grotesque', [500, 600, 700], 'bricolage-grotesque'],
  ['JetBrains Mono', [400, 500, 600, 700], 'jetbrains-mono']] as const;
export function registerBrandFonts(): void {
  for (const [family, weights, slug] of FONTS) for (const w of weights) {
    const key = GlobalFonts.registerFromPath(fileURLToPath(new URL(`../public/fonts/${slug}-latin-${w}-normal.woff2`, import.meta.url)), family);
    if (!key) throw renderError(500, `Brand font ${family} ${w} could not be loaded.`);
  }
}
```

### Caption alignment inputs
```bash
# exact phoneme end times for the exact audio ffmpeg synthesizes (same lib, bit-identical samples)
flite -voice slt -f narration.txt -psdur -o /dev/null   # -> "pau:0.195 b:0.227 ay:0.359 ..."
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| `generateContent` `groundingMetadata` (groundingChunks/groundingSupports) | Interactions API steps + `url_citation` text annotations | Interactions breaking-change guide, May 2026 [CITED: ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026] | This project uses Interactions only; the old `groundingSupports` shape does not apply |
| Tool + structured output mutually exclusive | Supported for Gemini 3 / 4 (preview) | 2026 [CITED: aistudio.google.com/docs/structured-output.md.txt] | One call can return the research JSON and citations |
| Single-pass loudnorm | Two-pass linear | n/a | Required to hit +/-1 LU on short, high-LRA mixes |

**Deprecated/outdated:** the `google_search_retrieval` tool (older models only); camelCase `startIndex` seen in a docs sample vs snake_case in the typed SDK - handle both.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `url_citation` annotations are emitted on the text block when `response_format` is JSON schema together with `google_search` | Pattern 9 | Stats come back unsourced; need fallback B (see Open Question 1) |
| A2 | Grounding `url` values are `vertexaisearch.cloud.google.com/grounding-api-redirect/...` redirects | Pattern 10 | Resolver is a no-op; harmless |
| A3 | Debian bookworm `flite` CLI accepts `-voice slt` and `-psdur` and its slt output is bit-identical to the bookworm ffmpeg flite filter | Pattern 6 | Verified only with Ubuntu flite 2.2-7 vs ffmpeg 8.0.1; verify in the Docker build, else fall back to estimated alignment |
| A4 | Debian bookworm ffmpeg 5.1 supports every filter/option used (`ebur128 peak=true:framelog=quiet`, `signalstats`, `metadata=print`, `loudnorm` JSON) | Patterns 2-4 | Add a CI/Docker capability check next to the existing flite check |
| A5 | Lexical claim-lint word list (always/never/guarantee/exactly/...) is the editorial owner's intended definition of "absolute or over-precise" | Pattern 8 | Over/under-flagging; needs user confirmation before it becomes locked |
| A6 | Outside-zone threshold YMAX <= 40 and proof threshold delta >= 60 are the right margins | Patterns 4-5 | False pass/fail; tune against more fixtures (observed bg max 33, content >= 235) |
| A7 | Claims should be the last chain node with no upstream dependency | Pattern 7 | If the owner wants it before master, publish-copy edits will cascade into the master node |
| A8 | Latin-only font subset is enough (all brand text is Latin; arrows fall back to system) | Pattern 11 | Missing glyph differences between browser and headless for arrows |
| A9 | Editor-entered citation dates default to access date is acceptable (D-02 permits either) | Pattern 9 | None (spec allows it) |

## Open Questions (RESOLVED)

1. **Does grounding return annotations in JSON-schema mode?**
   - **RESOLVED (by fallback):** plans 05-05/05-08 parse a recorded fixture; if annotations are absent, stats save unsourced and the editor attaches citations from the `groundingSources` pool (D-01, D-03). The operator-run grounding spike is deferred to the HANDOFF rollout runbook (05-20).
   - Known: tools + structured output is documented as supported (Gemini 3/4, preview); `url_citation` annotations are typed on text content.
   - Unclear: whether annotations accompany a JSON text block.
   - Recommendation: build the parser against a recorded fixture; add ONE operator-run manual spike (documented, not in CI) using the free grounding quota. Fallback B if annotations are absent: a text-mode grounded call returning one stat per line, parsed server-side; fallback C: leave stats unsourced and let the editor attach from the `groundingSources` pool.
2. **External-upload masters: how do layout-dependent checks (safe zone, proof) behave?**
   - **RESOLVED:** CONTEXT D-17 — `Not assessed (uploaded file)`, non-gating; loudness/onset gate all files.
   - Known: `probeMediaFile` also serves uploads and the browser-recorded webm path; the charcoal-background contract does not hold there; no layout manifest exists.
   - Recommendation: loudness and speech onset (+ existing checks) apply to all files; safe-zone/proof/caption-line checks report "Not assessed (uploaded file)" and do not gate. Needs a product ruling because D-13 says failed measured checks block, and "not assessed" is neither.
3. **Existing masters rendered before Phase 5 have no measured checks.** Recommend a no-cost "Re-measure QA" action (re-runs `measureMaster` on the stored file, writes a new report, no render, no provider call) and treating absent measured checks on legacy masters as not blocking until re-measured. Confirm.
   - **RESOLVED:** CONTEXT D-18 — fail closed until the no-cost `Re-run QA`.
4. **Claims chain position and publish copy timing.** Package generation needs only the script, so sign-off can precede the render; confirm that editors accept re-sign-off whenever publish copy changes after render (D-07 says yes).
   - **RESOLVED:** CONTEXT D-16 + D-07 — claims has no upstream dependency; publish-copy edits require re-sign-off.
5. **Caption 5-7 words per line vs renderer** (`chunkSize = 9`, <=2 lines): not measurable from pixels; confirm whether a script-side word-count check is wanted now or deferred.
   - **RESOLVED:** CONTEXT D-21 — >7 words/line or >2 lines fails (from layout records); the 5-word minimum is reported only (scene-final chunks are short); renderer chunking unchanged.
6. **Paid-voice + studio-captions routing** (Gemini/ElevenLabs narration, captions=studio): only the proportional/energy estimate is available without a paid call. Confirm `estimated` + editor correction is acceptable for QA-04.
   - **RESOLVED:** CONTEXT D-21 — `estimated` timings plus editor correction; no extra paid call.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | everything | yes | 22.22.1 | - |
| FFmpeg / FFprobe | QA-01..03, alignment, render | yes | 8.0.1 (Debian bookworm package in Docker is older, A4) | - |
| FFmpeg filters `ebur128 loudnorm silencedetect signalstats astats cropdetect flite` | QA | yes (host) | - | - |
| `flite` CLI | QA-04 exact alignment | no on host (extracted a copy from the Ubuntu .deb for tests only) | Debian bookworm 2.2-5 | proportional estimate labelled `estimated`; add `flite` to Dockerfile + CI apt lines |
| PostgreSQL 17 | `test:render`, migration test | yes (host pg_isready; `claude_dev` via pgpass; tests create isolated DBs) | 17 | - |
| `npm ci` in worktree | tests | done (this research ran `npm ci`; `node_modules` is gitignored) | - | - |
| Python fontTools / whisper models / tesseract | not needed | no / no model cached / no | - | not used |
| Network (registry, docs) | asset fetch only | yes | - | - |

**Missing with fallback:** `flite` CLI in the runtime image and CI (add via apt; fallback estimator keeps renders working without it).
**Missing, blocking:** none.

## Validation Architecture

> `workflow.nyquist_validation` is `false` in `.planning/config.json`, but this section was explicitly requested.

### Test Framework
| Property | Value |
|----------|-------|
| Unit/integration | `node:test` via `tsx --test` (existing); DB tests use isolated `mustangmation_test_*` databases |
| Render integration | `npm run test:render` (needs FFmpeg + PG; list files in `package.json` script - new integration files must be added there) |
| E2E | Playwright (`npm run test:e2e`, `e2e/*.spec.ts`, harness `e2e/support/studio.ts`) |
| Quick run | `npx tsx --test server/fileQa.test.ts server/captionAlign.test.ts src/utils/claimLint.test.ts` |
| Full suite | `npm run lint && npm test && npm run build && npm run test:render` |

### Phase Requirements -> Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| EDIT-01 | annotation->stat byte-span mapping incl. multibyte; no model-authored URLs; old stat shape loads | unit | `npx tsx --test server/groundingMap.test.ts` | Wave 0 |
| EDIT-01 | link checker blocks private/loopback/metadata/rebinding/redirect-to-private; verdict classes (local http server fixtures) | unit | `npx tsx --test server/linkCheck.test.ts` | Wave 0 |
| EDIT-02 | lint flags "exactly ~$1,200", "guaranteed", clean text passes; storyboard approval leaves claim flag open; critic/Stage5 schema accepts `claimFlags` | unit | `npx tsx --test src/utils/claimLint.test.ts server/provenance/claims.test.ts` | Wave 0 |
| EDIT-03 | grant needs named principal (`APPROVER_REQUIRED` for service); stale revision 409; unacked flag 409 `CLAIM_FLAGS_OPEN`; details record unsourced/acks/links; publish routes 409 when unsigned, stale, or posted package differs; external run also gated | integration (PG) | `npx tsx --test server/provenance/claims.test.ts server/pipelineRoutes.test.ts` | Wave 0 / extend existing |
| EDIT-03 | UI: publish disabled until sign-off, enabled after; edit invalidates | e2e | `npx playwright test e2e/claims.spec.ts` | Wave 0 |
| QA-01 | parse ebur128 summary; rendered master within -14 +/-1 and TP <= -1.5; two-pass guard | unit + render | `npx tsx --test server/fileQa.test.ts`; `test:render` | Wave 0 |
| QA-02 | onset parser on canned stderr; master-onset vs dry-stem within 50 ms on a real render; narration with 0.6 s leading silence fails | unit + render | same | Wave 0 |
| QA-02 | proof: recorder finds digit text at known time on sample scenes; encoded-frame verification passes; a scene list with the number at 6 s fails; a blank-region layout fails verification | render | `test:render` (new `server/fileQa.integration.ts`) | Wave 0 |
| QA-03 | outside-zone detector fails on a synthetic clip with text at y=1300 / x=60, passes on sample; caption line counter returns 1-2; 3-line synthetic clip fails | render | same | Wave 0 |
| QA-04 | flite phone parser; token->phone DP incl. `$1,200`/`6%` case; atempo scaling math; fallback estimator; editor timing save -> `captionRevision` changes -> master stale (chain test) | unit | `npx tsx --test server/captionAlign.test.ts server/provenance/revisions.test.ts` | Wave 0 |
| QA-04 | aligned word starts within +/-60 ms of flite truth after a 1.12 atempo (integration with real flite) | render | `test:render` | Wave 0 |
| QA-05 | all 11 brand font files register with alias; probe widths differ from DejaVu; deliberate missing file fails; `index.html` has no googleapis; CSP has no Google hosts | unit | `npx tsx --test server/brandFonts.test.ts server/securityHeaders.test.ts` | Wave 0 |
| QA-05 | browser serves `/fonts/*.woff2`, `document.fonts.check` true with Google blocked | e2e | `npx playwright test e2e/fonts.spec.ts` | Wave 0 |

### Sampling Rate
- **Per task commit:** quick run for the touched module + `npm run lint`.
- **Per wave merge:** `npm test` (+ `npm run test:render` for QA/alignment/font waves).
- **Phase gate:** `npm run lint && npm test && npm run build && npm run test:render` and `npm run test:e2e` green before `/gsd-verify-work`.

### Wave 0 Gaps
- [ ] `server/fileQa.ts` + `.test.ts` + `server/fileQa.integration.ts` (add to `test:render` script)
- [ ] `server/captionAlign.ts` + test; fixture capturing real `flite -psdur` output (committed text file) so unit tests need no CLI
- [ ] `server/linkCheck.ts` + test (local `http.createServer` fixtures; no real network)
- [ ] `server/provenance/claims.ts` + test; extend `publishGate.test.ts`, `routes.test.ts`, `chain.test.ts`, `revisions.test.ts` (golden-hash regression)
- [ ] `server/brandFonts.ts` + test; `server/securityHeaders.test.ts` (CSP string)
- [ ] `e2e/claims.spec.ts`, `e2e/fonts.spec.ts`
- [ ] CI: add `flite` to the render job apt line and a capability check; Dockerfile apt line
- [ ] Recorded Gemini grounding response fixture (hand-built, multibyte) for parser tests - no live call

## Security Domain

`security_enforcement` is not set in config (treated as enabled).

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | Sign-off requires a named user principal (`approverOf`); shared service token -> `403 APPROVER_REQUIRED` |
| V3 Session Management | inherited | Existing session middleware |
| V4 Access Control | yes | New routes `access: 'editor'` in `ROUTE_POLICY`; all rows scoped by `workspaceId()` |
| V5 Input Validation | yes | `z.strictObject` bodies; citation URL `new URL()` + protocol/length bounds; model flag fields bounded strings; ack reasons bounded |
| V6 Cryptography | yes | `sha256Canonical` for revisions (no custom hashing) |
| V12/V13 Files & API | yes | `execFile` arg arrays only; temp dirs via `resolveConfinedPath`; flite text via file, never argv concatenation of user text into a shell |
| V14 Config | yes | CSP tightened to `'self'` for fonts/styles |

### Known Threat Patterns
| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| SSRF via citation URL (internal hosts, metadata IP, DNS rebinding, redirect to private) | Info disclosure / Elevation | `net.BlockList` + connect-time `lookup` validation, manual redirects re-validated, port/proto limits, no body read, server-side only |
| SSRF/abuse via grounding redirect resolver | Info disclosure | exact-host + path-prefix allow-list, single hop, same validators |
| Model-injected citation or javascript:/data: URL | Spoofing / Tampering | citations only from annotations or editor input; http(s)-only; stored as data, rendered as text/`rel="noopener noreferrer nofollow"` links |
| Claims approval replay / race (approve stale text) | Tampering | revision equality check, `idempotent()` wrapper, ledger append-only |
| Posting unsigned publish copy | Tampering | gate hashes the posted package |
| Link-check as outbound request amplifier | DoS | max 20 URLs, concurrency 4, cache, per-user route rate limits |
| Command injection via narration text into flite/ffmpeg | Tampering | text goes through a confined temp file; args are arrays |
| Font path traversal | Tampering | fixed filename table, not user input |
| XSS from citation title (model-sourced) | XSS | React text rendering only; length bound |

## Sources

### Primary (HIGH confidence)
- Repository code read in this worktree: `server/pipelineService.ts`, `providerClient.ts`, `mediaEngine.ts`, `headlessRenderer.ts`, `headlessAudio.ts`, `src/utils/canvasRenderer.ts`, `server/provenance/{approvals,chain,revisions,publishGate,routes}.ts`, `src/utils/productionRun.ts`, `server/referenceLinks.ts`, `server/db/migrate.ts`, `migrations/0006`, `server/pipelineRoutes.ts`, `server.ts` (CSP), `Dockerfile`, `.github/workflows/ci.yml`.
- `@google/genai` 2.32.0 typings (`node_modules/@google/genai/dist/genai.d.ts`): `GoogleSearch_2`, `URLCitation`, `TextContent.annotations`, `Tool_2`.
- `@napi-rs/canvas` 0.1.100 typings and runtime behaviour (experiments in scratchpad).
- Local experiments (all VERIFIED): two-pass vs single-pass loudnorm, ebur128 summary parse, bandpass onset, signalstats outside-zone values, caption row projection, Proxy layout recorder, `flite -psdur` bit-identity and atempo mapping, `GlobalFonts.registerFromPath` alias behaviour, migrated test DB constraint name.
- npm registry: `@fontsource/*` versions and OFL-1.1.
- https://aistudio.google.com/docs/google-search.md.txt (Interactions google_search, step shapes, billing) [fetched 2026-12-18].
- https://aistudio.google.com/docs/structured-output.md.txt (tools + structured output on Gemini 3/4) [fetched 2026-12-18].
- https://packages.debian.org/bookworm/flite (246 kB, depends libflite1).

### Secondary (MEDIUM confidence)
- https://ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026 (surfaced by search; steps array change).

### Tertiary (LOW confidence)
- Redirect-URL form of grounding sources (A2) and annotations-in-JSON-mode (A1): not confirmed by any source read.

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH - every tool exercised locally; only Docker-image parity (A3/A4) unverified.
- Architecture: HIGH for QA/alignment/fonts (prototyped against this repo's renderer); MEDIUM for claims chain placement (design choice A7).
- Pitfalls: HIGH - most were reproduced (loudness, font weights, onset masking, flite phone mismatch).
- Grounding: MEDIUM-LOW until the Open Question 1 spike.

**Research date:** 2026-12-18
**Valid until:** 2027-01-17 for tooling; the Gemini grounding/Interactions details are fast-moving (re-check after 7 days if planning slips)
