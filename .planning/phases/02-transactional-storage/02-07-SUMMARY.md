---
phase: 02-transactional-storage
plan: 07
subsystem: database
tags: [postgres, migration, export, import, backups, cli]
requires: [02-01, 02-02, 02-03, 02-05]
provides:
  - bootstrapStorage (admin settings migration, workspace seed/migrate, refusal rules, leftover-file handling)
  - Export serializer, atomic backup writer, replace-all import core
  - npm run db:import (--check, --replace-all, --yes)
affects: [02-09 (boot wiring, scheduler, Import route), 02-14]
key-files:
  created:
    - server/db/firstStart.ts
    - server/db/firstStart.test.ts
    - server/db/workspaceExport.ts
    - server/db/workspaceExport.test.ts
    - server/db/workspaceImport.ts
    - scripts/db-import.ts
  modified: [server/storage.ts, package.json]
key-decisions:
  - "Leftover workspace.json after init is never loaded: same sha256 -> finish rename; otherwise workspace.superseded-<stamp>.json"
  - "Backups are published with linkSync (exclusive) after a temp write, falling back to rename, so a name is never overwritten"
requirements-completed: [DATA-02, DATA-05]
completed: 2026-12-16
---

# Phase 2 Plan 07: First-start migration, Export/Import core, db:import Summary

One-transaction, all-or-nothing workspace.json migration into PostgreSQL with explicit refusal rules, a deterministic Export serializer (export, import, export is byte-identical), atomic Export-format backups with a pre-import safety snapshot, and the `npm run db:import` operator CLI.

## Commits
- 2428b69 feat: document normalization, Export serializer, backup writer, replace-all import
- 576ff81 feat: bootstrapStorage + 18 migration/round-trip tests
- 529d671 feat: db:import CLI

## Boot-order contract for 02-09
Call, in this order, once per process before serving (and before the MCP stdio entry serves):
1. `runMigrations`/`assertSchemaCurrent(sql)` (schema must be current; bootstrap does not migrate the schema).
2. `await bootstrapStorage(sql, { dataDir? })` - it internally runs `migrateAdminSettingsFile(sql, dataDir)` FIRST, then seeds/migrates/leaves the workspace. Do NOT call `migrateAdminSettingsFile` separately.
3. `await initAdminSettings()` (02-05) AFTER bootstrapStorage returns, so the admin_settings row exists.
4. Start the backup scheduler (`writeWorkspaceBackup(sql, dataDir, 'scheduled')` under `BACKUP_LOCK`; pruning of scheduled `WORKSPACE_BACKUP_RE` files is the scheduler's job - the writer never prunes).
`bootstrapStorage` throws `StartupRefusal` (message safe to print, `details.correlationId`) on: unreadable workspace.json, schema-invalid document, a record PostgreSQL rejects, unreadable/invalid admin-settings.json. The caller must log it and exit non-zero. Return: `{ outcome: 'already-initialized' | 'seeded' | 'migrated', renamedTo? }`.
Import route (02-09) should call `importWorkspaceDocument(sql, dataDir, raw, { source: 'import' })` (throws errors with `statusCode` 400/503), returning `{ counts, preImportBackup, view }`; build the response snapshot with `readSnapshot`/`exportWorkspace`.

## Gate results
- `npm run lint`: `tsc --noEmit` clean
- `npx vite build`: `built in 297ms`
- `npm test` (real PG): tests 286, pass 286, fail 0
- db:import smoke on a scratch DB: `--check` valid fixture -> `{"valid":true,"topics":144,"pillars":12,"runs":1}` exit 0; invalid -> exit 1 JSON problems; `/nonexistent.json` -> "The file does not exist." exit 1, no stack; no mode -> usage exit 64; first `--replace-all` (uninitialized) imports without `--yes`, no snapshot; second without `--yes` -> exit 2 with the confirmation text; with `--yes` -> preImportBackup `workspace-preimport-<stamp>.json` written.
- Scratch DBs: smoke DB dropped, `databaseExists` false; `select datname ... like 'mustangmation_%'` returns no rows. Each test asserts its own DB is gone.

## Deviations from Plan
- Worktree was at a3310b7; reset --hard to 3390f13 as instructed.
- `WORKSPACE_BACKUP_RE` was not exported; exported it (plan allowed). `getWorkspaceFilePath` creates DATA_DIR if absent (existing behaviour), bootstrap relies on it.
- Backup publish uses `fs.linkSync` + temp removal (exclusive), rename only as fallback for filesystems without hard links; plan said temp + rename.
- `normalizeWorkspaceDocument` also passes through non-object run entries to schema validation and tolerates a malformed scene list in the label backfill so problems are reported rather than thrown.
- Known gap, owned by 02-05: `migrateAdminSettingsFile` is not guarded by FIRST_START_LOCK, so two processes migrating an admin-settings.json at the same instant could hit a PK conflict (one boot fails, the retry succeeds). The workspace migration itself is lock-guarded and tested for concurrency.

## Known Stubs
None.

## Self-Check: PASSED
