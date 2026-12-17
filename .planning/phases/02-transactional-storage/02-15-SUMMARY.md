---
phase: 02-transactional-storage
plan: 15
subsystem: infra
tags: [postgres, docker-compose, provisioning, least-privilege, docs]
requires: [02-01, 02-05, 02-07, 02-09]
provides:
  - docker compose postgres:16 service (named volume, health check, migrate-then-start)
  - deploy/postgres/provision.sql (owner + DML-only runtime role)
  - scripts/db-provision-rehearsal.ts (local least-privilege proof)
  - HANDOFF / APPLICATION_ARCHITECTURE / README storage documentation
key-files:
  created: [deploy/postgres/provision.sql, scripts/db-provision-rehearsal.ts]
  modified: [docker-compose.yml, Dockerfile, HANDOFF.md, APPLICATION_ARCHITECTURE.md, README.md]
requirements-completed: []
status: PAUSED at Task 3 (human-action checkpoint: kylo-ren production cutover)
completed: 2026-12-16
---

# Phase 2 Plan 15: Deployable PostgreSQL, least-privilege provisioning, docs (Tasks 1-2)

Compose now runs `postgres:16` with a health-gated migrate-then-start studio; `provision.sql` creates an owner role and a runtime role with DML and sequence usage only, proven by a rehearsal on throwaway roles and database; docs describe the merged storage behaviour and the operator runbook. Task 3 (production cutover) is a human step and was not attempted.

## Commits
- d6076de feat(02-15): compose postgres:16, provisioning SQL, rehearsal
- b254363 docs(02-15): storage model, endpoints, operator runbook

## Gate results
- `npm run lint`: tsc --noEmit, 0 errors
- `npx vite build`: built in 268ms
- `npm test` (real PG 17, claude_dev): tests 323, pass 323, fail 0
- `POSTGRES_PASSWORD=... docker compose config --quiet`: valid (no `docker compose up`, no containers touched)
- Rehearsal (all PASS): provision.sql applies; owner runs migrations; app role insert/update/select on `studio.studio_meta` and `nextval('studio.change_seq')`; app role CREATE TABLE (studio and public), DROP and ALTER of `studio.topics` all fail with SQLSTATE 42501; app role seeds the workspace via `replaceWorkspaceData`, `applyWriteBatch` update returns `applied`, `recordRenderArtifact` succeeds (identity sequence); throwaway database and both roles verified gone. Run twice; afterwards `pg_roles` has no `mm_rehearse_%` rows.

## Deviations from Plan
- Worktree started at a3310b7; reset --hard to 5327f1a as instructed.
- [Rule 3] The rehearsal imported `MasterRenderResult` from `src/types/media` (plan text implied a different path); fixed so lint passes.
- Docs were written from the merged code, not plan text: `/api/workspace` route list, 12 `idempotencyKey` MCP tools, health 503 on DB down, stdio entrypoint boot sequence.
- The rehearsal keeps the plan's startup sweep of stale (>6 h) `mustangmation_test_*` databases; fresh databases from parallel plans are never touched.
- Rollback steps (not in the plan) were added to the HANDOFF cutover runbook.

## Known Stubs
None.

## Checkpoint
Task 3 (kylo-ren production cutover) awaits the operator; STATE.md and ROADMAP.md intentionally not updated.

## Self-Check: PASSED
