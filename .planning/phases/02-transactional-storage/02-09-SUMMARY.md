---
phase: 02-transactional-storage
plan: 09
subsystem: api
tags: [express, postgres, backups, boot, health]
requires: [02-03, 02-04, 02-05, 02-07]
provides: [server/workspaceRoutes.ts, server/backupScheduler.ts, server.ts boot/health/shutdown]
key-files:
  created: [server/workspaceRoutes.ts, server/workspaceRoutes.test.ts, server/backupScheduler.ts, server/backupScheduler.test.ts]
  modified: [server.ts]
requirements-completed: [DATA-01, DATA-03, DATA-05]
completed: 2026-12-17
---
# Phase 2 Plan 09: Workspace routes, boot order, health, backups Summary

Workspace HTTP API (snapshot, change feed, batch, PATCH, id reservation, export, import, PUT 410) over PostgreSQL with Zod-validated, idempotent writes. server.ts now boots schema check -> bootstrapStorage -> initAdminSettings -> listen, reports DB health (503 when down), closes the pool on SIGTERM/SIGINT, and runs scheduled Export-format backups plus an hourly idempotency sweep.

## Commits
- 6040fc2 workspace routes + 11 HTTP tests
- backup scheduler + server.ts boot/health/shutdown (see git log)

## Gates
- lint (tsc --noEmit): 0 errors; vite build: built in 322ms
- npm test (real PG): tests 302, pass 302, fail 0
- Live smoke: scratch DB + temp DATA_DIR with fixture workspace.json -> server migrated it (renamed to workspace.migrated-*.json), GET /api/health 200 `database: ok`, SIGTERM exited the process. Against an unmigrated scratch DB: exit 1, fatal log with refusal + correlationId, readable stderr message. Both scratch DBs dropped (verified by exact name, databaseExists false).

## Deviations / notes
- Worktree base was a3310b7; reset --hard to 7ad7aeb as instructed.
- Boot runs `bootstrapStorage` (which runs the admin-settings file migration itself) before `initAdminSettings`, per the 02-07 contract, rather than the plan's order.
- Refusal logging adds a correlationId when the refusal details have none (schema-behind refusals do not), and prints it to stderr.
- Import replay uses compact/expand on idempotent() so the large snapshot is re-read rather than stored; batch responses include correlationId.
- Idempotency errors keep 02-04's own bodies (error, code, retryable, correlationId); shape matches formatApiError, server/idempotency.ts untouched. Consolidation can be done later.
- `loadWorkspaceFromDisk` is still imported by server.ts for `/api/media/render-headless` with topicId; 02-10 replaces it (plan 02-10 task covers this). Until then that route reads a stale/absent file.
- Other agents' scratch DBs (mustangmation_test_*) appear transiently on host PG from parallel plans 02-11/02-12; none of mine remain.

## Known Stubs
None.

## Self-Check: PASSED
