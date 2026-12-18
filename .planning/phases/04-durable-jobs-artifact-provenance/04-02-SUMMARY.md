---
phase: 04-durable-jobs-artifact-provenance
plan: 02
subsystem: provenance
tags: [sha256, revisions, fingerprints, copy, tdd]
requires: []
provides:
  - content-hash revisions for narration, captions, visuals, storyboard, voiceover, master inputs
  - jobFingerprint for duplicate suppression
  - shared provenance contracts and UI copy
affects: [04-03, 04-04, jobs, approvals, UI]
tech-stack:
  added: []
  patterns: [sha256 over canonicalJson of explicit field tuples with version tags]
key-files:
  created:
    - server/provenance/revisions.ts
    - server/provenance/revisions.test.ts
    - src/types/provenance.ts
    - src/utils/provenanceCopy.ts
    - src/utils/provenanceCopy.test.ts
  modified:
    - package.json
key-decisions:
  - "Revisions are SHA-256 over canonicalJson of selected field tuples, each version-tagged"
  - "audioDirection is read from run.stage4 in runRevisions (it is not on stage3)"
requirements-completed: [PROV-01, PROV-02, PROV-03, JOB-04]
duration: 10min
completed: 2026-12-18
---

# Phase 4 Plan 02: Artifact revisions, fingerprints and provenance copy Summary

Deterministic, selective, version-tagged content revisions (narration, captions, visuals, storyboard, voiceover fingerprint, master input) plus job fingerprints, shared provenance contracts and UI-SPEC copy.

## Commits
- test(04-02): add failing revision tests
- feat(04-02): implement artifact revisions and fingerprints
- test(04-02): add failing provenance copy tests
- feat(04-02): provenance contracts and shared copy

## Results
- revisions.test.ts: 13 tests pass; provenanceCopy.test.ts: 4 tests pass; `npm run lint` clean.
- Only targeted gates were run (plan scope); the full `npm test`, build and render tests were not run.

## Deviations from Plan
**[Rule 3 - Blocking] `npm test` glob omitted `server/provenance/`.** Added `server/provenance/*.test.ts` to the `test` script in package.json so CI picks up the new tests.

Otherwise the plan was executed as written. The worktree base was reset to 67175d5 per the branch check.

## Known Stubs
None.

## Self-Check: PASSED
