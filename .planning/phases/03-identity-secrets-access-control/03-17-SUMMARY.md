---
phase: 03-identity-secrets-access-control
plan: 17
subsystem: backup
tags: [backup, restore, pg_dump, key-separation]
requires: [03-01, 03-10]
provides: [createBackup, restoreBackup, verifyBackupManifest, pgTools, backup:create, backup:restore]
key-files:
  created: [server/backup/pgTools.ts, server/backup/backupArchive.ts, server/backup/backupRestore.test.ts, scripts/backup.ts]
  modified: [package.json, .github/workflows/ci.yml]
requirements: [SEC-03, SEC-01]
completed: 2026-12-17
---

# Phase 3 Plan 17: Backup and restore Summary

`npm run backup:create -- --out <dir>` writes a custom-format pg_dump of the studio schema, a key-free copy of DATA_DIR and a sha256 manifest. `npm run backup:restore -- --from <dir>` rebuilds into a clean database and empty directory and proves every credential decrypts with the separately supplied key.

## Tasks
1. pgTools (execFile, PG* env, redacted errors, version check), backupArchive (create/verify/restore), round-trip test - a6c14c5
2. scripts/backup.ts CLI, `server/backup/*.test.ts` in the test glob, PostgreSQL 17 client + PG_DUMP_PATH/PG_RESTORE_PATH in the CI verify job - 1d2c68a

## Notes
- Excluded from archives: `admin-settings.key`, `.admin-key-*`, top-level `backups/`, symlinks; table data of sessions, oidc_handshakes, idempotency_keys (users sign in again after a restore).
- Restore drops the `SCHEMA - studio` TOC entry when the schema already exists (freshly provisioned DB), runs `pg_restore --single-transaction --exit-on-error`, then `runMigrations` to re-apply bookkeeping and audit append-only restrictions.
- A wrong key fails loudly after the restore (database left restored, names the credential); a fingerprint mismatch with a decrypting key is a warning.
- Manifest checksums cover files, not manifest fields; the manifest itself is not signed.
- Tests touch only `mustangmation_test_*` databases and one `mm_rehearse_*` role; the production database was not touched.

## Deviations from Plan
None - plan executed as written. (Added an unlisted-file check to manifest verification and a `pgToolHooks.onSpawn` test seam.)

## Verification
- `npm run lint` clean; `npm test` 576/576 pass (4 new backup tests); `npm run build` succeeds.
- CI PostgreSQL 17 client install step is untested locally (runs only in GitHub Actions).
- Playwright e2e not run (expected red until 03-18).

## Self-Check: PASSED
