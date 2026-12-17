---
phase: 02-transactional-storage
audited_at: 2026-12-17
head: 8f2f038
code_head: 279b4f7
base: 2120d43
asvs_level: 1
block_on: high
threats_total: 71
threats_closed: 71
threats_open: 0
unregistered_flags: 0
findings: { high: 1, medium: 1, low: 3, info: 5 }
status: secured
remediated_at: 2026-12-17
remediation_commits: [8196739, 226d2e5, cef23b7, 92e3dd8]
---

# Phase 02 Security Verification

> **Remediation update (2026-12-17).** SEC-02-01 (HIGH) is fixed in `8196739` and SEC-02-02 (MEDIUM) in `226d2e5`, both with regression tests written first and seen failing (RED) before the fix. L-02 is fixed in `cef23b7` (also closes I-03), L-01 is corrected in the docs in `92e3dd8`, and L-03 is accepted (test-only). T-02-09, T-02-12 and T-02-43 are now CLOSED: 71/71 threats closed. Gates after the fixes: `npm run lint` 0 errors, `npx vite build` OK, `npm test` 405/405 twice on host PG 17 with no leftover test databases, `npm run test:render` 5/5, and `npx playwright test` 17/17 (acceptance 1, concurrent-editors 4, failure 3, harness 1, import-dialog 1, visual 7). The original audit text below is kept; the rows and findings it changes are marked.

Mitigations were verified against the code, not against the SUMMARYs. Line numbers refer to HEAD 8f2f038. The source is the same as at 279b4f7: 8f2f038 changes only HANDOFF.md, .env.example and 02-VERIFICATION.md. The threat register is the union of the `<threat_model>` blocks in 02-01 to 02-15-PLAN.md. That gives 71 unique IDs, T-02-01 to T-02-71. T-02-57 is declared in both 02-12 and 02-13 and is counted once.

Verification runs, all on the local machine:
- `npm test`: 385/385 pass against host PG 17 (claude_dev, throwaway `mustangmation_test_*` databases). No leftover test databases afterwards.
- Two reproductions for the open findings. The scripts are in the session scratchpad. SEC-02-01 used an in-process Express app with no database. SEC-02-02 used a throwaway test database, which was dropped afterwards.
- No production host was contacted and no `.env` was read.

## Threat Register

