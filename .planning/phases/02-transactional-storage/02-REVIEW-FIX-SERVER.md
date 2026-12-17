---
phase: 02-transactional-storage
part: server/storage
fixed_at: 2026-12-17T05:34:43Z
review_path: .planning/phases/02-transactional-storage/02-REVIEW.md (A and B areas)
base: 1ad1cd6
iteration: 1
findings_in_scope: 22
fixed: 22
skipped: 0
status: all_fixed
---

# Phase 2: Code Review Fix Report (server/storage side)

**Source review:** 02-REVIEW.md, 02-REVIEW-A.md, 02-REVIEW-B.md
**Scope:** CR-2 and every server/storage Warning, plus Info items A-IN-03, A-IN-05, A-IN-06, A-IN-07, B-IN-01, B-IN-05, B-IN-06, B-IN-07, B-IN-09, B-IN-10. Client-side findings (CR-1, CR-3, C-*) belong to the parallel client fixer. The batch response shape is unchanged.
**Findings judged invalid:** none. Every in-scope finding was confirmed against the code before it was fixed. Where possible, each new test was also run against the pre-fix file and failed there (marked "red on old code").

## Gates (final tree)

| Gate | Result |
|---|---|
| `npm run lint` (tsc --noEmit) | exit 0 |
| `npx vite build` | exit 0 (only the existing chunk-size warning) |
| `npm test`, run 1 | 351/351 pass (18.6 s); baseline was 315 |
| `npm test`, run 2 | 351/351 pass (18.6 s) |
| `npm run test:render` | 5/5 pass |
| `npx tsx scripts/db-provision-rehearsal.ts` | exit 0, 26 PASS, 0 FAIL (run twice) |
| Leftover objects | no `mustangmation_test_*` / `mustangmation_e2e_*` databases and no `mm_rehears*` roles on local PG 17 |

All tests used local host PG 17 (claude_dev) and testDb-harness databases only. No real paid provider was called.

## Idempotency semantics after this fix (one place to read them)

- **Lifetime:** the key follows the handler, not the socket. A client disconnect does not release it. The heartbeat runs until the handler produces its outcome, and the outcome is stored even if nobody is still listening.
- **Ordering:** the outcome is stored (with a 100/400/1600 ms retry) *before* the response is sent. A client that sees a response can therefore always replay it. Bookkeeping failures go through `logSwallowedError`.
- **Fencing:** each hand-out gets a fresh `owner` uuid, on first insert or on a lock-lapse takeover. Heartbeat, complete and release only act when the owner matches, and complete only settles `in_progress` rows. The heartbeat also extends `expires_at`. Neither the sweep nor `begin` deletes an in-progress row whose lock has not lapsed.
- **Spend (B-WR-01):** call `markIdempotencySpent()` (`server/idempotencySpend.ts`, AsyncLocalStorage) right after a paid or irreversible step.
  - Before the spend, a 5xx/408/429 releases the key.
  - After the spend, every outcome is stored, failures included. The stored failure carries `retryable: false`, so a same-key retry replays it and does not pay again.
  - Where the paid result can still be returned, it is: TTS answers 200 with `audioSaved: false`, and render-headless answers 200 with `artifactRecorded: false`.
- **What gets stored:**
  - **Stored:** successful results; non-transient 4xx (except EDIT_CONFLICT); any outcome after a spend.
  - **Released:** EDIT_CONFLICT (MCP), and MCP `isError` results when nothing was spent.
  - **compact/expand:** applied only to bodies with status < 300.

## Fixed Issues

### A-WR-01: Idempotency takeover fencing, heartbeat expiry, sweep
**Commit:** c5dd6b3
**Files:** `server/db/migrations/0002_idempotency_owner.sql` (new; forward-only, additive), `server/db/idempotency.ts`, `server/idempotency.ts`, `server/db/idempotency.test.ts`, `server/db/migrate.test.ts`
**Applied fix:**
- Added an `owner uuid` column and `IdempotencyLease`.
- `begin` returns `{ state: 'new', owner }`.
- extend, complete and release require the owner. complete also requires `state = 'in_progress'` and returns whether it stored.
- The heartbeat sets `expires_at = greatest(expires_at, now() + ttl)`.
- The sweep and `begin`'s expired-row delete only remove rows that are `completed` or whose lock has lapsed.

**Verified:** new tests cover:
- a stale executor's extend, complete and release cannot touch the new owner's row;
- a live in-progress row past its TTL survives both the sweep and `begin`;
- the heartbeat refreshes the expiry.

