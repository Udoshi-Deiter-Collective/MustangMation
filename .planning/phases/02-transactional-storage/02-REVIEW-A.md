---
phase: 02-transactional-storage
area: A (storage core)
reviewed: 2026-12-17T05:09:52Z
depth: standard (deep on concurrency/transactions)
diff_base: 2120d43
reviewed_ref: 3253713 (feature/phase-02-transactional-storage)
files_reviewed: 25
files_reviewed_list:
  - server/db/pool.ts
  - server/db/errors.ts
  - server/db/locks.ts
  - server/db/migrate.ts
  - server/db/testNames.ts
  - server/db/testDb.ts
  - server/db/conflicts.ts
  - server/db/runRows.ts
  - server/db/replaceWorkspace.ts
  - server/db/workspaceRepository.ts
  - server/db/idempotency.ts
  - server/db/firstStart.ts
  - server/db/workspaceExport.ts
  - server/db/workspaceImport.ts
  - server/db/migrations/0001_initial.sql
  - scripts/db-migrate.ts
  - scripts/db-import.ts
  - scripts/e2e-db.ts
  - scripts/db-provision-rehearsal.ts
  - deploy/postgres/provision.sql
  - src/utils/itemFields.ts
  - src/utils/itemMerge.ts
  - src/utils/workspaceDiff.ts
  - src/types/storage.ts
  - server/adminSettingsStore.ts (migrateAdminSettingsFile only, for known item 1)
findings:
  critical: 2
  warning: 4
  info: 7
  total: 13
status: issues_found
---

# Phase 2: Code Review Report, Area A (Storage Core)

**Reviewed:** 2026-12-17T05:09:52Z
**Depth:** standard, deep on concurrency and transactions
**Files reviewed:** 25 (at commit 3253713)
**Status:** issues_found

## Summary

The transactional core holds up. All writers to `change_seq` tables take `WRITER_LOCK` (`applyWriteBatch`, `recordPublishReceipts`, `replaceWorkspaceData`) before calling `nextval`. All advisory locks are transaction-scoped and taken inside `sql.begin`, so they stay on one pinned connection. The lock order is always FIRST_START before WRITER, so it cannot deadlock. `readSnapshot` reads data and cursor in a single REPEATABLE READ snapshot. `listChangesSince` is one statement. Migrations run all-or-nothing in one transaction, and the workspace.json rename happens after commit, with sha-based recovery on the next boot. Every jsonb write goes through `sql.json()`, and nothing is double-encoded. There is no SQL injection: identifiers are regex-validated before `unsafe`, and table fragments are tagged templates. The test-DB sweep is safe: `TEST_DB_NAME_RE` is fully anchored and checked again inside `dropTestDatabase`. `toStorageError` logs only identifiers.

The serious problems sit at the edges of the transactional core.

1. The cursor a write batch returns is the global maximum. The client adopts it, so it skips other editors' changes. This is deterministic, not a race.
2. The idempotency middleware releases the key when the client disconnects, but the handler keeps running. A retry then repeats a paid or publish call.

**Known item 1 (confirmed, graded Warning, A-WR-03):** `migrateAdminSettingsFile` runs outside `FIRST_START_LOCK`. `server.ts` and `mcp-stdio.ts` both call `bootstrapStorage`, so concurrent first boots are realistic. The loser fails to boot with 23505 or ENOENT. Nothing is lost, and the next boot recovers.

**Known item 2 (verified, not a finding):** a `create` over a live item goes through `mergeFields(current, diffItem(null, value))`. For each field in the create:
- equal to the server value: skipped;
- absent on the server: added;
- an LWW field: written;
- otherwise: a conflict, and nothing is persisted for the item.

Fields only the server has are kept. This matches D-07: different fields merge, a same-field clash is a conflict, and nothing is overwritten or dropped silently. Two related edges are reported below:
- create over a tombstone resurrects the item without a check;
- deleting a run does not tombstone its receipts (A-IN-04).

## Critical Issues

### A-CR-01: Batch response cursor skips other editors' changes

**File:** `server/db/workspaceRepository.ts:198` (and `:200`). Consumed at `src/utils/workspaceSync.ts:390`.
**Issue:** `applyWriteBatch` returns `cursor: await currentCursor(sql)`, which is the global `max(change_seq)` across all tables, read after commit. The client sets `baseline.cursor = response.cursor`. Any change another writer committed between this client's last poll and this write has a `change_seq` below the returned cursor, but the client never fetched it.
**Failure scenario:**
1. Editor B's cursor is 100.
2. Editor A changes Topic 5's title (seq 101).
3. Before B's next 10–15 s poll, B autosaves an edit to Topic 7 (seq 102). The response cursor is 102.
4. B polls `since=102` and never receives seq 101.

