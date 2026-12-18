---
phase: 05-editorial-integrity-measured-file-qa
plan: 03
subsystem: render-media
tags: [fonts, csp, loudnorm, ffmpeg, napi-rs-canvas]
requires: []
provides:
  - "Self-hosted OFL fonts in public/fonts (15 woff2 + 4 licences)"
  - "registerBrandFonts with load proof (server/brandFonts.ts)"
  - "PRODUCTION_CSP constant without Google font hosts"
  - "ensureBrandFonts browser preload (src/utils/fonts.ts)"
  - "Two-pass linear loudnorm (-14 LUFS) and leadTrimSec in NarrationTiming"
affects: [render, audio, security-headers]
tech-stack:
  added: []
  patterns: ["alias-registered fonts with width probe vs fallback", "parse-to-number then toFixed(2) for filter values"]
key-files:
  created: [server/brandFonts.ts, server/brandFonts.test.ts, server/securityHeaders.ts, server/securityHeaders.test.ts, src/utils/fonts.ts, public/fonts/README.md]
  modified: [server.ts, index.html, src/index.css, server/headlessAudio.ts, server/headlessAudio.integration.ts]
decisions:
  - "Loudness test uses realistic multi-scene narration; a one-word scene cannot reach -14 LUFS under the -1.5 dBTP ceiling"
metrics:
  tasks: 3
  completed: 2026-12-18
requirements: [QA-01, QA-02, QA-05]
---

# Phase 5 Plan 03: Fonts, CSP and loudness Summary

Brand fonts are bundled and provably loaded headlessly, the CSP no longer permits Google font hosts, and studio masters are normalised with two-pass linear loudnorm to -14 LUFS with saved-voiceover lead silence trimmed.

## Commits
- 5490865 feat(05-03): bundle OFL brand fonts and register them headlessly with a load proof
- Task 2: self-host fonts in the browser and drop Google hosts from the CSP
- Task 3: two-pass linear loudnorm and saved-voiceover lead trim

## Deviations from Plan

1. **[Rule 1 - Test fixture]** The plan's "no leading silence" case used flite speech, which has its own ~0.2 s lead (trim 0.12 s). The fixture is now a sine tone, which starts at sample 0. The trim logic is unchanged.
2. **[Rule 1 - Test fixture]** The -14 LUFS test uses three scenes of realistic narration instead of the one-word `Narration.` scene. With a near-silent mix (-28.9 LUFS, peak -4.6 dBTP) linear mode is impossible under the -1.5 dBTP ceiling and ffmpeg falls back to dynamic mode (about -18.9 LUFS).
3. Inter was pinned to the latest published version (5.3.2), since the plan gave no version.

## Notes for downstream plans
- A very quiet mix (no or minimal narration) will not reach -14 LUFS in linear mode; the QA gate (QA-01) should treat this as a real finding, not a bug.
- `leadTrimSec` is exposed on `narrationTiming`; caption timing (a later plan) must subtract it for saved voiceovers.
- `ensureBrandFonts` and `registerBrandFonts` are not yet called by renderers; wiring is in plan 05-15 per the plan.
- Dockerfile already copies `public/` into the runtime image.

## Verification
`npm run lint` clean; `npm test` 904/904; `npm run build` OK (dist/fonts has 15 woff2); `npm run test:render` 19/19.

## Self-Check: PASSED
