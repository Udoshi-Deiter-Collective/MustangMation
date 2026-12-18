---
phase: 05-editorial-integrity-measured-file-qa
plan: 08
subsystem: editorial-integrity
tags: [grounding, citations, claim-flags, mcp]
requires: [05-01, 05-05]
provides:
  - server/claimSources.ts (attachGroundedCitations, parseCriticClaimFlags, parsePackageClaimFlags, normaliseEditorCitations)
  - createTextInteraction options.grounding and a grounding field on its result
  - groundingEnabled() and STAGE2_GROUNDING_ENABLED
  - runStage3CriticAudit returns claimFlags; runStage5PackageGeneration returns claimFlags
affects: [05-09, 05-12, 05-14]
key-files:
  created: [server/claimSources.ts, server/claimSources.test.ts]
  modified: [server/providerClient.ts, server/pipelineService.ts, server/pipelineService.test.ts, server/mcpServer.ts, server/mcpServer.test.ts, .env.example]
key-decisions:
  - "normaliseEditorCitations returns { stats, dropped } so MCP can report droppedCitations"
  - "Grounding pool URLs are resolved too (same 20-URL cap, 8 s budget, concurrency 4)"
requirements-completed: [EDIT-01, EDIT-02]
completed: 2026-12-18
---

# Phase 5 Plan 08: Grounded Stage 2 and model claim flags Summary

Stage 2 runs with Google Search grounding in the same single Gemini call; citations are built only from url_citation annotations, mapped to the stats they overlap and resolved through the SSRF-safe redirect resolver. The critic and Stage 5 emit claim flags that survive only when the quote is verbatim at the stated location. MCP save_script citations are always attributed editor citations.

## Commits
- Task 1: pure helpers and tests (feat(05-08) pure citation and claim-flag helpers)
- Task 2: grounded Stage 2, critic and package claim flags
- Task 3: MCP save_script editor citations

## Behavior notes
- A grounded call that Gemini rejects with an HTTP 400 mentioning the tool is retried once without tools (unbilled rejection); every other error propagates. Idempotency and markIdempotencySpent flow untouched.
- Non-Gemini routes return `grounding: null`; Stage 2 then records `not_available` with no extra call. No annotations records `no_sources`.
- Model-written `citations` and `url` keys on stats are stripped before attaching.
- Critic claimFlags are returned separately from criticFlags; the critic schema requires `claimFlags`, Stage 5 treats it as optional and strips it from the stored package.
- Routes needed no change (`res.json(result)` carries the new fields).

## Deviations from Plan
None in behavior. The worktree base was not an ancestor of the target commit, so it was reset to 0f7806b as instructed.

## Verification
`npm run lint` clean, `npm test` 971 pass / 0 fail, `npm run build` ok. No live provider calls; tests use the synthetic 05-05 grounding fixture.

## Known Stubs
None. The grounding path against a live Gemini response is unverified (fixture is synthetic, see the 05-05 README).

## Self-Check: PASSED
