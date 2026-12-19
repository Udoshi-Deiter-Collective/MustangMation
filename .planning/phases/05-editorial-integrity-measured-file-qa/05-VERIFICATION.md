---
phase: 05-editorial-integrity-measured-file-qa
verified: 2026-12-19T00:15:00Z
status: human_needed
score: 5/5 roadmap success criteria verified (code level); 4 items need human/operator verification
overrides_applied: 0
human_verification:
  - test: "Run a real grounded Stage 2 research call (operator spike) with STAGE2_GROUNDING_ENABLED"
    expected: "Each stat gets real grounding-derived http(s) citations with title and date; the parser (server/groundingMap.ts) maps the live response shape, not only the synthetic fixture"
    why_human: "Grounding parser is tested against a synthetic fixture only; the live call spends credits and is documented as an operator spike"
  - test: "On a host with flite installed, run the caption alignment integration test and a studio render, then open the word-timing editor"
    expected: "Source reports flite alignment (not estimated), word start/end within tolerance, nudge edits save and make the master stale"
    why_human: "flite is absent on this host, so the integration test is skipped here; CI installs it"
  - test: "Render a real master on the deploy host and inspect Stage 4 QA, then publish"
    expected: "Measured LUFS within -14 +/-1, speech onset <=0.33 s, proof <5.0 s, safe-zone and caption checks show measured values; Re-run QA clears a pre-Phase-5 master; publish buttons enabled only after claims sign-off"
    why_human: "Visual UI behaviour and a real-file end-to-end pass; the Playwright run was done by the 05-19 executor, not re-run here"
  - test: "Open the app in a browser and confirm rendered text uses JetBrains Mono, Bricolage Grotesque and DM Sans, with no external font requests"
    expected: "Fonts load from /fonts/*.woff2; CSP-compliant"
    why_human: "Visual check (static checks below pass)"
---

# Phase 5: Editorial Integrity & Measured File QA Verification Report

**Phase Goal:** A master cannot be published on unverified claims, and QA verdicts come from measuring the actual file.
**Verified:** 2026-12-19
**Status:** human_needed
**Re-verification:** No, initial verification

## Goal Achievement

### Observable Truths (ROADMAP success criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Stage 2 shows source citations per stat; critic flags absolute/over-precise claims | VERIFIED (live grounding unverified) | `server/claimSources.ts`, `server/groundingMap.ts`, `ResearchStat.citations` hashed in `claimParts`; `src/utils/claimLint.ts` lint + model `claimFlags` merged in `evaluateClaims`; `STAGE2_GROUNDING_ENABLED` in `pipelineService.ts` |
| 2 | Publish stays disabled until editor signs off research and claims | VERIFIED | Server: `assertMasterPublishable` (`server/provenance/publishGate.ts`) called on both `/api/publish/all` and `/api/publish/:platform` (`pipelineRoutes.ts` 750, 775) with `postedPackage`; throws `CLAIMS_NOT_APPROVED` / `CLAIMS_NOT_CURRENT`. Client: `claimsStateOf`/`canRecordPublication` wired in `App.tsx` and `Stage4VideoProducer.tsx` |
| 3 | File QA measures LUFS vs -14, speech <=0.33 s, proof <5.0 s, safe zones from the rendered file | VERIFIED | `server/fileQa.ts` constants and checks (loudness, speech, proof, safe-zone, fonts); `headlessRenderer.ts` calls `measureMaster` on the encoded file; `notMeasuredCheck` fails a studio render; `mediaEngine.ts` `passedAllHardChecks` excludes `not_measured`/fail |
| 4 | Captions align at word level; editor can correct timings | VERIFIED (flite path not run here) | `server/captionAlign.ts` (flite with `estimated` fallback), `captionTimings.ts`, `mediaQaRoutes.ts` edit routes; edited timings enter `captionRevision` |
| 5 | Headless masters and browser preview use bundled brand fonts | VERIFIED | `public/fonts/*.woff2` (JetBrains Mono, Bricolage Grotesque, DM Sans + OFL licences), `@font-face` in `src/index.css`, `server/brandFonts.ts` registers them for the renderer (`headlessRenderer.ts:279`); no Google Fonts URLs anywhere; fonts check in `fileQa.ts` |