| ID | Category | Disposition | Status | Evidence |
|----|----------|-------------|--------|----------|
| T-02-01 | Tampering (SQL) | mitigate | CLOSED | All queries use postgres.js tagged templates. The only `unsafe` calls are below. `migrate.ts:81`: a constant DO block. `migrate.ts:131`: whole files from `MIGRATIONS_DIR` (`:9`) that match `FILE_RE` (`:26`). `testDb.ts:58,108`: the name is checked against `TEST_DB_NAME_RE` first (`:54,:105`). `db-provision-rehearsal.ts:59,188`: the role is checked against `ROLE_RE` (`:23,:56,:187`). Table names are fixed fragments (`workspaceRepository.ts:142,182`), never request input. |
| T-02-02 | Information disclosure | mitigate | CLOSED | `errors.ts:49-71` logs only sqlstate, severity, table, constraint, column and routine, and does not chain `cause`. postgres.js defines `query`, `parameters`, `args` and `types` as non-enumerable unless `debug` is on (`node_modules/postgres/src/errors.js:58-63`). No call site passes `debug`. Residual L-02 is closed in `cef23b7`: the logger strips PostgresError payload fields centrally. |
| T-02-03 | Elevation of privilege | mitigate | CLOSED | At runtime the server only runs `assertSchemaCurrent` (`server.ts:69`, `mcp-stdio.ts:18`, `migrate.ts:156-167`; read-only). DDL runs only through `scripts/db-migrate.ts:6`, using `DATABASE_MIGRATION_URL` and falling back to `DATABASE_URL`. `0001_initial.sql` contains no GRANT. |
| T-02-04 | Tampering (migration history) | mitigate | CLOSED | `migrate.ts:40` records a sha256 per file. `:118-123` refuses on a checksum mismatch or an unknown version. `:50-57` refuses destructive statements unless the first line is `-- destructive-ok:`. `:126-128` refuses CONCURRENTLY. All pending migrations run in one transaction under `MIGRATION_LOCK` (`:106-107`). |
| T-02-05 | DoS / data loss (test drop) | mitigate | CLOSED | `testDb.ts:105` checks the regex before any DROP. The sweep (`:114-132`) re-checks the regex and the 6 h age (`:126-127`) on every candidate. |
| T-02-70 | Tampering / data loss (pool under test) | mitigate | CLOSED | `pool.ts:31-41`: under `node --test` (`testNames.ts:5-7`), `getSql()` refuses any database name that does not match `TEST_DB_NAME_RE`. |
| T-02-06 | Information disclosure (.env.example / CI) | accept | CLOSED | See the Accepted Risks Log. `.env.example:19-23` contains no password. The CI `postgres:postgres` value is a throwaway service-container credential (`ci.yml`). |
| T-02-07 | Tampering (server-owned / identity fields) | mitigate | CLOSED | `itemMerge.ts:20-29` rejects `$item`, identity fields and `stage5.receipts`. `:88-94` rejects server-owned fields on create. Sets are defined at `itemFields.ts:13-25`. `parseItemValue` re-checks identity (`workspaceSchema.ts:237-241`). |
| T-02-08 | Tampering (lost update) | mitigate | CLOSED | `itemMerge.ts:45-59`: a same-field change against a stale base becomes a conflict carrying yours, theirs and base. `:78-86`: delete against edit becomes a `$item` conflict. Last-writer-wins is limited to the fields listed at `itemFields.ts:31-33`. |
| T-02-09 | Denial of service (hostile input to canonicalJson) | mitigate | CLOSED (`8196739`) | Fixed: every JSON body nested deeper than 64 levels gets a 400 `JSON_TOO_DEEP` from an iterative guard (`requestLimits.ts` `jsonBodyGuard`/`jsonDepthExceeds`) before any route runs. MCP gets a JSON-RPC -32600. `canonicalJson` is depth-bounded (512) and throws a typed 400 `JsonTooDeepError`. `idempotent()` catches its own fingerprinting errors and `.catch()`es the whole async handler into `next(err)`. `server.ts` logs `unhandledRejection` instead of exiting. Tests: `server/serverResilience.test.ts` spawns the real `server.ts` on a throwaway DB, sends a 5,000-deep body to batch, import, pipeline/script, media/transcode and MCP, and checks for a 400 while `/api/health` stays 200. Also `requestLimits.test.ts`, `idempotency.test.ts` and `itemFields.test.ts`. *Original finding:* The stated mitigation does not hold. `canonicalize` is recursive (`itemFields.ts:46-56`), not iterative. The idempotency middleware hashes the raw, unvalidated body (`server/idempotency.ts:122-126`) outside any try/catch, inside an async Express 4 middleware. A body about 10 KB deep throws RangeError, the promise rejects with no handler, and the Node process exits. See **SEC-02-01 (HIGH)**. |
| T-02-10 | Information disclosure (labels) | accept | CLOSED | See the Accepted Risks Log. `itemFields.ts:263-276` and `:318-323` expose only titles, codes and field names an editor already sees. |
| T-02-11 | Tampering (lost update) | mitigate | CLOSED | `workspaceRepository.ts:164` takes WRITER_LOCK. `:168` reads with `SELECT … FOR UPDATE`. `:170` runs `mergeItem`. `:203` aborts the whole batch in atomic mode. |
| T-02-12 | Tampering (item values) | mitigate | CLOSED (`226d2e5`) | Fixed: `__proto__`, `constructor` and `prototype` are rejected as field names in any form (`isUnsafeFieldName`: plain, `stage.sub`, `has:`, `id:`) in `mergeItem` and in the route schemas. `applyFieldUpdates` and `canonicalize` write own properties via `defineProperty`, and the repository persists `parsed.value` (`workspaceRepository.ts`). Tests: the audit reproduction is rejected at the repository and route layers, the stored topic still validates, an item whose required field is only inherited is never stored without it, and valid writes still apply (`workspaceRepository.test.ts`, `workspaceRoutes.test.ts`, `itemMerge.test.ts`, `itemFields.test.ts`). *Original finding:* `parseItemValue` runs on every merged value (`workspaceRepository.ts:192`), but `:198` persists `outcome.value`, not the validated output. A change whose field name is `__proto__` sets the prototype of the merged object (`itemFields.ts:187-206`). Zod then validates the inherited properties, but only own properties reach jsonb. Reproduced end to end: a topic was stored without `title` and fails the schema. See **SEC-02-02 (MEDIUM)**. |
| T-02-13 | Repudiation / integrity (receipts) | mitigate | CLOSED | Live publishing appends with `on conflict … do nothing` (`runRows.ts:89-97`). Replace mode only soft-deletes (`runRows.ts:79-87`, `replaceWorkspace.ts:101`). `recordPublishReceipts` inserts receipts even when the run row is missing (`workspaceRepository.ts:270-289`). |
| T-02-14 | Denial of service (WRITER_LOCK) | accept | CLOSED | See the Accepted Risks Log. No provider call runs inside a writer transaction (`workspaceRepository.ts:161-211`). |
| T-02-15 | Information disclosure (error bodies) | mitigate | CLOSED | `pipelineService.ts:87-95` passes through only a `code` matching `/^[A-Z][A-Z_]{2,40}$/`, an object `details` and a boolean `retryable`. Workspace routes call `toStorageError` first (`workspaceRoutes.ts:69-72`). Anything else gets a fixed 500 (`pipelineService.ts:98-103`). |
| T-02-16 | Tampering (feed cursor) | mitigate | CLOSED | `workspaceRepository.ts:215` requires `^\d{1,19}$` and at most the bigint maximum. `:220-229` casts with `${since}::bigint`. |
| T-02-17 | Information disclosure (replay) | mitigate | CLOSED | The scope is `${scopeName}\|${user}` (`server/idempotency.ts:123,251`). The request hash covers method, `originalUrl` and the canonical body (`db/idempotency.ts:49-51`). A mismatch gives 422 (`:89`, `server/idempotency.ts:23-30`). Note: the studio has one account (`adminAuth.ts:86-88`), so every browser session shares one user scope. MCP HTTP (`mcp-bearer`, `server.ts:144`) and stdio (`mcp-stdio`, `mcpServer.ts:660`) are separate. |
| T-02-18 | Tampering (key format) | mitigate | CLOSED | `db/idempotency.ts:6`, enforced at `server/idempotency.ts:117,247`. DB CHECK at `0001_initial.sql:96`. |
| T-02-19 | DoS / duplicate spend | mitigate | CLOSED | TTL settings are clamped (`db/idempotency.ts:41-47`). The hourly sweep (`backupScheduler.ts:80-86`) skips live rows (`db/idempotency.ts:165-173`). The stored-body cap is at `:122`. A heartbeat extends lock and expiry with owner fencing (`server/idempotency.ts:67-75`, `db/idempotency.ts:139-151`, migration 0002). |
| T-02-20 | Information disclosure (logging) | mitigate | CLOSED | Only the scope name is logged (`server/idempotency.ts:70,169,174,207,270`). Keys, hashes and bodies are never logged. Bookkeeping errors are already `toStorageError` output. |
| T-02-21 | Spoofing (duplicate spend) | mitigate | CLOSED | Completed outcomes replay without running the handler (`server/idempotency.ts:134-143`). Only transient failures that occur before the spend release the key (`:166-172`, `idempotencySpend.ts:25-28`). The route-level replay-once tests (`pipelineRoutes.test.ts`) pass. |
| T-02-22 | Information disclosure (credentials) | mitigate | CLOSED | `adminSettings.ts:123-133` uses AES-256-GCM with a 12-byte nonce and the credential id as AAD. Decryption is at `:109-121`. The key comes from `STUDIO_SETTINGS_KEY` or the `DATA_DIR/admin-settings.key` file (`:73-96`) and is never written to the DB. The store holds only ciphertext (`adminSettingsStore.ts:128-142`; CHECK at `0001_initial.sql:115`). |
| T-02-23 | Information disclosure (logs) | mitigate | CLOSED | `adminSettingsStore.ts:78` logs through `toStorageError`. `:230-242` log the file name and credential count only. |
| T-02-24 | Tampering (concurrent admin saves) | mitigate | CLOSED | `adminSettingsStore.ts:113-120` reads with `SELECT … FOR UPDATE`. Each credential is its own row (`:134-136`). |
| T-02-25 | Tampering (legacy file) | mitigate | CLOSED | `adminSettingsStore.ts:197-202` checks credential id, base64 format and length. `:205-224` is one transaction under FIRST_START_LOCK. `:154-164` renames the file and never deletes it. A corrupt file causes a StartupRefusal (`:181-196`). |
| T-02-26 | Denial of service (DB outage) | mitigate | CLOSED | A failed refresh keeps the last snapshot (`adminSettingsStore.ts:73-80`). Writers get 503 (`:101-103`, `adminAuth.ts` `settingsAction`). Boot fails if the first load fails (`:87-93`). |
| T-02-27 | Spoofing (MCP bearer) | mitigate | CLOSED | `server.ts:30-41`: `timingSafeEqual` after a length check, over `getCredential('mcp')`. The refresh period is `ADMIN_SETTINGS_REFRESH_MS` (`adminSettingsStore.ts:94-98`). |
| T-02-28 | Tampering (stale overwrite) | mitigate | CLOSED | The client sends only per-item writes to `/api/workspace/batch` (`apiClient.ts:59`). Whole-document PUT returns 410 (`workspaceRoutes.ts:107-112`). |
| T-02-29 | Tampering (persisted batch) | mitigate | CLOSED | A replay passes through the same server validation and merge. 422 KEY_REUSED is not retryable (`workspaceSync.ts:73-81`), so the batch fails and becomes drafts (`:484-505`). |
| T-02-30 | Repudiation / duplicate spend (retries) | mitigate | CLOSED | `studioRequest.ts:41-44` retries only keyed requests and GETs, with the same key. `:70-75` polls on 409 IN_PROGRESS. |
| T-02-31 | Information disclosure (localStorage) | accept | CLOSED | See the Accepted Risks Log. The outbox record (`syncOutbox.ts:49-58`) holds only item writes, drafts and alerts, with no tokens. `publishAttempts` keeps only idempotency keys, in sessionStorage. |
| T-02-32 | Denial of service (polling) | mitigate | CLOSED | Polls every 12 s, only while the tab is visible (`syncTriggers.ts:4,23-26,34-40`). Operations are serialised through `enqueue` (`workspaceSync.ts:248-250`). Backoff steps up to 60 s (`:25`). |
| T-02-33 | Tampering / data loss (first start) | mitigate | CLOSED | `firstStart.ts:136-149`: one transaction plus FIRST_START_LOCK. `:150-160`: any failure rolls back and refuses. `:162-171`: the file is renamed only after commit and never deleted. |
| T-02-34 | Data loss (import) | mitigate | CLOSED | `workspaceImport.ts:45-57` writes the pre-import snapshot under FIRST_START_LOCK and WRITER_LOCK, and returns 503 without importing if that fails. Replacing soft-deletes (`replaceWorkspace.ts:92-101`). Confirmation: CLI `--yes` (`db-import.ts:72-75`); route 428 (`workspaceRoutes.ts:182-188`). |
| T-02-35 | Tampering (malicious document) | mitigate | CLOSED | Import validates through `prepareWorkspaceDocument`, which calls `parseWorkspacePayload` (`workspaceImport.ts:20-33`, `storage.ts:145-181`), and persists the validated output. jsonb goes through `sql.json` (`runRows.ts:11-13`). Render artifact names are checked against a regex (`replaceWorkspace.ts:31-32,112`). See I-05. |
| T-02-36 | Elevation / path traversal | mitigate | CLOSED | `workspaceExport.ts:87-118` uses `resolveConfinedPath`, a 0700 directory, files created 0600 with `wx`, and an atomic link or rename. `firstStart.ts:76,163` and `adminSettingsStore.ts:155,175` also use `resolveConfinedPath`. |
| T-02-37 | Tampering (`db:import --file`) | mitigate | CLOSED | `db-import.ts:35-44` checks lstat for a regular file (not a symlink), a `.json` extension and a 50 MB cap. The comment at `:34` documents that paths outside DATA_DIR are allowed for operators. |
| T-02-38 | Information disclosure (refusals) | mitigate | CLOSED | `firstStart.ts:114-130` names files and problems only. `storage.ts:118-135` gives errno-only reasons. Residual: `workspaceImport.ts:54` logs an fs `err.message`, which can include a DATA_DIR path, in the server log only. |
| T-02-39 | Tampering (id collision) | mitigate | CLOSED | `reserveId` runs under WRITER_LOCK (`workspaceRepository.ts:249-268`). The client calls `/api/workspace/ids` (`apiClient.ts:63`). |
| T-02-40 | Repudiation (publish retry) | mitigate | CLOSED | `publishAttempts.ts:66-83` keeps the key unless the outcome is definitive (below 500 and not an idempotency 409). The server replays the stored result. |
| T-02-41 | Denial of service (reservation spam) | accept | CLOSED | See the Accepted Risks Log. A reservation updates one counter row (`workspaceRepository.ts:261-262`) and needs a session. |
| T-02-42 | Spoofing (workspace routes) | mitigate | CLOSED | `server.ts:93-96` mounts `requireSession` and `sameOriginMutation` before `registerWorkspaceRoutes` (`:122`). |
| T-02-43 | Tampering (batch/patch/import bodies) | mitigate | CLOSED (`226d2e5`, `8196739`) | Fixed: the `field`/`expect` schemas refuse unsafe names, `create` values refuse unsafe top-level and run-stage keys, and an own `__proto__` key anywhere in a JSON body is a 400. That applies in `parseBody` and app-wide in `jsonBodyGuard` (`JSON_PROTOTYPE_KEY`), which covers import, pipeline and MCP over HTTP. Every merged value is persisted as Zod output. *Original finding:* The strict Zod request schemas with caps (`workspaceRoutes.ts:20-53`) and the 10 MB limit (`requestLimits.ts:46`) are present. The `field` string is not restricted (`:23`), however, and the per-item `parseItemValue` step can be bypassed (same root cause as T-02-12, **SEC-02-02**). |
| T-02-44 | Elevation of privilege (import) | mitigate | CLOSED | `workspaceRoutes.ts:175-196`: 428 without `confirm: 'replace-all'`, then the pre-import snapshot, then the import, all under `idempotent('workspace.import')`. Admin-only import is deferred to Phase 3 by plan. |
| T-02-46 | Information disclosure (backups) | mitigate | CLOSED | As T-02-36. The export reads only workspace tables and `studio_meta` (`workspaceExport.ts:25-41`), never `admin_*`. |
| T-02-47 | Denial of service (health / outage) | mitigate | CLOSED | `server.ts:102-120`: health check with a 2 s race, 503 on failure. `errors.ts:68-70` maps outages to 503. `backupScheduler.ts:51-54,82` swallow failures. See I-03 for a 500 path. |
| T-02-48 | Information disclosure (startup output) | mitigate | CLOSED | `server.ts:63-68,208-211` and `pool.ts:95` use fixed text, and DATABASE_URL is never printed. postgres.js URL parsing errors do not include credentials (`index.js:700-720`). |
| T-02-45 | Repudiation / duplicate spend (paid routes) | mitigate | CLOSED | `idempotent()` covers all 12 paid or record-creating routes (`pipelineRoutes.ts:63,87,108,130,170,172,198,242,330,351,437,455`). `markIdempotencySpent` follows each spend. A failed receipt write returns `receiptsRecorded: false`, not an error (`routeRecording.ts:60-82`). |
| T-02-66 | Tampering / path traversal (TTS replay) | mitigate | CLOSED | `routeRecording.ts:40`: `assertSafeTopicCode` plus `assertSafeFilename`, then `resolveArtifactFilePath`. The compacted body is also validated (`:25-26`). |
| T-02-67 | Information disclosure (receipt failure logs) | mitigate | CLOSED | `routeRecording.ts:77-80,104-107` log correlationId, topicId or topicCode, a count and the sqlstate. |
| T-02-68 | Denial of service (stored bodies) | mitigate | CLOSED | TTS is stored as `audioRef` (`routeRecording.ts:19-31`). Other bodies above the cap become `__notReplayable` (`db/idempotency.ts:122`), and a replay then returns 409 (`server/idempotency.ts:32-39`). |
| T-02-49 | Tampering (MCP lost update) | mitigate | CLOSED | MCP writes go through `commitWorkspaceEdit` (`mcpServer.ts:771,808,850,875,984,1031,1107,1199,1274,1355`), after `parseWorkspacePayload` for the save_* tools (`:1101,1193,1268,1349`). The edit is atomic and a conflict raises EDIT_CONFLICT (`workspaceRepository.ts:305-334`). |
| T-02-50 | Repudiation (MCP retries) | mitigate | CLOSED | `mcpServer.ts:621-625` calls `runIdempotentTool('mcp.'+tool, …)`. The scope includes the user (`server/idempotency.ts:251`; `mcp-bearer` and `mcp-stdio`). |
| T-02-51 | Tampering (renderer write-back) | mitigate | CLOSED | `headlessRenderer.ts:204-206` checks staleness before writing back. `:220-228` writes atomically with expectations on `RENDER_INPUT_FIELDS` (`:28`). |
| T-02-52 | Information disclosure (MCP errors) | mitigate | CLOSED | `mcpServer.ts:630-636,647,675` use `formatApiError`. stdio sends logs and boot errors to stderr (`mcp-stdio.ts:12,21-24`), and `loadEnvQuiet.ts` keeps dotenv quiet. |
| T-02-71 | Tampering (mcpTestHooks) | accept | CLOSED | See the Accepted Risks Log. `mcpServer.ts:380` is an empty object and no MCP input path sets it. |
| T-02-53 | Spoofing (MCP HTTP auth) | accept | CLOSED | See the Accepted Risks Log. The check is unchanged (`server.ts:30-41`). |
| T-02-55 | Tampering (App load path) | mitigate | CLOSED | The `mustangmation_studio_workspace_v1` localStorage read and write were removed from `App.tsx`. A load failure shows a blocking error (`workspaceSync.ts:26,152`). Only per-item diffs are sent. See I-04. |
| T-02-57 | Information disclosure (error panels) | accept | CLOSED | See the Accepted Risks Log. These panels show server-safe messages and correlation IDs only. |
| T-02-69 | Tampering (view state) | mitigate | CLOSED | `viewState.ts:13-29` validates the stored types and ranges. `workspaceView.ts:7-12` falls back to a live topic. View state is never sent to the server. |
| T-02-54 | Tampering (XSS in previews) | mitigate | CLOSED | `ConflictDraftsPanel.tsx:10-21,63,67` renders `<pre>` text truncated to 400 characters. A grep finds no `dangerouslySetInnerHTML` or `innerHTML` in `src`. |
| T-02-56 | Elevation / accidental data loss (Import) | mitigate | CLOSED | `ImportConfirmDialog.tsx:58` shows the counts and warns that all data is replaced. `apiClient.ts:75` sends the confirmation. The server enforces 428 and writes the snapshot. |
| T-02-58 | DoS / data loss (e2e DB lifecycle) | mitigate | CLOSED | Names are generated and regex-checked (`testDb.ts:47-51,54,105`). `e2e-db.ts:4-8` accepts only `e2e` names. The sweep uses the same regex and 6 h age. See L-03. |
| T-02-59 | Information disclosure (e2e env) | mitigate | CLOSED | `playwright.config.ts:60,118` blank the credential env vars. `:106` points DATABASE_URL at the throwaway DB. `e2e-db.ts:17-21` never prints URLs. |
| T-02-60 | Tampering (legacy removal) | mitigate | CLOSED | A grep finds no remaining `saveWorkspaceToDisk`, `loadWorkspaceFromDisk` or `getWorkspaceRevision` callers. The migration-input readers are covered by `firstStart.test.ts` and `storage.test.ts`. |
| T-02-61 | Elevation of privilege (runtime role) | mitigate | CLOSED | `provision.sql:56-81` grants DML, sequence USAGE only (setval/ALTER revoked) and SELECT only on `schema_migrations`. `migrate.ts:80-99` re-revokes writes on every run. The rehearsal checks 42501 for DDL, setval and bookkeeping writes (`db-provision-rehearsal.ts:115-128`). Host PostgreSQL only; compose differs, see L-01. |
| T-02-62 | Information disclosure (DB credentials) | mitigate | CLOSED | Compose requires `POSTGRES_PASSWORD` (`docker-compose.yml:8`). `.env.example` contains no password. `provision.sql` reads passwords with `\getenv` (`:22-49`). The HANDOFF cutover keeps the owner URL out of the unit. No `VITE_*` variable exists and `vite.config.ts` has no `define` or `loadEnv`. |
| T-02-63 | Information disclosure (compose network) | mitigate | CLOSED | The `postgres` service has no `ports:` entry (`docker-compose.yml:1-19`). |
| T-02-64 | Data loss (cutover) | mitigate | CLOSED | `HANDOFF.md:285-291`: `--check` on a copy, a full DATA_DIR copy, a one-transaction migration, operator-only steps, and a rollback note about post-cutover edits. |
| T-02-65 | Tampering (rehearsal cleanup) | mitigate | CLOSED | `db-provision-rehearsal.ts:23,71-82` uses names with an embedded epoch, regex-checked. The sweep (`:51-68`) drops only matching roles older than 6 h. |

