---
phase: 05-editorial-integrity-measured-file-qa
verified: 2026-12-18T20:05:00Z
status: human_needed
score: 5/5 roadmap success criteria verified (code level); 8 items need human/operator verification
overrides_applied: 0
re_verification:
  previous_status: human_needed
  previous_score: 5/5
  gaps_closed:
    - "CR-01: speech-onset check passed on any studio master (music bed defeated silencedetect); now measured from the 3-6 kHz band"
    - "CR-02: proof-figure check passed on decorative digit text; now only renderer-tagged 'proof' boxes count"
    - "Publish gate trusted client-writable run.origin / stage4.masterRender.report"
    - "Claims sign-off stayed current with open flags; relatedVideoLink was unhashed"
  gaps_remaining: []
  regressions: []
human_verification:
  - test: "Run a real grounded Stage 2 research call (operator spike) with STAGE2_GROUNDING_ENABLED"
    expected: "Each stat gets real grounding-derived http(s) citations with title and date; the parser (server/groundingMap.ts) maps the live response shape, not only the synthetic fixture"
    why_human: "Grounding parser is tested against a synthetic fixture only; the live call spends credits and is documented as an operator spike"
  - test: "On a host with flite installed, run the caption alignment integration test and a studio render, then open the word-timing editor"
    expected: "Source reports flite alignment (not estimated), word start/end within tolerance, nudge edits save and make the master stale"
    why_human: "flite is absent on this host (test:render 35 pass / 1 skip); CI installs it"
  - test: "Render a real master on the deploy host and inspect Stage 4 QA, then publish"
    expected: "Measured LUFS within -14 +/-1, speech onset <=0.33 s, proof <5.0 s, safe-zone and caption checks show measured values; Re-run QA clears a pre-Phase-5 master; publish buttons enabled only after claims sign-off"
    why_human: "Visual UI behaviour and a real-file end-to-end pass"
  - test: "Open the app in a browser and confirm rendered text uses JetBrains Mono, Bricolage Grotesque and DM Sans, with no external font requests"
    expected: "Fonts load from /fonts/*.woff2; CSP-compliant"
    why_human: "Visual check (static checks pass)"
  - test: "Speech-onset thresholds on a real paid-voice master (ElevenLabs) with the studio music bed"
    expected: "A master whose narration starts at <=0.33 s measures within about 0.05 s of the true onset and passes; one starting at 1.5 s fails; a quiet or breathy voice is not reported 'Not measured'"
    why_human: "The 3-6 kHz detector (12 dB band, 8-window run, pluck-decay rejection) was calibrated only on flite narration over 35 masters; paid-voice spectra are untested. A miss fails closed (Not measured counts as a fail), so the risk is false blocks, not false passes"
  - test: "After deploy, open an existing topic that was previously signed off on claims"
    expected: "Claims show 'needs re-sign-off' once for every topic (CLAIMS_REVISION_TAG claims-1 to claims-2); an editor re-signs and publish unlocks. Where only flags changed, the chain node reads 'Claim content changed' with empty parts, with the blockedReason naming the open flags"
    why_human: "Deliberate one-time staleness of all sign-offs; confirm the copy is acceptable and the re-sign-off flow is smooth"
  - test: "Edit caption word timings on a topic whose voiceover has not been saved (regenerable paid take)"
    expected: "PUT returns 409 TIMINGS_NOT_REPRODUCIBLE with 'Save a voiceover first...'; the editor sees a readable message"
    why_human: "The client shows it through the generic error toast; UX not decided"
  - test: "Trust-boundary and client-state walkthrough: flip run.origin to external on a studio topic via sync, then attempt publish; edit citations concurrently; sign off while the sync queue is draining"
    expected: "Publish still requires current master and measured QA; citation edits bind to identity; sign-off is disabled until the sync queue drains"
    why_human: "Review-fix reports flag gate trust logic (P1 WR-01/WR-03) and client state handling (P3 WR-01/02/04/05) for human confirmation; unit-tested but not exercised end to end here"
---

# Phase 5: Editorial Integrity & Measured File QA Verification Report

**Phase Goal:** A master cannot be published on unverified claims, and QA verdicts come from measuring the actual file.
**Verified:** 2026-12-18
**Status:** human_needed
**Re-verification:** Yes, after the 23 code-review fixes (HEAD 9da5bd1)

## Goal Achievement