### CR-2 (A-CR-02 = B-CR-01) + B-IN-05: Client disconnect released the key; completion was fire-and-forget
**Commit:** 0cb2c33
**Files:** `server/idempotency.ts`, `server/idempotency.test.ts`
**Applied fix:**
- The middleware no longer settles on `'close'`. It settles from the handler's own `res.json`, or from `res.end` when there is no JSON body.
- The completion is awaited, with retries, before the original `res.json` sends the response.
- On a disconnect it only logs an info line.
- `runIdempotentTool` retries its bookkeeping the same way. A failed completion is no longer turned into a released key.

**Verified:** abort-mid-request test. The retry gets 409 IN_PROGRESS while the handler runs, then the 200 replay, and the handler ran exactly once. Red on old code. A second test checks the row is `completed` before the response arrives.

### B-WR-01: Post-payment 5xx released the key
**Commit:** 089f02a
**Files:** `server/idempotencySpend.ts` (new), `server/idempotency.ts`, `server/pipelineRoutes.ts`, `server/headlessRenderer.ts`, `server/mcpServer.ts`, `server/routeRecording.ts`, plus tests
**Applied fix:** the spend marker, with the semantics described above. Where it is called:
- after every paid provider call in the routes and MCP tools;
- in `renderHeadlessMaster`, after generated TTS, after caption transcription, and after the finished master.

Route changes:
- TTS now validates `topicCode` before paying. A WAV write failure returns the audio with `audioSaved: false`.
- render-headless (topicCode path) uses the new `recordArtifactWithRetry` and answers `artifactRecorded: false` instead of 503.
- MCP stores a post-spend failure as a replayable `__error` with `retryable: false`. A raw error is stored as a fixed 500 message, so no path text leaks.

**Verified:**
- A middleware test and a tool-runner test: a spent 503 is stored, the replay matches, and the handler ran once.
- A route-level test: render 503 after spend is stored and replayed, rendered once.
- `recordArtifactWithRetry` unit test.

### B-WR-02: Import compact/expand applied to error responses
**Commit:** 98e0e9d
**Files:** `server/idempotency.ts`, `server/workspaceRoutes.test.ts`
**Applied fix:** `compact` runs only when status < 300, and `expand` only when a replay has status < 300.
**Verified:** a replayed 428 and a replayed 400 from `/api/workspace/import` return the original `error` and no `snapshot`. Red on old code.

### B-WR-03: MCP EDIT_CONFLICT and isError results cached under the key; WAV overwritten before commit
**Commit:** 87db13b
**Files:** `server/idempotency.ts`, `server/mcpServer.ts`, `server/mcpServer.test.ts`, `server/idempotency.test.ts`
**Applied fix:**
- `runIdempotentTool` releases the key on `EDIT_CONFLICT`.
- It also releases on a soft failure, via a new `store` predicate (MCP passes `isError !== true`), unless a paid step already ran.
- The conflict hint now says reusing the idempotencyKey is fine.
- `synthesize_voiceover` writes the WAV to a hidden temp file in the topic directory and renames it over the voiceover only after the commit succeeds. The temp file is removed in a `finally`.

Not done (documented, optional item 3 of the review): the conflict result does not include the generated payload. A same-key retry after a conflict regenerates and pays again. The generation was based on data that changed, so re-running is the intended behaviour.

**Verified:**
- The same-key retry after an EDIT_CONFLICT succeeds, and no key row is left behind.
- An `isError` result leaves no key row.
- Unit tests cover conflict release (even after spend) and soft-fail release.
- The voiceover temp-then-rename was verified by code review only: MCP providers are not injectable, so there is no paid-call-free test path.

### B-WR-04: No route-level replay-once or abort test
**Commits:** b71e474 (prep: routes moved unchanged into `registerPipelineRoutes(app, providers)` in `server/pipelineRoutes.ts`; `server.ts` now just mounts it), 8872408 (tests)
**Files:** `server.ts`, `server/pipelineRoutes.ts` (new), `server/pipelineRoutes.test.ts` (new)
**Applied fix:** a table-driven test over 11 paid routes with stub providers:
- script, storyboard, critic, tts, transcode, render-headless, scene-clips, publish-package, feedback, publish/all and publish/:platform;
- each route gets the same key twice; the provider must be called once, and the second response must carry `Idempotent-Replayed: true` with an identical body.

Additional cases:
- publish receipts are recorded exactly once;
- abort mid-TTS, then retry (polling 409) gets the replay, with the provider called once;
- a 5xx after a paid render is stored;
- a bad topic code never reaches TTS.

`media.upload` is not in the table: `handleMediaUpload` streams the body and calls no paid provider.
**Verified:** 15/15 pass. No real provider calls.