Summary (after remediation): 71 CLOSED, 0 OPEN. At audit time it was 68 CLOSED and 3 OPEN (T-02-09, T-02-12, T-02-43), from two root causes now fixed in `8196739` and `226d2e5`.

## Findings

### SEC-02-01: Any signed-in session can crash the studio process with one small request (HIGH, CLOSED in 8196739, T-02-09)

- **Resolution (8196739):**
  - An iterative JSON depth guard (64 levels) runs after the body parsers and returns a JSON 400 with code `JSON_TOO_DEEP` and a correlationId. `/api/mcp` gets a JSON-RPC `-32600` envelope.
  - `canonicalJson` is depth-bounded and throws a typed 400. Its output is byte-identical for valid input, and the existing tests pass.
  - `idempotent()` cannot reject unhandled.
  - `server.ts` logs `unhandledRejection` and keeps serving.
  - RED to GREEN: `server/serverResilience.test.ts` first failed with `fetch failed` because the spawned server crashed. It now returns 400 on four idempotent routes and MCP, and `/api/health` stays 200.

- **Where:** `server/idempotency.ts:122-126` builds the `IdempotencyRef`, which calls `hashRequest`, then `canonicalJson`. That code sits outside any try/catch, inside `async (req, res, next) => …`.
- **Why it crashes:** Express 4.22 does not catch rejected promises from middleware. `canonicalize` (`src/utils/itemFields.ts:46-56`) and `JSON.stringify` recurse once per nesting level.
- **Reproduced:** A POST to `/api/workspace/batch` with `Idempotency-Key` and a body of 5,000 nested arrays (about 10 KB) through the real body parser and middleware gives `RangeError: Maximum call stack size exceeded`. Node exits with code 1. The trigger is under the default 10 MB limit, and `server.ts` installs no `unhandledRejection` handler.
- **Reach:** Every `idempotent()` route: workspace batch, patch, ids and import; all pipeline, media and publish POSTs. The caller needs a session cookie plus `X-Studio-Request: 1`.
- **MCP is not affected:** `runIdempotentTool` rejects into the MCP try/catch.
- **Impact:**
  - The whole server goes down for every editor.
  - In-flight renders and publishes are aborted. Their keys stay locked until the 900 s lock lapses.
  - Under compose, `restart: "on-failure:5"` leaves the studio down after five requests until an operator intervenes.
