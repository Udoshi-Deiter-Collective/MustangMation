---
phase: 04-durable-jobs-artifact-provenance
plan: 05
subsystem: provenance
tags: [artifacts, versions, adoption, postgres]
requires: [04-01, 04-02]
provides:
  - server/provenance/artifacts.ts versioned artifact store
  - server/provenance/adoption.ts one-time and lazy legacy adoption
affects: [04-09, 04-10, retention]
key-files:
  created:
    - server/provenance/artifacts.ts
    - server/provenance/artifacts.test.ts
    - server/provenance/adoption.ts
    - server/provenance/adoption.test.ts
key-decisions:
  - "reserveVersion uses a savepoint per attempt when called inside a transaction, so a 23505 race retry does not poison the caller's transaction"
  - "Adopted voiceover fingerprint uses ttsProvider, audioDirection.voiceName/voicePersona and null model (legacy runs did not record the model or ElevenLabs voice id)"
  - "Adoption takes WRITER_LOCK after the adoption try-lock so its workspace snapshot is consistent"
requirements-completed: [PROV-01, JOB-07]
completed: 2026-12-18
---

# Phase 4 Plan 05: Artifact versions and legacy adoption Summary

Numbered artifact versions (reserve, complete, activate with in-transaction supersede, fail, cancel, list, publish stamp, imported masters, views) plus a one-time adoption that turns pre-Phase-4 media into legacy version 1 with current-run baselines, resume-only clip jobs and migrated storyboard approvals, without touching any file.

## Commits
- 678c1d6 feat(04-05): artifact version store
- feat(04-05): legacy artifact adoption

## Verification
- artifacts.test.ts (4) and adoption.test.ts (5) pass on real PostgreSQL; artifacts tests run 3 times consecutively including the concurrent-reserve case.
- `npm run lint`, `npm test` (673 pass, 0 fail) and `npm run build` green. `npm run test:render` not run (not in scope).
- adoption.ts contains no rename/unlink/rm calls.

## Deviations from Plan
- Worktree was reset to base 9496057 per the branch check (no prior commits).
- `toRecord` is exported from artifacts.ts (not in the planned export list) for reuse by later plans.

## Known Stubs
None.

## Self-Check: PASSED
