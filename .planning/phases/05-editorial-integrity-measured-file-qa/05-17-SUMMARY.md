---
phase: 05-editorial-integrity-measured-file-qa
plan: 17
subsystem: ui
tags: [claims, approvals, publishing-gate, react]
requires: [05-08, 05-09, 05-10, 05-12, 05-14, 05-16]
provides:
  - Claims node "Review claims" action and sign-off sheet mount
  - Stage 5 claims and QA blockers
  - claimFlags stored on stage3/stage5, separate from criticFlags
  - Citation edits that reset only claims
key-files:
  modified:
    - src/components/ApprovalChain.tsx
    - src/components/Stage5PublisherMonitor.tsx
    - src/App.tsx
    - src/utils/apiClient.ts
decisions:
  - Master node not gated by claims (D-16)
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 17: Claims workflow wiring Summary

The claims sign-off sheet is reachable from the approval chain and from Stage 5, and the publish gates now use the claims state.

## Tasks
1. b0bcd34 - ApprovalChain: Claims node "Review claims" (always enabled), claims badge copy, ShieldCheck icon, lede addendum. Stage5PublisherMonitor: `onReviewClaims`, `claims-blocker` alert with "Review and sign off claims" (primary) and stale reason, measured-QA blocker, publish blocked help text, Mark published demoted to outline while claims block.
2. 0d8b2eb - App: `ClaimsSignOffSheet` mount with focus return and provenance refresh on sign-off; `onApprove` routes `claims` to the sheet; `claimFlags` stored on stage3 and stage5; `onUpdateResearchStats` updates only `stage2.researchStats` (no downstream invalidation) and toasts `claimsResetNotice`; both `canRecordPublication` calls pass `claimsState`. apiClient response types gain `claimFlags`.

## Deviations
None of substance. The claims reset notice uses a default-tone toast, because the toast API has no "info" tone. The Master node does not get a "Sign off claims first" helper (D-16). The "Could not save the source" message from 05-16 is still unwired, since no server error path surfaces it yet.

## Verification
`npm run lint`, `npm run build`, `npm test` (1072 pass, 0 fail) all green. `npm run test:render` and Playwright e2e were not run.

## Self-Check: PASSED