- **Rating:** CVSS 3.1 base is about 6.5 (AV:N/AC:L/PR:L/UI:N/A:H). It is rated HIGH because one cheap request takes down a shared, process-wide service in a multi-editor beta, and the registered mitigation claims protection it does not give.
- **Fix:**
  - Wrap the whole `idempotent()` body in try/catch, routing to `next(err)` or a 400.
  - Bound nesting depth before hashing, e.g. reject a JSON depth above about 64 in the body parser or in `hashRequest`.
  - Make `canonicalize` iterative or depth-limited.
  - Add a regression test, and consider a process-level `unhandledRejection` logger.

### SEC-02-02: A `__proto__` field name bypasses item schema validation (MEDIUM, CLOSED in 226d2e5, T-02-12, T-02-43)

- **Resolution (226d2e5):**
  - Unsafe field names are rejected in Zod (`fieldName` refine, `create` key check), in a raw-body `__proto__` scan and in `mergeItem`. All of these give a 400 or a `rejected` result with "The field name … is not allowed."
  - Merges never mutate prototypes: they write own properties via `defineProperty`.
  - The repository persists the schema-validated output.
  - Client merge code (`itemMerge.rebaseItem` and `applyFieldUpdates`) shares the fix. `workspaceDiff.ts` assigns only numeric IDs and fixed section names.
  - Import and MCP already persisted Zod output. They are now also covered by the app-wide `__proto__` guard, and MCP writes go through `applyWriteBatch`.
  - RED to GREEN: the repository and route tests failed first.