B keeps showing the stale Topic 5 until it changes again or B reloads. Deletes and storyboard edits are skipped the same way. B can then approve `stage3.verificationStatus` on scenes B never saw; the field merge applies it because B did not touch the scenes. This happens in ordinary multi-editor use and breaks D-08.

Because the cursor is also read outside the transaction, a failure in that post-commit query turns a committed batch into an error. The client then shows "rejected" drafts for edits that were saved (see A-IN-01).

**Fix:** a write must never advance a reader's feed position. Return no cursor from a batch, or return the input cursor unchanged. Keep the client polling from its own cursor. It already drops older copies (`result.version < known`), so its own writes coming back on the feed are harmless.
```ts
// workspaceRepository.ts
return { results };                     // no cursor; or echo a client-supplied `since`
// workspaceSync.ts:390
this.baseline = { data: baseData, versions, cursor: this.baseline.cursor };
```
Add a concurrency test: client X polls, Y writes, X writes, then X's next feed must contain Y's change.

### A-CR-02: Client disconnect releases the idempotency key while the paid or publish handler keeps running

**File:** `server/idempotency.ts:136-148` (consumer of `releaseIdempotent`, `server/db/idempotency.ts:127-135`). This file is outside the listed Area-A set but determines whether the in-scope lock primitive actually works.
**Issue:** `res.once('close', () => settle(false))` fires when the client or Apache drops the connection before `finish`. `settle(false)` stops the heartbeat and calls `releaseIdempotent`, which deletes the `in_progress` row. The Express handler is not cancelled, so the paid call or platform publish keeps going. When the handler finishes, `settled` is already true and the result is never stored.
**Failure scenario:** `POST /api/pipeline/tts`, `/api/media/render-headless` or `/api/publish/all` runs longer than Apache's proxy timeout (60 s by default), or the user reloads. Apache returns 502 and closes the backend socket, and the key is released. The client retries with the same `Idempotency-Key`, `beginIdempotent` finds no row and returns `new`, and the provider is called, or the video posted, a second time. This breaks the PROJECT cost constraint ("no duplicate paid calls on retry"). The existing tests cover concurrent and transient cases but not a disconnect.
**Fix:** do not tie the key's lifetime to the socket. Release only when the handler itself fails transiently, and store the result even if the socket is gone:
```ts
// capture res.json even after close, then finalize on handler completion
res.once('finish', () => settle(true));
res.once('close', () => { if (!res.writableFinished) { /* keep heartbeat; finalize when res.json is called */ } });
// in the res.json wrapper: if the socket is already closed, call completeIdempotent(captured) directly
```
Alternatively, wrap the handler (`await handler(); complete-or-release`) instead of listening to response events. Add a test that aborts the fetch mid-`/hold`, retries with the same key, and expects `calls.hold === 1` with a replay or 409.

## Warnings

### A-WR-01: Idempotency takeover has no owner fencing, and the sweep ignores in-progress rows

**File:** `server/db/idempotency.ts:85-89, 104-109, 129-131, 139`
**Issue:**
- When `locked_until` has passed, `beginIdempotent` hands the key to a second executor by moving `locked_until` forward. No owner or attempt token is written.
- `completeIdempotent` and `releaseIdempotent` match only `(scope, key, request_hash)`, and complete does not even check `state = 'in_progress'`. The original executor is still identified by the same tuple.
- The heartbeat extends `locked_until` but never `expires_at`. `sweepExpiredIdempotencyKeys` deletes by `expires_at` whatever the state.

**Failure scenario:**
1. Executor 1's heartbeat fails three times in a row (a DB blip of at least `lockSeconds`).
2. A retry takes over (executor 2).
3. Executor 1 then fails transiently and calls `releaseIdempotent`, which deletes executor 2's row.
4. A third retry starts fresh and the paid call runs again.

Separately, if `IDEMPOTENCY_KEY_TTL_HOURS=1`, a render that outlives the TTL is swept mid-flight.
**Fix:** add an `owner uuid` column. Set it on insert and on takeover. Require `owner = $owner` in extend, complete and release, and add `state = 'in_progress'` to complete. Have the heartbeat also do `expires_at = greatest(expires_at, now() + ttl)`, or make the sweep `where expires_at < now() and (state = 'completed' or locked_until < now())`.

