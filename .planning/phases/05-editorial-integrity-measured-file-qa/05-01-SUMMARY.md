---
phase: 05-editorial-integrity-measured-file-qa
plan: 01
subsystem: contracts
tags: [zod, claim-lint, citations, caption-timings]
requires: []
provides:
  - Phase 5 types (ResearchCitation, ClaimFlag, CaptionTimings, ClaimsReview and related)
  - Bounded workspace schema for citations, claim flags, caption timings and claim acknowledgements
  - Shared deterministic claim lint (client and server)
affects: [05-05, 05-08, 05-09, 05-12, 05-14]
tech-stack:
  added: []
  patterns: [looseObject bounded schema, pure FNV-1a BigInt flag keys]
key-files:
  created: [src/types/claims.ts, src/utils/workspaceSchema.test.ts, src/utils/claimLint.ts, src/utils/claimLint.test.ts]
  modified: [src/types/pipeline.ts, src/utils/workspaceSchema.ts]
decisions:
  - "citationSchema is exported for reuse by MCP save_script and the client editor"
metrics:
  tasks: 3
  completed: 2026-12-18
---

# Phase 5 Plan 01: Data contracts, bounded schema and claim lint Summary

Phase 5 contracts (citations, claim flags, caption timings, claims review API), a bounded workspace schema that still loads pre-Phase-5 workspaces, and a pure shared claim lint that catches the live-run "exactly how many years" and "the exact years" wording.

## Commits
- Task 1: types (feat(05-01) contracts)
- Task 2: workspace schema + tests (6 cases)
- Task 3: claim lint + tests (7 cases)

## Deviations from Plan
**[Rule 1 - Bug]** The `over-precise-exact` pattern as specified quoted "exactly how many" and missed "years", so the required quote check failed. Added an optional trailing word to the pattern so the quote reads "exactly how many years".

## Verification
`npm run lint` clean, `npm test` 912 pass / 0 fail, `npm run build` ok. `test:render` not run (no render/media code touched).

## Known Stubs
None.

## Self-Check: PASSED