- **Where:** `fieldChange.field` is any string of 1 to 300 characters (`workspaceRoutes.ts:22-27`). `applyFieldUpdates` assigns `result[update.field] = update.next` (`itemFields.ts:203`; the run stage path is `:197`). For `__proto__` this sets the prototype of the merged object.
- **Why validation is bypassed:** `parseItemValue(outcome.value)` (`workspaceRepository.ts:192`) lets Zod read inherited properties, so validation passes. `persistItem(…outcome.value…)` (`:198`) then serialises own properties only.
- **Reproduced:** On a throwaway test DB, the batch `[{field:'__proto__', next:{...topic}}, {field:'title', base:topic.title}]` returned `applied`. The stored topic has no `title` and fails `parseItemValue`.
- **Variant:** `create` values pass through `z.record`, which has the same exposure.
- **Not affected:**
  - Global `Object.prototype` is not polluted (verified).
  - Import and MCP are not affected, because they persist Zod output.
- **Impact:**
  - An authenticated editor can persist items that violate the schema, for example missing required fields. Every editor's client then receives them.
  - Scheduled backups taken afterwards fail `db:import` validation, and `listValidBackups` skips them.
  - Recovery needs an older backup or a manual DB fix.
- **Fix:**
  - Reject `__proto__`, `constructor` and `prototype` as field names and as keys inside the `has:`/`id:` forms. Enforce this in the Zod `fieldChange` schema and in `rejectionFor`.
  - Persist the validated output (`parsed.value`), or build merged objects with `Object.create(null)` or `Object.defineProperty`.
  - Add a regression test.

