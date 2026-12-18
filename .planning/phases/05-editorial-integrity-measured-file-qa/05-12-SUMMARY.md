---
phase: 05-editorial-integrity-measured-file-qa
plan: 12
subsystem: client-gating
tags: [publish-gate, claims, measured-qa, api-clients, zod]
requires: [05-01, 05-06]
provides:
  - "productionRun: claimsStateOf, claimsBlocker, claimsResetNotice, isMeasuredMaster; claims/QA-aware masterPublishState, canRecordPublication, publicationBlockers"
  - "claimsApi: fetchClaimsReview, runLinkCheck, saveClaimAcknowledgement, signOffClaims"
  - "mediaQaApi: fetchCaptionTimings, saveCaptionTimings, requalifyMaster"
affects: [05-14, 05-15, 05-16, 05-17]
key-files:
  created: [src/utils/claimsApi.ts, src/utils/claimsApi.test.ts, src/utils/mediaQaApi.ts, src/utils/mediaQaApi.test.ts]
  modified: [src/utils/productionRun.ts, src/utils/productionRun.test.ts, src/utils/catalogueMetrics.test.ts]
decisions:
  - "Missing claims state (no provenance, other topic, no node) fails closed with 'Could not confirm sign-off status. Reload to check.'"
  - "describeInvalidation now ranks causes (storyboard > narration > captions > visuals) so a scene-count change always resets all four"
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 12: Client gating and API clients Summary

Client publish gating now requires an approved Claims node and a measured-1 passing master (fail closed), with UI-SPEC blocker copy, plus Zod-validated clients for every Phase 5 claims and media QA endpoint.

## Commits
- 42841d3: claims- and measured-QA-aware gating in productionRun
- 0fe5b79: claimsApi and mediaQaApi clients
- (follow-up): catalogueMetrics test fixture updated for the new gate

## Deviations from Plan

**1. [Rule 1 - Bug] Invalidation cause precedence.** The old loop let a narration edit mask a scene-count change; replaced with rank-based precedence so scene-count changes reset all four stages as specified.

**2. [Rule 3 - Blocker] catalogueMetrics.test.ts** asserted publication for an external run without claims state or qaSchema; fixture updated (also asserts the omitted-claims case is refused).

**3.** `masterPublishState` also returns the file-QA-failed copy when the master is missing or failing, and `runLinkCheck(topicId, idempotencyKey?, options?)` follows the key-before-options ordering used by the other mutations.

## Callers not yet updated (later plans)
App.tsx, Stage4VideoProducer, Stage5PublisherMonitor must pass `claimsState` from `masterPublishState`; until then `canRecordPublication` without it refuses (fail closed by design).

## Verification
`npm run lint` clean, `npm test` 1030 pass / 0 fail, `npm run build` ok.

## Known Stubs
None.

## Self-Check: PASSED
