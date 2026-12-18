---
phase: 05-editorial-integrity-measured-file-qa
plan: 02
subsystem: file-qa
tags: [ffmpeg, ebur128, signalstats, loudness, safe-zone, canvas-proxy]
requires: []
provides:
  - server/fileQa.ts measured QA engine (parsers, check builders, FFmpeg runners, measureMaster)
  - server/frameLayout.ts recordTextBoxes text-box recorder
  - QaCheck / QaCheckStatus / MEASURED_QA_SCHEMA / RequalifyResult types
affects: [05-07 render and upload wiring]
tech-stack:
  patterns: [Proxy recorder over 2D context, execFile/spawn arg arrays only, streamed rawvideo decoding]
key-files:
  created:
    - server/fileQa.ts
    - server/fileQa.test.ts
    - server/fileQa.integration.ts
    - server/frameLayout.ts
    - server/frameLayout.test.ts
  modified:
    - src/types/media.ts
    - src/utils/canvasRenderer.ts
    - package.json
key-decisions:
  - "Safe-zone verdict is pixel-based; layout offender names only explain a failure"
  - "studio-render with layout null is Not measured (fails closed), per D-17"
metrics:
  completed: 2026-12-18
  tasks: 3
  files: 8
---

# Phase 5 Plan 02: Measured File QA Engine Summary

Measured QA engine that derives loudness, first-speech onset, safe-zone, caption-line and first-proof verdicts from the rendered file via FFmpeg (ebur128, 1.2-4.5 kHz silencedetect, signalstats crops, streamed gray frames), plus a render-time text-box recorder.

## Commits
- a53e0c1: report types, exported CAPTION_FONT / CAPTION_CHUNK_SIZE, `recordTextBoxes`
- cdf1410: pure parsers and check builders with UI-SPEC wording
- dec1a36: FFmpeg runners, `measureMaster`, synthetic-clip integration tests, `test:render` entry

## Deviations from Plan

**1. [Rule 1 - Consistency] `layout: null` on a studio render is Not measured, not Not assessed.**
The plan text said layout checks are `not_assessed` when `layout` is null, but D-17 and the nonexistent-file behaviour require a studio render with missing measurement to fail closed. Uploads and browser transcodes remain `not_assessed`. Plan 05-07 should always pass the recorded layout for studio renders.

**2. [Design] `proofCheck` input encoding.** `null` means the measurement did not run (Not measured); `'none'` means the layout holds no proof figure (fail).

**3. [Design] Safe-zone offenders cannot cause a failure.** Named offenders and the "first 3, and k more" formatting live in `safeZoneCheck`, which stays pixel-driven (regions, caption out-of-band boxes, line and word counts).

TDD note: tests were written alongside the implementation in the same task; RED-first commits were not split out.

## Verification
- `npm run lint`, `npm test` (914 pass), `npm run build`, `npm run test:render` (23 pass, includes 8 new fileQa integration tests against real FFmpeg): all green.
- Acceptance greps pass; no `exec(` or `shell: true` in `server/fileQa.ts`.

## Known Stubs
None. `measureMaster` is not yet called from render/upload; that is plan 05-07.

## Self-Check: PASSED
Created files and commits a53e0c1, cdf1410, dec1a36 verified present.