### A-WR-02: Pre-import safety snapshot is taken outside the import lock

**File:** `server/db/workspaceImport.ts:43-59`
**Issue:** `writeWorkspaceBackup` reads a separate snapshot, serializes it and writes the file. Only after that does the import transaction take `FIRST_START_LOCK` and `WRITER_LOCK`. A write that commits in between appears in neither the pre-import backup nor the imported data. Replace-all then soft-deletes or overwrites it, and it cannot be recovered. D-17's safety net promises that whatever an import replaces can be restored from the snapshot.
**Failure scenario:** a large workspace export takes hundreds of milliseconds to seconds. Meanwhile an editor's autosave, or `recordPublishReceipts` for a live publish, commits. The import replaces it, and the backup does not contain it. For receipts, the platform post now exists with no record of it.
**Fix:** take the snapshot under the writer lock, in the same transaction or in an earlier one that still holds the lock. For example, `sql.begin(tx => { lock FIRST_START; lock WRITER; snapshot = readSnapshotIn(tx); write file; replaceWorkspaceData(tx, …) })`. Writing the file inside the transaction is acceptable here: if the import rolls back, the extra backup file is harmless.

### A-WR-03 (known item 1, confirmed): Admin settings migration is not serialized with other first boots

**File:** `server/db/firstStart.ts:100`, `server/adminSettingsStore.ts:159-177`. Callers are `server.ts:102` and `mcp-stdio.ts:18`.
**Issue:** `migrateAdminSettingsFile` does a check-then-insert (`select 1 … id = 1`, then `insert`) in a plain transaction with no advisory lock. `bootstrapStorage` calls it before taking `FIRST_START_LOCK`. Two processes booting at once each see no row:
- if both reach the insert, the second blocks on the PK and then fails with 23505. `toStorageError` maps that to a generic 500, so boot fails with "The studio database rejected the change".
- if the winner has already committed and renamed the file, the loser takes the "already migrated" branch, and its unguarded `fs.renameSync(file, …)` throws ENOENT, which also aborts boot.

The "existing row" branch also renames any leftover `admin-settings.json` to `admin-settings.migrated-*` even when its content differs from the database (an operator-restored file), with only a warning.
**Failure scenario:** on kylo-ren, systemd starts the studio while an MCP client spawns `mcp-stdio.ts` against the same `DATABASE_URL` and `DATA_DIR`. One of them refuses to start, with a misleading error. No data is lost, and a restart recovers, so this is graded Warning, not Critical.
**Fix:** run the admin migration inside the same `FIRST_START_LOCK` transaction, or take `pg_advisory_xact_lock(FIRST_START_LOCK)` at the top of the `migrateAdminSettingsFile` transaction. Use `insert … on conflict (id) do nothing returning id` to decide who migrated. Tolerate ENOENT on rename. When the row already exists and the file's content differs, rename the file to `admin-settings.superseded-*` instead of `migrated`.

### A-WR-04: The runtime role can tamper with migration bookkeeping and rewind the change sequence

**File:** `deploy/postgres/provision.sql:26-27, 30-31`
**Issue:**
- **Migration bookkeeping:** the default privileges and the `grant … on all tables` give the app role SELECT/INSERT/UPDATE/DELETE on every table in `studio`. That includes `studio.schema_migrations`, which `runMigrations` creates as the owner role, so the default privileges apply. The runtime only needs SELECT there.
- **Sequences:** `grant usage, select, update on sequences` lets the app call `setval`. Runtime code only needs `nextval`, which USAGE covers.

**Failure scenario:** these require a buggy or compromised runtime, but they are exactly the escalation paths least-privilege (D-02) is meant to close.
- A stray `setval('studio.change_seq', 1)` makes every later write get a `change_seq` at or below what clients already hold. Every editor's feed then silently skips all new changes, the same kind of failure as A-CR-01 but global.
- An `insert into studio.schema_migrations` with the next version's public checksum makes `db:migrate` skip that migration while `assertSchemaCurrent` reports the schema as current.

**Fix:**
```sql
alter default privileges for role :"owner" in schema studio grant usage on sequences to :"app";
grant usage on all sequences in schema studio to :"app";
-- after migrations create it (or in 0001/0002 run by owner):
revoke insert, update, delete on studio.schema_migrations from :"app";
```
Then add both checks to `scripts/db-provision-rehearsal.ts`: `setval` fails with 42501, and an insert into `schema_migrations` fails with 42501.

## Info

### A-IN-01: A failure in the post-commit cursor query reports a committed batch as failed

