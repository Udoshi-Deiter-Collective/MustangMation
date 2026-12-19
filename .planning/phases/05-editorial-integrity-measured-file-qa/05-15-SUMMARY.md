---
phase: 05-editorial-integrity-measured-file-qa
plan: 15
subsystem: ui
tags: [file-qa, react, fonts, e2e]
requires: [05-07, 05-12]
provides:
  - FileQaReport component with free Re-run QA
  - fileQaView helpers (groupChecks, qaSummary, qaAnnouncement, needsRequalify, resultLabel)
  - Font-ready canvas previews in Stage 3, Stage 4 and Catalogue
key-files:
  created: [src/utils/fileQaView.ts, src/utils/fileQaView.test.ts, src/components/FileQaReport.tsx]
  modified: [src/components/Stage4VideoProducer.tsx, src/components/Stage3Animator.tsx, src/components/VideoCatalogue.tsx, e2e/acceptance.spec.ts]
decisions:
  - Single responsive table (not duplicated desktop/mobile markup) so each check renders exactly one data-testid="file-check" row.
  - Stage 4 preview waits on ensureBrandFonts via a fontsReady state; export capture also awaits it.
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 15: File QA report and font-ready previews Summary

Stage 4 now renders measured and format checks in an accessible File QA table (measured value, target, result, fix-it detail) with a no-cost Re-run QA for legacy or unmeasured masters, and previews wait for bundled brand fonts.

## Tasks
1. 1b83f36 - fileQaView helpers + tests, FileQaReport (no override control; live status/alert regions; uploaded-file layout rows show Not assessed).
2. 00eb807 - Stage 4 uses FileQaReport for external and studio masters; notice now "Master passed every file check"; claimsState passed to canRecordPublication/publicationBlockers (wires 05-12); Stage 3/4/Catalogue await ensureBrandFonts; Stage 4 shows the one-time font warning; acceptance e2e expects 11 checks and the five measured ids.

## Deviations from Plan
- The warning copy omits "Reference {id}": no error id exists for a client font failure.
- The per-check "Reference {id}" is not rendered separately because QaCheck carries no reference field; any reference is already in `detail`.
- Playwright acceptance was not run: this host has no flite (needed for the render). The spec is updated and typechecks; CI e2e job covers it.

## Verification
- npm run lint: pass
- npm test: 1058/1058 pass
- npm run build: pass

## Self-Check: PASSED
