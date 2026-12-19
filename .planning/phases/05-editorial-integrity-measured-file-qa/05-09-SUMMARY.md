---
phase: 05-editorial-integrity-measured-file-qa
plan: 09
subsystem: provenance
tags: [claims, approvals, link-check, acknowledgements]
requires: [05-05, 05-06]
provides:
  - "GET /api/topics/:topicId/claims, POST claims/link-check, POST claims/acknowledgements"
  - "claims branch of POST approvals (CLAIM_FLAGS_OPEN, locked recompute)"
  - "recordClaimAcknowledgement (server-owned run field write)"
key-files:
  created: [server/provenance/claimsRoutes.ts, server/provenance/claimsRoutes.test.ts]
  modified: [server/provenance/routes.ts, server/provenance/claims.ts, server/db/workspaceRepository.ts, src/utils/itemFields.ts, src/utils/itemMerge.test.ts, server/auth/routePolicy.ts, server/registerRoutes.ts, src/types/auth.ts]
decisions:
  - "Claims sign-off bypasses the chain-snapshot canApprove/revision checks; the FOR UPDATE recompute is the authority, so open flags yield CLAIM_FLAGS_OPEN rather than APPROVAL_BLOCKED"
  - "citationUrls and acknowledgementRecords live in claims.ts to avoid a routes.ts/claimsRoutes.ts import cycle"
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 09: Claims routes and sign-off Summary

Editors can read the claims review, run a bounded SSRF-safe link check (10 s per user/topic cooldown, 429 `LINK_CHECK_COOLDOWN`), record attributed acknowledgements (server-only write via `jsonb_set` under the writer lock), and sign off claims. The sign-off recomputes flags, unsourced stats, acknowledgements and part hashes from the run locked FOR UPDATE; the body is strict (stage, revision only); link-check failures never block.

## Commits
- Task 1: claims review, link check, acknowledgement routes (one commit)
- Task 2: claims branch in approvals route (one commit)

## Deviations from Plan

**1. [Rule 3 - Blocker] Added `claims.acknowledged` to `AUDIT_ACTIONS`** (src/types/auth.ts, approval group); `recordAudit` rejects unknown actions.

**2. [Rule 3] Exported `httpError`, `fail`, `topicIdOf` from routes.ts** (as the plan preferred); `registerProvenanceRoutes` takes an optional injected `checker` for tests.

**3. Open-flag details**: `keys` are returned in the error body's `details` object (the shared error formatter only forwards `code`/`details`).

**4. Viewer 403** relies on ROUTE_POLICY (covered by routePolicyCoverage); the test harness does not mount the policy middleware.

## Verification
`npm run lint`, `npm test` (1020 pass), `npm run build`, `npm run test:render` (28 pass) all green.

## Known Stubs
None.

## Self-Check: PASSED