### Low

- **L-01 (CLOSED, docs, `92e3dd8`): Compose runtime uses the bootstrap superuser.** README, HANDOFF, APPLICATION_ARCHITECTURE and the compose comment now say that Compose connects as the image's superuser for self-hosting and development, and point to `provision.sql` for least privilege. Compose behaviour is unchanged. *Original:* `docker-compose.yml:36` connects the studio as `mustangmation`, the official image's `POSTGRES_USER`, which is a superuser. The comment and HANDOFF say "owner role", which understates it. The least-privilege split (T-02-61) applies only to host PostgreSQL. No SQL injection was found, but any future injection would reach `COPY … TO PROGRAM` inside the DB container. Recommendation: document that this is a superuser, or add an initdb script that runs `provision.sql` and point `DATABASE_URL` at the app role.
- **L-02 (CLOSED, `cef23b7`): Some paths log a raw PostgresError through pino.** `logger.scrubSecrets` now drops `detail`, `where`, `hint`, `internal_query`, `query`, `parameters`, `args` and `types` from any PostgresError, including cause chains and any key, so every log path is covered. The two raw `readItem` calls go through `toStorageError`. `logger.test.ts` asserts that none of these fields is logged, either directly, through `logSwallowedError` (backup scheduler) or through `formatApiError`. *Original:* `backupScheduler.ts:52`, `formatApiError` (`pipelineService.ts:85-86,98`) for errors that were not wrapped (for example raw `readItem` in `pipelineRoutes.ts:203-204` and `headlessRenderer.ts:204`), and `server.ts:213` at boot. `query` and `parameters` are non-enumerable and are not logged. The enumerable `detail`, `where` and `hint` can be logged, and `detail` can quote key values (23505). Recommendation: pass these through `toStorageError` first.
- **L-03 (ACCEPTED, test-only): Playwright interpolates an unvalidated env value into a shell command.** See the Accepted Risks Log. *Original:* `playwright.config.ts:43,90` puts `process.env.E2E_DATABASE_NAME`, which an operator may set, into the webServer shell command before `e2e-db.ts` validates it. The value comes from the operator's own environment, so no trust boundary is crossed (test-only). Recommendation: check it against `TEST_DB_NAME_RE` in the config.