### Observable Truths (ROADMAP success criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Stage 2 shows source citations per stat; critic flags absolute/over-precise claims | VERIFIED (live grounding unverified) | `claimSources.ts`, `groundingMap.ts`, citations hashed in `claimParts`; `claimLint.ts` plus model flags in `evaluateClaims`. `relatedVideoLink` now linted (`claimLint.ts:65`), readable by Stage 5 flags (`claimSources.ts:193`) and named in the Stage 5 prompt. MCP `save_storyboard` carries claim flags forward |
| 2 | Publish stays disabled until editor signs off research and claims | VERIFIED | `assertMasterPublishable` on both publish routes. Re-read in full: `claimsApprovalCurrent` (`claims.ts:112`) requires matching revision, zero open flags, and every acknowledged flag recorded in the approval's own acknowledgements; used by the gate (`CLAIMS_NOT_CURRENT` with flag-specific copy), the approval chain (`chain.ts:200`) and claims review. `CLAIMS_REVISION_TAG = 'claims-2'` and `relatedVideoLink` is in the hashed package part (`claims.ts:42`); gate compares against `claimsRevision(run, {postedPackage})`. Sign-off route refuses on legacy token, stale revision and open flags before any outbound link fetch |
| 3 | File QA measures LUFS vs -14, speech <=0.33 s, proof <5.0 s, safe zones from the rendered file | VERIFIED (onset thresholds pending paid-voice check) | See CR-01/CR-02 below. Loudness via ebur128 on the file; safe-zone via decoded-frame luma plus caption pixel runs; `notMeasuredCheck` fails closed |
| 4 | Captions align at word level; editor can correct timings | VERIFIED (flite path not run here) | `captionAlign.ts` with `estimated` fallback, now bounded (3000 phones / 750 tokens); edits applied only for a reproducible take (409 `TIMINGS_NOT_REPRODUCIBLE` otherwise); Re-run QA redraws the words the render recorded |
| 5 | Headless masters and browser preview use bundled brand fonts | VERIFIED | `public/fonts/*.woff2`, `@font-face`, `brandFonts.ts`; fonts check uses the render's recorded `fontStatus`, not the current host (WR-03) |

**Score:** 5/5

### Previously missed critical gaps, re-checked in the code

**CR-01 speech onset: CLOSED, now measured from the file.**
`silencedetect` is gone from `server/fileQa.ts`. `measureSpeechOnset` (line 438) decodes the master with `highpass=f=3000,lowpass=f=6000` to 16 kHz PCM, and `speechOnsetFromLevels` (line 118) works on 10 ms RMS windows. A window is voiced within 12 dB of the file's 95th-percentile level. The onset is the first window that starts a run of at least 5 voiced windows out of 8, and the run is rejected if its peak decays like a struck note (`decaysLikeStruckNote`, which also fails closed near EOF). Every unmeasurable path (fewer than 8 windows, non-finite level, reference below -60 dB, bed only) returns `null`. `speechOnsetCheck` turns `null` into `notMeasuredCheck`, which counts as a fail, so there is no passing 0. The fix reports integration tests on real studio-bed masters: narration at 1.5 s fails (about 1.72 s), narration from 0 passes (about 0.22 s), bed only gives Not measured. The unit tests passed in this session's `npm test` run, 1123 of 1123.
Residual: calibration used flite narration only (human item 5).

**CR-02 proof figure: CLOSED.**
`findFirstProof` (`fileQa.ts:178`) counts only boxes with `role === 'proof'` and alpha at or above `PROOF_MIN_ALPHA` that contain a digit. The renderer tags draws through `withTextRole`/`fillProof` (`canvasRenderer.ts:17,60`, used for value, compareValue, unit, annotations, penalty and loop amounts). Captions get `role: 'caption'`, and untagged draws default to `'label'` in `frameLayout.ts:63`, so "SCENE 01" and headlines can never qualify. The luma check on the decoded frame is unchanged. The fix reports tests through the real renderer: a storyboard with no stat gives `null`, and a full render gives `bin-proof` fail "None found".

**Publish gate no longer trusts client-writable fields: CLOSED.**
In `publishGate.ts`, upload status comes from the version row (`isUploadedVersion`: `details.source ?? provider`). `passedAllHardChecks` and `qaSchema` are read only from `active.details`. `run.origin` and `run.stage4.masterRender` appear only in `runClaimsUpload`, which picks the wording of a refusal (`MASTER_NOT_RECORDED` vs `MASTER_NOT_CURRENT`) and never admits a file. Studio masters always pass through `computeProvenance().masterCurrent`, so flipping `origin` cannot skip staleness. The gate runs `adoptTopicIfNeeded` first, so a pre-Phase-4 file gets a version row and is then refused as `MASTER_QA_NOT_MEASURED` until Re-run QA. Re-run QA's `sourceOf` (`mediaQaRoutes.ts:154`) is now row-only, and an unknown provider counts as `studio-render`, which is the stricter reading. One note: `adoption.ts` still derives a legacy master's provider from `masterRender.source`. This is the one-time upgrade path and it stays fail-closed, because no `qaSchema` is adopted.

