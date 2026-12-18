---
phase: 05-editorial-integrity-measured-file-qa
plan: 06
subsystem: provenance
tags: [approvals, claims, migration, revisions]
requires: [05-01]
provides:
  - "'claims' approval stage (migration 0008)"
  - "server/provenance/claims.ts: claimsRevision, claimParts, claimsHaveContent, evaluateClaims"
  - "Claims node in computeProvenance chain (display order storyboard, voiceover, claims, master)"
affects: [05-09]
key-files:
  created:
    - server/db/migrations/0008_claims_approval_stage.sql
    - server/provenance/claims.ts
    - server/provenance/claims.test.ts
  modified:
    - src/types/provenance.ts
    - server/provenance/chain.ts
    - server/provenance/chain.test.ts
    - server/provenance/routes.ts
    - server/provenance/routes.test.ts
    - src/utils/provenanceApi.ts
    - src/utils/provenanceView.ts
    - src/utils/provenanceCopy.ts
    - src/utils/provenanceCopy.test.ts
    - server/db/migrate.test.ts
decisions:
  - "claims appended last to APPROVAL_STAGES (ledger order) and placed between voiceover and master only via APPROVAL_DISPLAY_ORDER"
  - "approvals POST body enum stays storyboard/voiceover/master; claims returns 400 until 05-09"
  - "Model-sourced flags (critic/package) can be 'fixed'; lint flags never are (they vanish when text changes)"
metrics:
  tasks: 3
  completed: 2026-12-18
---

# Phase 5 Plan 06: Claims approval stage Summary

Claims join the existing approval ledger: migration 0008 widens the stage CHECK, `claims-1` revisions hash only claim-bearing content (stats, citations, script/narration, on-screen labels, publish copy), and the chain gains an independent Claims node gated on content and open flags.

## Commits
- c8e139b: migration 0008, stage tuple, type ripple, route closed to claims
- 6bf19d5: claims revision and evaluation (27 tests)
- 97e5a89: Claims node in chain (new chain tests)

## Deviations from Plan

**1. [Rule 3 - Blocker] Minimal chain.ts edits in Task 1** to keep `tsc` green after the `Record<ApprovalStage, ...>` widening (placeholder claims values, `APPROVAL_DISPLAY_ORDER`, `STAGE_UPSTREAM`); Task 3 replaced the placeholders with real logic. The "all approved" chain test and `routes.test.ts` chain length (3 to 4) were updated for the extra node.

**2. Plan hook field name:** `HookVariant` text field is `line`, not `text`; used `line`.

**3. ClaimAcknowledgement** already carries `byLabel` and `at`, so the flag view reads them directly.

## Verification
`npm run lint`, `npm test` (988 pass, 0 fail), `npm run build` all green. `test:render` not run (no render/media code touched). `server/provenance/revisions.ts` unchanged, so no existing hash moves.

## Known Stubs
None.

## Self-Check: PASSED
