---
phase: 04-durable-jobs-artifact-provenance
plan: 09
subsystem: provenance
tags: [approvals, chain, stale-narration, routes]
requires: [04-02, 04-05]
provides:
  - server/provenance/approvals.ts (grantApproval, latestApprovals)
  - server/provenance/chain.ts (computeProvenance, narrationCheck, isStoryboardApproved, currentVoiceoverSettings, currentMasterInputs, voiceoverApprovalRevision, masterApprovalRevision)
  - GET /api/topics/:topicId/provenance, POST /api/topics/:topicId/approvals
affects: [04-10, 04-11, 04-12]
key-files:
  created: [server/provenance/approvals.ts, server/provenance/chain.ts, server/provenance/routes.ts, "+ tests"]
  modified: [server/registerRoutes.ts, server/auth/routePolicy.ts, server/provenance/adoption.ts]
key-decisions:
  - "An approval stands only while every upstream stage stands (chain order); downstream nodes show 'waiting' with waitingOn = earliest unapproved upstream stage"
  - "Blocked is checked before stale in POST approvals so a missing artifact yields APPROVAL_BLOCKED, not a revision mismatch"
  - "Master caption provider for the currency check comes from the master's own details, then run.stage4.masterRender, so a render-time choice never makes a master stale"
requirements-completed: [PROV-01, PROV-02, PROV-03]
completed: 2026-12-18
---

# Phase 4 Plan 09: Approvals, chain and provenance routes Summary

Append-only approvals plus a computed storyboard -> voiceover -> master chain with machine-readable re-approval reasons, per-scene stale-narration detection, and the two HTTP routes.

## Commits
- 53e3aba feat(04-09): approval records and provenance chain computation
- feat(04-09): provenance and approval routes (HEAD)

## Legacy voiceover handling
`narrationCheck` never looks at the voiceover fingerprint. It compares `details.sceneNarration` (the per-scene baseline recorded at adoption or at TTS time) with the current scenes, so an adopted legacy voiceover is stale only when narration text changed afterwards, not because of defaulted provider fields. A legacy voiceover with no baseline is treated as current; a non-legacy one with no baseline is treated as fully stale. Master currency uses the stored voiceover fingerprint as-is, so it is also unaffected.

## Deviations from Plan
**[Rule 1 - Bug] adoption.ts re-inserted the migrated storyboard approval on every call** for approved topics that have no media (no version rows to mark them adopted). Since computeProvenance adopts lazily, every GET would have added a row. Guarded with `where not exists (approvals for topic)`.

**[Design] Master reason `storyboard_changed`** is only reported as a last resort: the full storyboard revision also moves on caption/narration/visual edits, which would have made a caption-only edit report two reasons.

**[Design] Voiceover `canApprove` is false with "Regenerate the voiceover first."** while narration is stale, so a stale WAV can never be approved against the new narration revision.

## Notes
- Storyboard approval writes `stage3.verificationStatus='approved'` first, then the approval row; a failure between them leaves a legacy-style approved status (still gated by the chain), not a lost approval.
- Migrated approvals report `legacy: true` with label "Approved before approvals were tracked".
- `npm run lint`, `npm test` (724 pass), `npm run build` green. `test:render` not run.

## Known Stubs
None.

## Self-Check: PASSED
