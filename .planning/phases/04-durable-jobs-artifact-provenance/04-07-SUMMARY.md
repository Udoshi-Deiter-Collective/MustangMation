---
phase: 04-durable-jobs-artifact-provenance
plan: 07
subsystem: client-provenance
tags: [react, provenance, approvals, zod]
requires: [04-02]
provides: [provenance API client, useTopicProvenance, ApprovalChain, ArtifactVersions, StaleNarrationAlert]
affects: [04-21]
key-files:
  created:
    - src/utils/provenanceApi.ts
    - src/utils/provenanceView.ts
    - src/utils/provenanceView.test.ts
    - src/hooks/useTopicProvenance.ts
    - src/components/ApprovalChain.tsx
    - src/components/ArtifactVersions.tsx
    - src/components/StaleNarrationAlert.tsx
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 07: Client Provenance Summary

Zod-validated provenance API client, tested copy helpers, abortable `useTopicProvenance` hook, and three unmounted presentational components (approval chain rendered from `provenance.chain`, versions disclosure, stale narration alert) following 04-UI-SPEC.

## Commits
- 656ed85: API, view helpers (5 tests), hook
- components commit: ApprovalChain, ArtifactVersions, StaleNarrationAlert

## Deviations from Plan
- Worktree was based on an older commit; reset to the phase base 9496057 before starting (per instructions).
- `approve` also triggers a refetch on failure so a stale/blocked approval shows the current chain (small addition).
- Intl output normalises U+202F so meta text is ICU-stable.

## Verification
`npm run lint` clean; `npm test` 669 pass / 0 fail; `npm run build` OK. Components are not mounted (04-21).

## Known Stubs
None.

## Self-Check: PASSED
