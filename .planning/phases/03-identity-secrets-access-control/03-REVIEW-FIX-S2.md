---
phase: 03-identity-secrets-access-control
fixed_at: 2026-12-17T18:30:00Z
review_path: .planning/phases/03-identity-secrets-access-control/03-REVIEW-B.md
fixer: S2 (backup/restore, stdio MCP, deploy units, test harness)
iteration: 1
findings_in_scope: 8
fixed: 8
skipped: 0
status: all_fixed
---

# Phase 3: Code Review Fix Report, fixer S2

**Fixed at:** 2026-12-17
**Source review:** `.planning/phases/03-identity-secrets-access-control/03-REVIEW-B.md`
**Base commit:** `b5e224f`
**Iteration:** 1

**Summary:**
- Findings in scope: 8 (WR-B01, WR-B02, WR-B03, WR-B04, IN-B03, IN-B05, IN-B06, IN-B07)
- Fixed: 8
- Skipped: 0
- Gates after the last fix: `npm run lint` clean, `npm test` 607/607 pass (0 skipped), `npm run build` succeeds.
- Not in scope for S2: CR-B01, WR-B05, WR-B06, IN-B01, IN-B02, IN-B04 (fixer S1), plus client findings.

## Fixed Issues

### WR-B01: Restore copied symlinks and confined DATA_DIR only by string
**Files modified:** `server/backup/backupArchive.ts`, `server/backup/backupRestore.test.ts`
**Commit:** `35133b9`
**Applied fix:**
- Verification now walks `data/` before it hashes anything. Any entry that is not a regular file or a directory throws: symlinks, hard-linked files (`nlink > 1`), FIFOs, sockets and devices. A `data` root that is itself a symlink also throws.
- Manifest paths must be relative and `/`-separated, with no `''`, `.`, `..` or NUL segments. Duplicate paths are rejected.
- Restore no longer uses `cpSync` on the tree. It copies only the manifest's files. Each parent directory is created one segment at a time and must be a real directory. The parent's `realpath` must stay inside `realpath(DATA_DIR)`. Files are written with `COPYFILE_EXCL`, so nothing at the destination is overwritten or followed.
- New test: crafted malicious backups covering an unlisted symlink, a listed symlink with a matching checksum, a symlinked directory, a symlinked data root, a hard link, a FIFO, `../`, nested `../`, an absolute path and a `./` segment. The test also proves the target directory is never created.

### WR-B02: The backup silently held no data when DATA_DIR was missing or symlinked
**Files modified:** `server/backup/backupArchive.ts`, `server/backup/backupRestore.test.ts`, `scripts/backup.ts`, `deploy/systemd/mustangmation-backup.service`, `HANDOFF.md`
**Commit:** `69cc323`
**Applied fix:**
- `createBackup` runs `realpath` on DATA_DIR. If DATA_DIR is missing or is not a directory, it throws before connecting, so the CLI exits 1 with a named message.
- The copy starts from the resolved root, so a relocated (symlinked) volume is included. Links inside it stay excluded, special files are skipped, and an empty data directory produces a manifest warning.
- The CLI prints the data directory it copied.
- The unit comment and the HANDOFF rollout step require `DATA_DIR` in `/etc/mustangmation/backup.env`.
- Tests: missing DATA_DIR is refused and no output directory is left behind; a symlinked DATA_DIR includes all files; an empty DATA_DIR gives a warning.

### WR-B03: A failed restore left the target populated (fixed: requires human verification)
**Files modified:** `server/backup/backupArchive.ts`, `server/backup/backupRestore.test.ts`, `HANDOFF.md`
**Commit:** `f065a76`
**Applied fix:**
- Before writing anything, restore reads the `admin_credentials` COPY data out of the dump (`pg_restore --data-only --file=-`, which does not connect) and decrypts every credential with the supplied key. A wrong key fails, names the credential, and states that nothing was written.
- The fingerprint comparison also runs before any write. It is still a warning, because the manifest fingerprint is not checksummed and a decrypting key is authoritative.
- New write order: data files, then the single-transaction `pg_restore`, then `runMigrations`. On any failure, restore removes only the paths this run created (DATA_DIR was verified empty). The error says whether the database changed. Only a failure after the commit leaves it populated, and the message then gives recreate-and-retry guidance. No database object is ever dropped.
- The test now reuses one target after a wrong-key attempt and after a simulated `pg_restore` failure (injected through `pgToolHooks.onSpawn`). It asserts no studio relations remain and no DATA_DIR is left behind, and then a correct-key restore into the same target succeeds.
- **Human check:** the COPY text parser (`copyTextField`) handles libpq text escapes. Credential IDs and base64 ciphertexts never need escaping, but please confirm this is acceptable.

