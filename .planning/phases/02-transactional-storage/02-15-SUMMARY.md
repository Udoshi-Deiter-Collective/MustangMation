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
status: complete (Task 3 production cutover performed 2026-12-17)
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

## Task 3: production cutover (performed 2026-12-17)
Run on kylo-ren at the user's request after PR #12 merged with green CI, following HANDOFF.md "Storage operations".
- Preflight: psql 18.7 (≥ 15); checkout clean on `main` at `761307b`; no `admin-settings.json` in `data/production` (credentials come from the unit's environment file).
- Backup first: `~/backups/mustangmation-cutover-20261217-084724/` (data directory tarball, `.env`, previous commit, `workspace.json` checksum), owner-only.
- Dry run on the merged code: `{"valid":true,"topics":144,"pillars":13,"runs":4}`.
- Provisioned `mustangmation_owner` / `mustangmation_app` (no superuser, createdb or createrole) and database `mustangmation`; random hex passwords in root-only `/root/mm_owner.pw` and `/root/mm_app.pw`.
- Migrated as owner: `applied ["0001","0002"]`, status current. App role: reads `schema_migrations`; `create table` and writes to `schema_migrations` refused (permission denied).
- `DATABASE_URL` (app role only) via root-only `/etc/mustangmation/database.env` + drop-in `20-database.conf` (deviation from the runbook's "unit environment": unit `Environment=` is readable by any local user; runbook updated).
- Stop → `git merge --ff-only` to `e5d706d` → `npm ci` → `vite build` → start: about 10 s of downtime. Log: "workspace.json migrated to PostgreSQL and renamed".
- Verified: `/api/health` `database: ok`; 200 through Apache; `workspace.migrated-2026-12-17T13-48-11-895Z.json` checksum identical to the pre-cutover file; database export identical to the original in every section (144 topics, 13 pillars, 4 runs, learned hooks/templates, ban list, A/B hypotheses, monetization; Topic 013 present); first scheduled backup written 5 s after start; weekly full `pg_basebackup` covers the cluster; no error-level log lines.
- Left for the user in a browser: sign-in, Admin credential statuses, a two-browser edit (no test edits were written to production data).

## Self-Check: PASSED