**Claims current only while no flags are open: CLOSED** (see `claimsApprovalCurrent` above). **`relatedVideoLink` in the claims hash: CLOSED.**

### Locked decisions spot-check (re-checked)

| Decision | Status | Evidence |
|----------|--------|----------|
| D-06/D-16 single gate, server-enforced on posted package | HONORED | Only `assertMasterPublishable`; uploads are not exempted from claims or measured QA |
| D-08 flags fixed or acknowledged | HONORED, strengthened | Acknowledgements must be recorded in the approval itself; pruned to live flags under the run lock; 100-key cap guarded (`TOO_MANY_ACKNOWLEDGEMENTS`) |
| D-05 legacy token cannot sign off | HONORED | `approverOf` now runs before any I/O |
| D-07 revision covers stats, citations, script, labels, publish copy | HONORED | Now also the YouTube related-video line |
| D-13/D-17 failed measured check blocks; uploads show layout checks "Not assessed" | HONORED | Unchanged |
| D-18 legacy masters fail closed until Re-run QA | HONORED | Now reachable through adoption, and the QA schema is never copied |
| D-19 two-pass loudnorm | HONORED | Unchanged |
| No duplicate paid calls | HONORED | Re-run QA and the gate make no provider calls; baseline work is deduplicated, capped (2 concurrent) and abortable |
| Cancellation | IMPROVED | A cancel during `qa_checks` throws `AbortError` and the version is cancelled, not recorded as QA-failed |

### Requirements Coverage

| Requirement | Status | Evidence |
|-------------|--------|----------|
| EDIT-01 | SATISFIED (live grounding pending spike) | citations on stats; duplicate URLs rejected; identity-keyed edits |
| EDIT-02 | SATISFIED | lint plus model flags, now including `relatedVideoLink` |
| EDIT-03 | SATISFIED | claims approval and server gate; stale on open flags |
| QA-01 | SATISFIED | ebur128 on the file plus two-pass normalisation |
| QA-02 | SATISFIED (onset thresholds pending paid-voice check) | band-limited onset and tagged-proof checks; both fail closed |
| QA-03 | SATISFIED | frame layout plus decoded-frame luma |
| QA-04 | SATISFIED (flite integration skipped locally) | alignment bounded and editable |
| QA-05 | SATISFIED | bundled fonts and recorded font status |

No orphaned requirement IDs.

### Behavioral Spot-Checks

| Check | Result |
|-------|--------|
| `npm test` (run in this session, which exercised the targeted fileQa, publishGate and claims tests along with the rest) | PASS 1123/1123, 0 fail |
| Previously failing `server/auth/audit.test.ts` | Now passes; "today" comes from the DB session date (4f4a18e) |
| lint, build, `test:render` (35 pass / 1 skip), `test:e2e` (39/39) | Not re-run, per instruction; all reported green on this HEAD |

### Regressions

None found. Items touched since the last verification (gate, claims, fileQa, frame layout, caption routes) were re-read and are consistent with the earlier verdicts. The only behavioural change that is user visible is deliberate: every claims sign-off goes stale once (`claims-2`), and caption-timing edits against an unsaved paid voice take are now refused (409).

### Anti-Patterns / Notes

- Info: the loudnorm linear-mode fallback for near-silent mixes (about -18.9 LUFS) still correctly fails the loudness check.
- Info: the reviewer's suggested cross-check of the onset against the render-time `placement.voicedStartSec` was not added.
- Info: when only flags change, the chain node's reason reads `claim content changed` with empty `parts`. This is cosmetic, and `blockedReason` carries the real cause.
- No blocker stubs found.

### Gaps Summary

No blocking gaps. Both critical findings are genuinely closed: the onset and proof verdicts now derive from the master file and the renderer's role tags, and both fail closed when they cannot measure. The publish gate relies only on server-written version rows. The status stays human_needed, for the live-credit, flite, paid-voice, deploy-time and UI items listed in the frontmatter.

---

_Verified: 2026-12-18 (re-verification)_
_Verifier: Claude (gsd-verifier)_