### B-WR-05 (= A-IN-06): Backup needed a second pool connection
**Commit:** 3ec3523
**Files:** `server/db/workspaceRepository.ts` (`readSnapshotIn`), `server/db/workspaceExport.ts` (`exportWorkspaceIn`, `writeWorkspaceBackupIn`), `server/backupScheduler.ts`, `server/backupScheduler.test.ts`
**Applied fix:**
- The scheduler exports through its own transaction, which it now opens as REPEATABLE READ. The cursor and the file are one snapshot, on one connection.
- `exportWorkspace` reads the data and the unknown keys in one snapshot.

**Verified:** a pool `max: 1` test completes within the timeout and the connection is free afterwards. Red (deadlock) on old code.

### A-WR-02 (= B-IN-10): Pre-import snapshot taken outside the lock
**Commit:** be3e083
**Files:** `server/db/workspaceImport.ts`, `server/db/workspaceExport.test.ts`
**Applied fix:** the import transaction takes FIRST_START_LOCK, then WRITER_LOCK, then writes the snapshot through `writeWorkspaceBackupIn(tx)`, then replaces. Lock order is unchanged: FIRST_START before WRITER.
**Verified:**
- The test holds WRITER_LOCK in a transaction that has a pending write.
- It proves no pre-import file appears while the lock is held.
- After release, it finds the write in the snapshot.
- Red on old code.

### A-WR-03 (= B-IN-06): Admin settings migration outside FIRST_START_LOCK; un-imported file renamed "migrated"
**Commit:** 597a74e
**Files:** `server/adminSettingsStore.ts`, `server/adminSettingsStore.test.ts`
**Applied fix:**
- `pg_advisory_xact_lock(FIRST_START_LOCK)` inside the migration transaction.
- `insert … on conflict (id) do nothing returning id` decides which process imports.
- An existing row is compared with the file (canonical JSON of settings and ciphertext):
  - equal: an interrupted rename, so the file is renamed `migrated`;
  - different: renamed `admin-settings.superseded-*`, with a warning and a hint, and not loaded.
- ENOENT on rename is tolerated.

**Verified:** two concurrent migrations on separate pools produce one import, no error, and exactly one `migrated` file (red on old code). The superseded case is red on old code. The matching-leftover case passes.

### B-WR-06: Admin settings refresh unordered and inconsistent
**Commit:** 1d79608
**Files:** `server/adminSettingsStore.ts`, `server/adminSettingsStore.test.ts`
**Applied fix:**
- Each load takes a monotonic generation when it starts. It is applied only if no later-started load was applied first.
- Both tables are read in one REPEATABLE READ read-only transaction.
- The test reset discards loads still in flight.

**Verified:** a slow tick that read the old credential resolves after a revoke, and the revoked key stays gone.

### B-WR-07: dotenv banner on mcp-stdio stdout
**Commit:** ce51dda
**Files:** `mcp-stdio.ts`, `server/loadEnvQuiet.ts` (new), `server/mcpStdio.test.ts` (new)
**Applied fix:** the first import is `./server/loadEnvQuiet`. It calls `dotenv.config({ quiet: true })` with `console.log` pointed at stderr for the duration of the load, so a `DOTENV_CONFIG_QUIET=false` inside the .env cannot bring the banner back.
**Verified:**
- The test spawns `mcp-stdio.ts` in a temp directory whose `.env` holds a test-DB `DATABASE_URL`, a temp `DATA_DIR` and `DOTENV_CONFIG_QUIET=false`.
- It sends `initialize` and `ping` and asserts stdout is exactly two JSON-RPC lines.
- Red on old code.

### A-WR-04 + A-IN-07: Runtime role could setval or write schema_migrations; passwords on the psql command line
**Commit:** 7d51985
**Files:** `deploy/postgres/provision.sql`, `server/db/migrate.ts`, `scripts/db-provision-rehearsal.ts`, `HANDOFF.md` (§7 runbook line)
**Applied fix:**
- **Sequences:**
  - default privileges and existing sequences now grant `usage` only, which allows nextval;
  - the older `select, update` grants are revoked for databases provisioned before this change.
- **Migration bookkeeping:**
  - `runMigrations` revokes INSERT/UPDATE/DELETE/TRUNCATE on `studio.schema_migrations` from every grantee except the owner on each run, using `aclexplode`;
  - `provision.sql` does the same when re-run after migrations;
  - SELECT stays, because `assertSchemaCurrent` runs as the app role.
