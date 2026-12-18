---
phase: 05-editorial-integrity-measured-file-qa
plan: 16
subsystem: stage2-ui
tags: [citations, editor, stage2]
requires: [05-01]
provides:
  - citations.ts pure add/replace/remove/validate helpers
  - CitationEditor component
  - Stage2ScriptWriter onUpdateResearchStats prop
affects: [05-17]
key-files:
  created: [src/utils/citations.ts, src/utils/citations.test.ts, src/components/CitationEditor.tsx]
  modified: [src/components/Stage2ScriptWriter.tsx]
decisions:
  - "Editor read-only when onUpdateResearchStats is absent; App wiring is 05-17"
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 16: Per-stat citation editor Summary

Editors can see, add, replace and remove per-stat sources in Stage 2. Validation reuses `citationSchema` with UI-SPEC copy and a 2,000-char limit. Every editor action sets origin 'editor' and the session display name. Citation edits go through `onUpdateResearchStats`, never `onUpdateScript`.

## Commits
- dead1c5: citation logic + 8 tests
- 2d3fc7a: CitationEditor and Stage 2 integration

## Deviations from Plan
CitationEditor takes optional `onChange` and `byLabel` props (plan signature had a required onChange) so Stage 2 can render it read-only. The `index` prop is accepted but unused. The save-failure toast ("Could not save the source...") is not wired because saving is local; 05-17 can surface server errors.

## Verification
`npm run lint` clean, `npm test` 964 pass / 0 fail, `npm run build` ok.

## Known Stubs
None. Until 05-17 passes `onUpdateResearchStats`, the editor is read-only in the app.

## Self-Check: PASSED