### Info

- **I-01: Pre-import snapshots are never pruned.** By design (`backupScheduler.ts:20-27`), but repeated imports from an authenticated session grow `DATA_DIR/backups` without bound. Each import can be up to 10 MB, or 200 MB with `STUDIO_JSON_LIMIT_MB`.
- **I-02: Idempotency scoping is per account, not per person.** The studio has one account (`adminAuth.ts:86-88`), so all browser sessions share the `admin` scope. Replay still requires the same random key and the same request hash, and the result goes only to an identity that can already read the data. Revisit when Phase 3 adds per-user accounts.
- **I-03 (CLOSED in `cef23b7`): Two raw `readItem` calls on render-headless.** `pipelineRoutes.ts:203-204` and `headlessRenderer.ts:204` call `readItem` without `toStorageError`. A DB outage there becomes a non-retryable 500 instead of a 503. This overlaps with deferred review item B-IN-08.
- **I-04: The legacy workspace copy stays in old browsers.** The localStorage key `mustangmation_studio_workspace_v1` is no longer read, but it is never removed. Browsers that used the old build keep a stale copy of workspace content (not credentials).
- **I-05: A looser filename regex in `replaceWorkspace.ts:31`.** `FILENAME_RE` allows `..` and a leading dot, unlike `assertSafeFilename`. It feeds only `render_artifacts` metadata. No file I/O resolves those names: download, probe and publish all re-run `assertSafeFilename`.

## Invariants Check (CLAUDE.md / HANDOFF section 6)

