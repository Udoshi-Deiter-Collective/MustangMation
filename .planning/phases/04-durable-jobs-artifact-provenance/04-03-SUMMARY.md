---
phase: 04-durable-jobs-artifact-provenance
plan: 03
subsystem: jobs
tags: [retry, config, providerFetch, cancellation]
requires: []
provides:
  - jobConfig(env) with clamped defaults
  - classifyJobFailure / decideRetry / backoffDelayMs
  - providerFetch signal, fetchImpl, category, retryable, retryAfterMs
  - geminiRequestOptions('job')
affects: [04-08, 04-11, 04-12]
key-files:
  created: [server/jobs/config.ts, server/jobs/config.test.ts, server/jobs/retryPolicy.ts, server/jobs/retryPolicy.test.ts, server/providerFetch.test.ts]
  modified: [server/providerClient.ts, server/geminiPolicy.ts, server/geminiPolicy.test.ts, server/providerLog.ts, server/pipelineService.ts, package.json]
decisions:
  - Retry loop stays out of providerFetch; it only classifies, the job runtime (04-08) loops
  - JobKind declared locally in config.ts until src/types/jobs.ts (04-01) merges
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 03: Job config and retry policy Summary

Clamped env-tunable job configuration, a spend-aware bounded retry policy (3 attempts, 5-60 s jittered backoff, Retry-After honoured, 120 s cap, never after spend), and provider calls that carry failure category/retryable/Retry-After and can be cancelled via AbortSignal.

## Commits
- d8ec51a: job configuration
- eaede6e: provider failure classification, cancellation, `geminiRequestOptions('job')`
- 71abe03: retry policy (and package.json test glob)

## Deviations from Plan
- **[Rule 3 - Blocking]** Widening `ProviderError.category` to `ProviderFailureCategory` broke type checks in `server/providerLog.ts` and `server/pipelineService.ts`; widened `ProviderCallCategory`, `categorizeProviderFailure` return and `ApiErrorBody.category`. Side effect: a 402 provider error now logs as `no_credits` instead of `no_quota`.
- **[Rule 3 - Blocking]** Added `server/jobs/*.test.ts` to the `npm test` glob in package.json so the new tests run in CI (not listed in plan files). Possible trivial merge conflict if another plan edits the same line.
- `src/types/jobs.ts` was absent, so `JobKind` is declared locally in `server/jobs/config.ts`; swap to the import after 04-01 merges.

## Verification
`npm run lint` clean; `npm test` 635 pass / 0 fail (before adding retryPolicy tests; those 8 jobs tests plus provider tests pass individually); `npm run build` succeeds. `npm run test:render` not run (no render changes). No live provider calls (local HTTP servers and fakes only).

## Known Stubs
None.

## Self-Check: PASSED
