---
phase: 05-editorial-integrity-measured-file-qa
plan: 10
subsystem: publish-gate
tags: [publish-gate, claims, measured-qa, EDIT-03, QA-01, QA-02, QA-03]
requires: [05-06, 05-07]
provides: [assertMasterPublishable with claims + measured-QA enforcement]
key-files:
  modified:
    - server/provenance/publishGate.ts
    - server/provenance/publishGate.test.ts
    - server/pipelineRoutes.ts
    - server/pipelineRoutes.test.ts
decisions:
  - External runs no longer return early; they get the same measured-QA and claims checks.
metrics:
  completed: 2026-12-18
---

# Phase 5 Plan 10: Publish gate claims and measured QA Summary

The single publish gate (`assertMasterPublishable`) now refuses publishing with 409 unless the master is current, measured (`qaSchema: 'measured-1'`) and passing, and claims are signed off at the revision of the exact posted copy.

## What changed
- `publishGate.ts`: new codes `CLAIMS_NOT_APPROVED`, `CLAIMS_NOT_CURRENT`, `MASTER_QA_NOT_MEASURED`; optional `postedPackage` input; master checks run before claims checks; external runs checked for failed hard checks, measured schema and claims (falls back to `masterRender.report` when no version row exists).
- `pipelineRoutes.ts`: dependency type widened; both publish routes pass `postedPackage: pkg`.
- Tests: gate tests for approved/unapproved/swapped copy/edited claim/legacy master/external uploads; route test with spy and a stubbed CLAIMS_NOT_CURRENT refusal (no publisher called).

## Deviations from Plan
None. Existing gate tests were updated to add the measured schema and a claims approval so they continue to exercise the success path.

## E2E impact (for 05-19)
Any e2e spec that publishes through the real gate now needs the master to carry `qaSchema: 'measured-1'` and a signed-off claims approval for the current revision; otherwise it gets 409 CLAIMS_NOT_APPROVED or MASTER_QA_NOT_MEASURED. e2e specs were not edited.

## Commits
See git log for `feat(05-10)` entries.

## Self-Check: PASSED