**Score:** 5/5

### Locked decisions spot-check

| Decision | Status | Evidence |
|----------|--------|----------|
| D-06/D-16 single gate extended, server-enforced on posted package | HONORED | Only `assertMasterPublishable`; external runs not exempted; `claimsRevision(run, {postedPackage})` |
| D-08 flags fixed or acknowledged; claim flags not auto-resolved by storyboard approval | HONORED | Sign-off route rejects with `CLAIM_FLAGS_OPEN`; storyboard branch comment and code resolve only critic flags, claim flags live in `stage3.claimFlags` |
| D-05 legacy MCP token cannot sign off | HONORED by shared approval route (`principal` required); not re-tested |
| D-07 revision covers stats+citations, script, labels, publish copy | HONORED (`claimParts`) |
| D-03/D-04 unsourced warns; link check info-only, server-side | HONORED (`unsourcedStats` recorded; `checker.check` failure caught and logged) |
| D-13/D-17 failed measured check blocks; layout checks "Not assessed" on uploads | HONORED (`fileQa.ts:193`, `notMeasuredCheck`) |
| D-18 legacy masters fail closed until Re-run QA | HONORED (`qaSchema !== MEASURED_QA_SCHEMA` -> `MASTER_QA_NOT_MEASURED`; Re-run QA route in `mediaQaRoutes.ts`, no render/provider) |
| D-19 two-pass linear loudnorm | HONORED (`headlessAudio.ts:245-262`) |
| Existing revision hashes unchanged | HONORED: `captionRevision` adds `timings` key only when edited words exist (diff reviewed) |
| No duplicate paid calls | HONORED by design: Re-run QA and publish gate make no provider calls; idempotency wrappers on new POST routes; not exercised with live providers |
| D-21 estimated labelling for paid narration | HONORED in `captionAlign.ts` (`source: 'estimated'`) |

### Requirements Coverage

All eight IDs appear in PLAN frontmatter and are mapped to Phase 5 in REQUIREMENTS.md; none orphaned.

| Requirement | Status | Evidence |
|-------------|--------|----------|
| EDIT-01 | SATISFIED (live grounding pending spike) | claimSources, groundingMap, citations on stats |
| EDIT-02 | SATISFIED | claimLint + model flags, Stage 5 flags in `evaluateClaims` |
| EDIT-03 | SATISFIED | claims approval stage + server publish gate |
| QA-01 | SATISFIED | loudness check + two-pass normalisation |
| QA-02 | SATISFIED | speech onset and proof checks |
| QA-03 | SATISFIED | safe-zone/frame layout measurement (`frameLayout.ts`) |
| QA-04 | SATISFIED (flite integration skipped locally) | captionAlign + timing editor routes |
| QA-05 | SATISFIED | bundled fonts, `brandFonts.ts`, CSS |

### Behavioral Spot-Checks

| Check | Result |
|-------|--------|
| `npm run lint` (tsc) | PASS |
| `npm test` | 1080/1081 pass; 1 failure `server/auth/audit.test.ts` "listAudit paginates, filters and validates" (line 70, `group: 'operator'` with today's UTC date returned 0). This is a Phase 3 file, untouched by Phase 5 (only `routePolicy.ts` changed in `server/auth`). It ran at 00:08 UTC just after UTC midnight, so it looks like a date-boundary flake; worth a look, not a Phase 5 gap |
| Playwright / test:render / build | Not re-run; relied on the 05-19 executor's reported results |

### Anti-Patterns / Notes

- Info: 05-03 SUMMARY notes loudnorm linear mode is impossible for near-silent mixes (falls back to dynamic, about -18.9 LUFS). Such a master would correctly fail the measured loudness check rather than pass.
- Info: grounding fixture is synthetic by design; spike documented in the HANDOFF runbook.
- No blocker stubs found in the verified paths.

### Gaps Summary

No blocking gaps. All success criteria and locked decisions checked are implemented and wired at code level. Status is human_needed because live grounding, flite alignment, a real render plus UI walkthrough, and a visual font check cannot be confirmed from this host. The one failing unit test is an unrelated Phase 3 date-boundary issue.

---

_Verified: 2026-12-19_
_Verifier: Claude (gsd-verifier)_
