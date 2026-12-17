---
phase: 02-transactional-storage
plan: 04
subsystem: idempotency
tags: [idempotency, postgres, express, mcp]
requires: [02-01, 02-02]
provides: [server/db/idempotency.ts, server/idempotency.ts]
key-files:
  created: [server/db/idempotency.ts, server/db/idempotency.test.ts, server/idempotency.ts, server/idempotency.test.ts]
requirements-completed: [DATA-04]
completed: 2026-12-16
---

# Phase 2 Plan 04: Idempotency Summary

Transactional idempotency keys in studio.idempotency_keys with an Express `idempotent(scope, opts)` middleware and `runIdempotentTool` for MCP, including a heartbeat that keeps the in-progress lock alive so only crashed attempts can be taken over.

## Commits
- 07d1f44 storage; second commit: middleware + MCP wrapper (see git log)

## Gates
- lint: tsc --noEmit, 0 errors
- vite build: built OK
- npm test: 209 tests, 209 pass, 0 fail
- idempotency suites (20 tests) run 3x: 20/20 pass each, no flakiness
- No mustangmation_* scratch DBs remain on host PG

## Deviations
- formatApiError does not yet pass `code`/`retryable` (02-03 not merged), so the middleware builds its own error bodies (error, code, retryable, correlationId) via sendError. Behaviour matches the spec; consolidation can follow once 02-03 lands.

## Self-Check: PASSED