- **Passwords:**
  - read from `MM_OWNER_PASSWORD` / `MM_APP_PASSWORD` via `\getenv` (psql 15+), with a 16-character minimum; the script refuses to create a role without one;
  - roles and the database are created only when missing, so the script can be re-run (existing passwords are not reset);
  - the runbook uses root-only password files.
- **Rehearsal:** now passes the passwords through the environment.

**Verified:** rehearsal run twice, 26 PASS each time. It checks that:
- setval, `ALTER SEQUENCE`, and insert/update/delete on `schema_migrations` fail with 42501 after migrations and again after re-provisioning;
- the runtime role still reads a current schema;
- identity-column inserts (`render_artifacts`) still work;
- provisioning without passwords refuses and creates no roles;
- the throwaway database and roles are gone afterwards.

### A-IN-03: Empty or duplicate receipt ids silently dropped on migrate/import
**Commit:** 326345f
**Files:** `server/db/runRows.ts`, `server/db/workspaceExport.test.ts`
**Applied fix:** in replace mode (migration and import), `upsertReceipts` throws a 400 for an empty id or a duplicate id. `replaceWorkspaceData` reports it as `run id N`, so the whole document is refused (D-11). Live publishing (prepend mode) still skips id-less receipts with a warning, because it must never fail after a post went out.
**Verified:** duplicate and empty receipt ids are both refused with "run id 13", and the database is unchanged.

### A-IN-05: Lock and statement timeouts gave a non-retryable 500; out-of-range cursor gave a 500
**Commit:** cbd9b16
**Files:** `server/db/errors.ts` (`StorageBusyError`: 503, `STORAGE_BUSY`, retryable), `server/db/workspaceRepository.ts`, `server/db/errors.test.ts` (new)
**Verified:**
- A real 57014 (statement_timeout), and raised 40001 and 40P01 errors, all map to a retryable 503.
- Cursor `9999999999999999999` returns 400. The bigint maximum still works.

### B-IN-01: Malformed-key 400 had no code; separate serializer
**Commit:** 895f26d
**Files:** `server/idempotency.ts`, `server/idempotency.test.ts`
**Applied fix:** `IdempotencyKeyInvalidError` (code `IDEMPOTENCY_KEY_INVALID`). All middleware error bodies go through `formatApiError`.
**Verified:** HTTP and MCP tests assert the code.

### B-IN-07: Compose healthcheck over the socket; studio not restarted
**Commit:** ee20a30
**Files:** `docker-compose.yml`
**Applied fix:**
- `pg_isready -h localhost …`, over TCP, which is unavailable during initdb.
- The studio uses `restart: "on-failure:5"`. It is bounded, so a deliberate startup refusal does not loop forever.

**Verified:** `docker compose config -q` passes. No containers were started.

### B-IN-09: .env.example restore command missing --replace-all
**Commit:** 50e98bd
**Files:** `.env.example`
**Verified:** the command now matches the refusal message in `server/db/firstStart.ts` and the `db-import.ts` usage.

## Deferred (left unfixed by instruction)

| ID | Summary |
|---|---|
| A-IN-01 | Post-commit cursor query failure reports a committed batch as failed. This is tied to the client-side CR-1 cursor fix, and the batch response shape is untouched here. |
| A-IN-02 | Change feed assembles run children outside the statement snapshot. |
| A-IN-04 | Run delete leaves receipts live; receipts can be recorded for a missing or deleted run. |
| B-IN-02 | Replayed bodies carry the original request's correlationId. |
| B-IN-03 | A TTS replay returns whatever WAV is currently on disk. |
| B-IN-04 | On shutdown, keys are released through a reopened pool. The release-on-close path no longer exists after CR-2, but `getSql()` after `closeSql()` still reopens. |
| B-IN-08 | render-headless topicId range validation and raw-message exposure in `recordArtifactOrFail`. |
| B-IN-11 | The `media.upload` request hash does not cover the uploaded bytes. |

## Notes for the orchestrator / deploy

- **New migration 0002:** the new build refuses to boot (assertSchemaCurrent) until `npm run db:migrate` has applied it. It is additive (`add column`) and passes the destructive-statement guard.
- **Response timing:** idempotent responses are now sent after the key is stored. That adds one DB round trip, or up to about 2.1 s of retries if the DB is failing at that moment.
- **Handlers that never end:** a handler that never ends its response keeps its key locked (heartbeating) for as long as the process lives. This was already true for connected clients, and it is now also true after a disconnect, which is the point of CR-2.
- **psql version:** `provision.sql` now needs psql 15 or newer, for `\getenv`.

---

_Fixed: 2026-12-17T05:34:43Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
