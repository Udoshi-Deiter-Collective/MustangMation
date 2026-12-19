---
phase: 05-editorial-integrity-measured-file-qa
plan: 18
subsystem: ui
tags: [captions, word-timing, stage4, qa-04]
requires: [05-13, 05-15]
provides:
  - Pure caption timing edit model (nudge, set, reset, validate, group, dirty, source label)
  - WordTimingEditor disclosure in Stage 4 (4A section)
key-files:
  created: [src/utils/captionTimingEdit.ts, src/utils/captionTimingEdit.test.ts, src/components/WordTimingEditor.tsx]
  modified: [src/components/Stage4VideoProducer.tsx]
requirements-completed: [QA-04]
completed: 2026-12-18
---

# Phase 5 Plan 18: Word Timing Editor Summary

Collapsed-by-default "Caption word timings" editor in Stage 4 with 0.05 s / 0.25 s (Shift) nudges, typed start/end, inline validation mirroring the server, preview canvas, per-word and full reset, and a save that tells the editor the master needs a new render.

## Commits
- 75eca72: pure edit model + 9 tests
- Task 2 commit: WordTimingEditor and Stage 4 placement

## Decisions
- Preview plays the master's own audio; with no master it is silent captions only, with the helper text from the plan.
- Client overlap rule is the stricter UI-SPEC one (start >= previous start and >= previous end - 0.01).
- Placed at the end of the 4A voiceover section, shown only when a storyboard exists.
- "Reset all" is enabled only when edits are currently stored (source is editor).

## Deviations
None beyond the plan's noted preview-audio deviation. No component-level tests were added (the project has no DOM test harness); pure logic is tested.

## Verification
npm run lint clean; npm test 1081/1081 pass; npm run build succeeds.

## Self-Check: PASSED