| Invariant | Result | Evidence |
|-----------|--------|----------|
| No shell interpolation | PASS (runtime) | The Phase 2 server code adds no `spawn` or `exec`. `db-provision-rehearsal.ts:94-97` uses `execFile('psql', [...])` with argv and passes passwords through env. Test-only exception: L-03. |
| File I/O via resolveConfinedPath / assertSafeTopicCode / assertSafeFilename | PASS | Backups `workspaceExport.ts:87-101`. Prune `backupScheduler.ts:22,26`. Renames `firstStart.ts:76,163` and `adminSettingsStore.ts:155,175`. TTS write `pipelineRoutes.ts:138,146`. TTS replay `routeRecording.ts:40`. MCP voiceover temp file `mcpServer.ts:868-871`. Artifact metadata `workspaceRepository.ts:295-296`. |
| Secrets server-side only, never `VITE_*` | PASS | A grep finds no `VITE_` in code or config, and `vite.config.ts` has no `define` or `loadEnv`. DB URLs live only in server env, `.env` or compose. HANDOFF now keeps the owner URL out of the systemd unit. |
| Credentials as AES-256-GCM ciphertext only in DB, key never in DB | PASS | `adminSettings.ts:123-133` (AAD = id). Key at `:73-96` (env or `DATA_DIR/admin-settings.key`, 0600 `wx`). DB CHECK `0001_initial.sql:115`. The legacy migration moves ciphertext unchanged (`adminSettingsStore.ts:192-224`). |
| Constant-time MCP auth | PASS | `server.ts:30-41` is unchanged; the token now comes from the DB-backed cache. |

## Additional Checks Requested

| Area | Result | Evidence |
|------|--------|----------|
| SQL injection (`unsafe` / identifiers) | PASS | See T-02-01. Dynamic table names are constant fragments. Cursor, ids and enums are validated before use. |
| Least-privilege `provision.sql` | PASS (host PG) / LOW (compose) | See T-02-61 and L-01. Additional: `revoke create on schema public from public`, `revoke all on database … from public` (no TEMP), and roles are created only when missing, so passwords are never reset. |
| Secrets in logs (PostgresError query/parameters) | PASS / LOW | `query` and `parameters` are non-enumerable, so they never serialise. `detail` and `where` can appear on unwrapped paths (L-02). Logger redaction from Phase 1 is still in place. |
| Import/Export as an exfiltration or overwrite vector | PASS | Requires a session and the same-origin header (`server.ts:93-96`). Export is a GET; CORS blocks cross-origin reads and it is sent as an attachment. Import needs `confirm: 'replace-all'` (428), writes a pre-import snapshot under lock, is idempotent and limited to 10 MB. Admin-only import is planned for Phase 3. See I-01. |
| Idempotency keys as cross-user replay | PASS | Scoped by route or tool and user, with a sha256 over method, URL and canonical body; a mismatch gives 422. See I-02 (single account). |
| localStorage outbox contents | PASS | Item writes, drafts and alerts only (`syncOutbox.ts:49-58`). Publish attempt keys are in sessionStorage. No tokens or credentials. |
| Backup permissions and confinement | PASS | 0700 directory and 0600 files with `wx`, confined paths, atomic link or rename, temp file removed in `finally` (`workspaceExport.ts:84-118`). |
| DB credentials in compose / .env.example / Dockerfile | PASS | Compose requires `POSTGRES_PASSWORD` with no default and publishes no DB port. `.env.example` has no passwords. The Dockerfile adds only `COPY scripts` and contains no credentials. |

## Accepted Risks Log

| ID | Risk | Rationale |
|----|------|-----------|
| T-02-06 | CI or example DB credentials | The CI password is a throwaway service-container value. `.env.example` holds no secrets. Scripts never print URLs. |
| T-02-10 | Item and field labels in messages | Labels show only titles and codes that signed-in editors already see. |
| T-02-14 | WRITER_LOCK serialises writers | Write transactions are short, with no provider calls inside, and the editor team is small. Documented in APPLICATION_ARCHITECTURE. |
| T-02-31 | Drafts in localStorage | This is content the editor already sees in the same browser profile. No credentials are stored client-side. |
| T-02-41 | ID reservation spam | A reservation only advances a counter, and the endpoint needs a session. |
| T-02-53 | MCP HTTP auth | The constant-time check is unchanged. Only the credential source moved, to the DB cache. |
| T-02-57 | Error panels | They show server-provided safe messages and correlation IDs only. |
| T-02-71 | `mcpTestHooks` | A test-only hook that is empty in production and not reachable from MCP input. |
| L-03 | Playwright `webServer` command interpolates `E2E_DATABASE_NAME` | This is test-only. The value comes from the operator's own environment, so no trust boundary is crossed, and `e2e-db.ts` validates the name against `TEST_DB_NAME_RE` before any DB action. Revisit if CI ever takes this value from untrusted input. |

## Unregistered Threat Flags

None. None of the 15 SUMMARY files has a `## Threat Flags` section. SEC-02-01 and SEC-02-02 fall under existing threats (T-02-09; T-02-12 and T-02-43).

## Gate

`block_on: high`. At audit time SEC-02-01 (HIGH) blocked the phase. After remediation (`8196739`, `226d2e5`, `cef23b7`, `92e3dd8`) no threats are open and no HIGH or MEDIUM findings remain, so the phase is **secured**. L-03 is accepted and the Info items are informational (I-03 is closed). A fresh `/gsd-secure-phase 02` run can confirm this independently.