**File:** `server/db/workspaceRepository.ts:198, 200`
**Issue:** `currentCursor(sql)` runs after the transaction has committed, on a fresh pool connection. If it fails (pool exhausted, connection reset), `applyWriteBatch` throws a 503 even though the writes are durable. `failBatch` then creates "rejected" drafts and reverts the local copy of saved edits. A refresh brings the values back, but the user sees false rejections. This goes away with the A-CR-01 fix. Otherwise, compute the cursor inside the transaction or treat a failure as non-fatal.

### A-IN-02: The change feed assembles run children outside the statement snapshot

**File:** `server/db/workspaceRepository.ts:208-225`
**Issue:** the feed rows come from one statement, while `loadRunChildren` runs separate statements that can see a newer commit. A run is delivered with `version` V but telemetry, feedback or receipts from V+1. This self-heals because V+1 arrives on the next page or poll, but the client briefly holds a value that does not match its version. Wrap the feed in `sql.begin('isolation level repeatable read read only', …)` as `readSnapshot` does.

### A-IN-03: Migration and import silently drop receipts with an empty id and collapse duplicate ids

**File:** `server/db/runRows.ts:57-62, 67-71`
**Issue:** the workspace schema allows `receipts[].id` as `z.string().max(200)`, so `''` is valid. `upsertReceipts` skips id-less receipts with only a warning. Duplicate ids within one run are upserted onto one row, so the last one wins. Either way the record is lost without the D-11 refusal and record-id log. Prefer to refuse. Alternatively, give the record a deterministic id (for example a hash of platformId, externalPostId and publishedAt) and log the topic id.

### A-IN-04: Run delete leaves receipts live, and receipts can be recorded for a missing or deleted run

**File:** `server/db/workspaceRepository.ts:121-124, 265-275`; compare `server/db/replaceWorkspace.ts:99-102`
**Issue:**
- `persistItem` soft-deletes the run row but not its `publish_receipts`, unlike replace-all, and receipts have no FK. A later `create` for the same topic id resurrects the tombstone (`deleted_at = null`), and `assembleRun` re-attaches the old receipts to the fresh run.
- `recordPublishReceipts` inserts receipts when the run is missing or deleted and reports `inserted > 0`, but bumps no `change_seq`, so editors never see them on the feed.

Topic ids come from monotonic reservations, which keeps this rare. Tombstone the receipts in the run-delete branch. In `recordPublishReceipts`, lock the run row with `for update`, and log and return `version: null` when the run is not live.

### A-IN-05: Lock waits and out-of-range cursors map to the wrong HTTP errors

**File:** `server/db/errors.ts:21-24, 54-55`; `server/db/workspaceRepository.ts:206`
**Issue:**
- `statement_timeout` (30 s by default) also bounds `pg_advisory_xact_lock` waits. A writer queued behind a long import gets 57014 and a generic non-retryable 500. 57014, 40001 and 40P01 should map to a retryable 503.
- The cursor regex allows 19 digits, so a value above 9223372036854775807 reaches the `::bigint` cast. That is a 22003 and a 500 instead of a 400. Use `BigInt(since) <= 9223372036854775807n`.

### A-IN-06: The backup tick needs two pool connections and deadlocks with `DATABASE_POOL_MAX=1`

**File:** `server/db/workspaceExport.ts:84`, called from `server/backupScheduler.ts:36-42` (outside Area A)
**Issue:** `runScheduledBackup` holds a transaction connection while it holds `BACKUP_LOCK`, then calls `writeWorkspaceBackup(sql, …)`. That calls `readSnapshot(sql)`, which opens a second `sql.begin`. `intEnv` allows `DATABASE_POOL_MAX=1`. In that case the inner begin waits forever for the only connection, which the outer transaction holds, and every other request hangs behind it. Fix: pass the outer `tx` through, or clamp the pool minimum to 2.

### A-IN-07: The provisioning instructions put production passwords on the command line

**File:** `deploy/postgres/provision.sql:4-7` (and `scripts/db-provision-rehearsal.ts:85-89` for throwaway passwords)
**Issue:** `psql -v owner_password=<hex> -v app_password=<hex>` exposes the secrets in `/proc/<pid>/cmdline`, which `ps` shows, and in shell history on kylo-ren. Document `\prompt` or reading them from a file instead, for example `\set app_password \`cat /root/mm_app.pw\``. Another option is to create the roles without passwords and then run `\password`.

---

_Reviewed: 2026-12-17T05:09:52Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard (deep on concurrency/transactions)_