### WR-B04: Stdio MCP stayed the Service identity after MCP_API_TOKEN was retired (fixed: requires human verification)
**Files modified:** `mcp-stdio.ts`, `server/mcpStdio.test.ts`, `HANDOFF.md` (MCP stdio sentence), `.env.example` (`STUDIO_MCP_TOKEN` comment)
**Commit:** `95b9b8d`
**Applied fix:**
- `mcp-stdio.ts` resolves identity through a local wrapper. Without `STUDIO_MCP_TOKEN`, it requires `getCredential('mcp')`, which covers both the environment `MCP_API_TOKEN` and a saved `mcp` credential. Otherwise it refuses to start, with a clear stderr message and exit 1.
- The check also runs on every line, so retiring the shared token stops Service tool calls without a restart. This matches how a revoked personal token behaves.
- Starting as Service logs the D-16 deprecation warning.
- `server/auth/mcpAuth.ts` (fixer S1) is untouched.
- The existing stdio JSON-RPC test now configures `MCP_API_TOKEN` explicitly. A new process-level test proves the refusal and shows nothing is written to stdout.
- **Human check:** this is not limited to production. Any environment without a personal token or a shared token now refuses stdio, which is how I read D-16 and the fixer brief. Local developers who used `npm run mcp` with neither token now need one of them.

### IN-B03: Harness timers kept test processes alive
**Files modified:** `server/testSupport/studioProcess.ts`
**Commit:** `b0652cf`
**Applied fix:**
- `expectRefusal`'s 60 s timeout and `stop()`'s 10 s grace period now use a cancellable, unref'd delay that is cleared once the race is decided.
- `authHarness.ts` has no timers, so it is unchanged.

### IN-B05: No backup retention; the unit depended on a shell and the default PATH
**Files modified:** `server/backup/backupArchive.ts`, `server/backup/backupRestore.test.ts`, `scripts/backup.ts`, `deploy/systemd/mustangmation-backup.service`, `deploy/systemd/mustangmation-backup.timer`, `HANDOFF.md`, `.env.example`
**Commit:** `0a16a4e`
**Applied fix:**
- New `--out-root <dir>` option writes `<dir>/<UTC stamp>`. With `--keep <n>` or `BACKUP_KEEP`, a successful run then removes the oldest stamped backups beyond the newest n.
- Only real directories named like a stamp that hold a valid manifest are pruned. Symlinks, hand-named copies, half-written runs and `--out` runs are never pruned, and a failed run prunes nothing.
- Unit changes:
  - `ExecStart=/usr/bin/env node --import tsx scripts/backup.ts create --out-root /var/backups/mustangmation --keep ${BACKUP_KEEP}` (no `/bin/sh`)
  - `Environment=PATH=...` and `Environment=BACKUP_KEEP=14`, both overridable from `backup.env`
  - `AssertPathIsDirectory=/var/backups/mustangmation`
  - no secrets inline
- New prune test.

### IN-B06: pgEnvFromUrl dropped libpq parameters and rejected socket URLs
**Files modified:** `server/backup/pgTools.ts`, `server/backup/backupRestore.test.ts`, `HANDOFF.md`
**Commit:** `723ea7c`
**Applied fix:**
- libpq URI query parameters map to their `PG*` variables. Covered: `host` (including socket directories), `hostaddr`, `port`, `sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `sslcrl`, `sslnegotiation`, `channel_binding`, `gssencmode`, `options`, `connect_timeout`, `target_session_attrs`, `passfile`, `service`, and a few more.
- `postgres://user@/db?host=/var/run/postgresql` and percent-encoded socket hosts are accepted. WHATWG URL rejects credentials with an empty host, so a placeholder host is used internally.
- postgres.js's `ssl=` maps to `PGSSLMODE`.
- Unknown parameters are now refused by name (never by value) instead of being dropped silently.
- **Limitation:** `createBackup` and `restoreBackup` also open a postgres.js connection with the same URL. Socket-URL support there depends on postgres.js and was not changed.

### IN-B07: A restore through a superuser URL left the runtime role without grants
**Files modified:** `server/backup/backupArchive.ts`, `server/backup/backupRestore.test.ts`, `HANDOFF.md`
**Commit:** `004b5d8`
**Applied fix:**
- After a restore, `current_user` is compared with the owner of the `studio` schema, and restored tables with a null ACL are counted.
- A non-owner restore, or tables that grant nothing to any other role, returns a warning naming the fix: re-run `deploy/postgres/provision.sql`, or restore again with the owner URL. The CLI already prints restore warnings.
- Grants are not changed automatically (non-destructive). The round-trip test asserts no warning for an owner restore with runtime default privileges. The key test asserts the grant warning on a target that has none.

## Notes

- Files outside the brief's list that were touched: `server/mcpStdio.test.ts` (the stdio test, needed for WR-B04) and the `STUDIO_MCP_TOKEN` comment in `.env.example` (its old wording described the removed behaviour).
- `HANDOFF.md` edits are limited to the "Backup and restore (SEC-03)" section, the MCP stdio sentence, and the backup-timer clause of rollout step 6.
- Every database test used `mustangmation_test_*` scratch databases created by `server/db/testDb.ts`. The live `mustangmation` database, `/etc`, systemd and port 3100 were not touched. `systemd-analyze verify` was run read-only on the repo unit file only.

---

_Fixed: 2026-12-17_
_Fixer: Claude (gsd-code-fixer, S2)_
_Iteration: 1_
