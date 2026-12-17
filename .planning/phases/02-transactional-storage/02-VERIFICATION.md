---
phase: 02-transactional-storage
verified: 2026-12-17T05:55:00Z
status: passed
score: 84/86 must-haves verified (roadmap SC 5/5, plan truths 79/81; 1 partial, 1 deferred human)
overrides_applied: 0
head: 279b4f7
gaps:
  - truth: "HANDOFF, APPLICATION_ARCHITECTURE and README describe the PostgreSQL storage model, endpoints, migration/refusal/restore procedures, backups and env vars (02-15). The kylo-ren cutover runbook must work as written."
    status: partial
    reason: "The storage model, endpoints, refusal, restore, backup and provisioning text is complete and matches the code. The kylo-ren cutover section (HANDOFF.md:285-291) would fail if an operator followed it as written, and it puts owner-role (DDL) credentials into the runtime service environment."
    artifacts:
      - path: "HANDOFF.md"
        issue: "Step 4 (lines 289) defines deploy as `npx vite build` and never runs `npm ci`. That matches the current kylo-ren update procedure (vite build + restart). Phase 2 adds the runtime dependency `postgres@^4.3.0` (package.json), which server/db/pool.ts, scripts/db-migrate.ts and scripts/db-import.ts all import. So step 1 (`db:import --check` on the new build), step 4 (`db:migrate`) and the service restart all fail with ERR_MODULE_NOT_FOUND."
      - path: "HANDOFF.md"
        issue: "Step 3 (line 288) adds DATABASE_MIGRATION_URL (owner role, DDL) to the systemd unit. The runtime never reads it: only scripts/db-migrate.ts:6 does, and server/db/pool.ts:18 reads DATABASE_URL only. Putting it in the unit gives the web process owner credentials it does not need, which weakens the D-02 least-privilege split. Step 4 also runs `npm run db:migrate` from the operator's shell. That shell does not inherit the unit's Environment=/EnvironmentFile=.apikeys, and the script only loads .env (dotenv/config), so it exits 1 with 'Set DATABASE_MIGRATION_URL (or DATABASE_URL)'."
      - path: "HANDOFF.md"
        issue: "Rollback (line 291) restores the pre-cutover DATA_DIR copy. It does not mention that edits and credential changes made after cutover live only in PostgreSQL and are lost, nor that the newest backups/workspace-*.json (Export = legacy workspace.json format) can be placed as workspace.json to carry them back."
      - path: ".env.example"
        issue: "Info: line 22 names the migration role `mustangmation_migrator`; provision.sql and HANDOFF use `mustangmation_owner`."
    missing:
      - "HANDOFF §7 cutover steps 1 and 4: run `npm ci` (npm only) on the new build before `db:import --check`, `db:migrate` and the restart."
      - "HANDOFF §7 step 3: put only DATABASE_URL (app role) in the unit. Step 4: pass the owner URL inline for the one migrate command, built from the root-only password file (e.g. `DATABASE_MIGRATION_URL=\"postgres://mustangmation_owner:$(sudo -A cat /root/mm_owner.pw)@localhost:5432/mustangmation\" npm run db:migrate`, same for `--status`). Do not persist it in the unit or .env."
      - "HANDOFF §7 rollback: say that post-cutover changes are only in the DB, and give the carry-back option (newest backups/workspace-*.json renamed to workspace.json; re-enter credentials changed after cutover)."
      - "Optional: align .env.example:22 role name with `mustangmation_owner`."
human_verification:
  - test: "kylo-ren production cutover (02-15 Task 3) per HANDOFF.md §7 'kylo-ren production cutover', after the runbook fix above"
    expected: "Log shows workspace migrated; workspace.migrated-*.json and admin-settings.migrated-*.json exist; Admin credential statuses and routing unchanged; /api/health shows database: ok; Topic 013 and a recently edited topic match; an edit in two browsers persists in both; a new backups/workspace-*.json appears"
    why_human: "Production operation on kylo-ren. Executors must not touch production, and the user deferred it until after review, security and PR merge."
  - test: "On kylo-ren, run `psql --version` before provisioning"
    expected: "psql 15 or later (provision.sql uses \\getenv)"
    why_human: "Production host tooling cannot be checked from this worktree"
---

# Phase 2: Transactional Storage Verification Report

**Phase goal:** Studio data lives in a relational database where concurrent editors and MCP clients never lose each other's updates.
**Verified:** 2026-12-17T05:55Z, worktree `/home/smudoshi/Github/UDC/Mustangmation-phase2` @ 279b4f7 (feature/phase-02-transactional-storage)
**Status:** gaps_found. The code meets the goal. The only gap is in the documentation of the deferred production cutover runbook.
**Re-verification:** No. This is the initial verification.

## Evidence I ran myself

| Gate | Command | Result |
|---|---|---|
| Type check | `npm run lint` (tsc --noEmit) | exit 0 |
| Unit/integration on real PG 17 | `TEST_DATABASE_ADMIN_URL=postgres://claude_dev@localhost:5432/postgres npm test` | 385 tests, 385 pass, 0 fail (18.8 s) |
| Frontend build | `npx vite build --outDir <scratch>` | built OK |
| Browser specs | `npx playwright test e2e/concurrent-editors.spec.ts e2e/import-dialog.spec.ts` | 5/5 passed (4 two-editor and 1 import-dialog) |
| Cleanup | `select datname from pg_database where datname like 'mustangmation_%'` | 0 rows after each run; working tree still clean |

Not re-run (already reported by the coordinator at 8da73d4): the full Playwright suite (17/17), `test:render` (5/5) and the provisioning rehearsal (26 PASS). I did not run the rehearsal, because it creates throwaway roles outside the testDb harness. I read its assertions instead (scripts/db-provision-rehearsal.ts:115-126). They check 42501 for CREATE/DROP/ALTER, setval, ALTER SEQUENCE and DML on schema_migrations.

## Goal Achievement: Roadmap Success Criteria

| # | Success criterion | Status | Evidence |
|---|---|---|---|
| SC1 | First start with an existing `workspace.json` (current, older or backup) puts all topics, runs, artifacts and receipts in the DB with no loss, and the original file is preserved | VERIFIED | server/db/firstStart.ts:136-149 imports in one transaction under FIRST_START_LOCK through replaceWorkspace.ts:34-127 (topics, pillars, runs with run_telemetry and run_feedback_actions children, publish_receipts, render_artifacts source 'migrated', sections, unknown top-level keys in studio_meta). The rename to `workspace.migrated-<ts>.json` comes after commit (:162-171), and an interrupted rename is finished on the next boot (:69-90). Older formats: storage.ts:145-182 merges the seed, backfills labels, strips ttsAudioBase64 and keeps extras; the schema uses `z.looseObject` throughout (workspaceSchema.ts:24-180), so nested unknown keys survive. Tests: "a current-format workspace.json migrates and the original bytes are kept in the renamed file" (deepEqual of the whole snapshot plus a byte-equal renamed file), "an older-format file migrates with defaults, backfilled labels and unknown keys preserved", "a backups/ copy placed as workspace.json migrates", "a corrupt workspace.json refuses startup, lists valid backups and leaves the file untouched", "a schema-invalid run refuses startup naming the run and a correlation id", "a NUL character rejected by PostgreSQL rolls back everything and names the run", "two concurrent bootstraps perform exactly one migration" |
| SC2 | Two editors and an MCP client writing simultaneously all keep their changes | VERIFIED | workspaceRepository.ts:161-211 (`withWriterLock`, `readItem(..., {forUpdate:true})`, `mergeItem`, version bump, change_seq). Tests: server/db/concurrency.test.ts "two editors and an MCP-path writer keep every change" (5 rounds), "20 concurrent single-topic edits…", "a same-field race yields exactly one applied write and one conflict", "10 concurrent ban list additions all land", "…delete and edit… $item conflict", "the change feed has no gaps while 30 writers run". MCP: "an editor batch and an MCP write to different items both survive", "save_storyboard clashing … returns EDIT_CONFLICT and saves nothing". Browser: e2e/concurrent-editors.spec.ts, 4/4 re-run by me |
| SC3 | Retrying with the same idempotency key creates no duplicates | VERIFIED | server/idempotency.ts (middleware, heartbeat :68-69, scope per route and user :123/:251) with owner fencing (migration 0002). Wired on all paid and record-creating routes: pipelineRoutes.ts:63,87,108,130,170,172,198,242,330,351,437,455 and workspaceRoutes.ts:123,133,152,175. MCP: mcpServer.ts:624 `runIdempotentTool`. Tests: "same key and body replays the original without re-running", "20 concurrent begins yield exactly one new", 11 route-level "…once per Idempotency-Key and replays the original", "publish records receipts exactly once across a replay", "a client abort mid-TTS does not release the key", "a replayed batch with the same Idempotency-Key applies nothing twice", "save_feedback_actions with applyImmediately is applied once per idempotencyKey" |
| SC4 | Export then import round-trips losslessly against the DB | VERIFIED | workspaceExport.ts and workspaceImport.ts:35-72 (pre-import snapshot taken under the writer lock, then replace-all in one transaction). Tests: "export, import, export is byte-identical and a pre-import snapshot of the first export is written", "export keeps today's format: top-level order, view fields, unknown keys preserved", "GET /export returns an attachment that round-trips through the schema", "POST /import needs confirmation, validates, snapshots and replaces", "an import with an empty or duplicate publish receipt id is refused whole" |
| SC5 | Stored credentials and OAuth tokens are AES-256-GCM encrypted at rest | VERIFIED | adminSettings.ts:109-133 (aes-256-gcm, 12-byte nonce, AAD = credential id, auth tag). The key comes only from STUDIO_SETTINGS_KEY or DATA_DIR/admin-settings.key (:73-96). The DB stores ciphertext only: `studio.admin_credentials.ciphertext` has a base64 CHECK (0001_initial.sql:113-117), and encryptedKeys is split out of the settings jsonb (adminSettingsStore.ts:192). OAuth tokens (youtubeRefreshToken, tiktokAccess/RefreshToken, IG/FB tokens) are CREDENTIALS entries (src/types/admin.ts:21-30) and go through the same path. Tests: "migration copies settings and ciphertext verbatim…", "every CREDENTIALS id is storable", "corrupt JSON and invalid ciphertext refuse startup…", "a credential save while storage is unavailable returns 503 with a correlationId and no secret" |

**Roadmap score:** 5/5

## Plan must-have truths (81)

| Plan | Truths | Status | Key evidence |
|---|---|---|---|
| 02-01 PG foundation | 8 | 8 VERIFIED | migrate.ts (advisory xact lock, checksum, `DESTRUCTIVE_OK_RE` :28/:54, schema_migrations DML revoke :77-95); pool.ts:38 test-name guard; testDb.ts sweep (6 h) and drop-verify; 0001 has all 13 tables with version and change_seq; ci.yml verify/render/e2e each have postgres:17 and TEST_DATABASE_ADMIN_URL (:22/35, :59/72, :97/110). Tests: "concurrent runMigrations calls apply 0001 exactly once", "an edited applied migration is refused with checksum mismatch", "a destructive migration without the header is refused", "getSql refuses a non-test database name under the test runner" |
| 02-02 Field model and merge | 7 | 7 VERIFIED | itemFields/itemMerge/workspaceDiff exports present. Tests: "same field, different values is a conflict that keeps the other changes", "keyed entries merge unless the same entry clashes", "editing a deleted or missing item conflicts on $item", LWW_FIELDS exactness test, "MCP save_publish_package style spread never touches receipts" |
| 02-03 Repository | 6 | 6 VERIFIED | See SC2. Feed is gap-free under WRITER_LOCK (listChangesSince :213-247). Receipts are append-only (recordPublishReceipts :270-289). formatApiError passes code/details through ("PATCH returns 409 EDIT_CONFLICT…") |
| 02-04 Idempotency | 6 | 6 VERIFIED | db/idempotency.ts TTL 24 h and lock 900 s (:43-44); heartbeat server/idempotency.ts:68; tests "same key with a different body is 422", "concurrent same-key request gets 409 retryable", "transient failures release the key; 409 and 4xx are stored", "runIdempotentTool keeps long tools locked…" |
| 02-05 Admin settings in DB | 6 | 6 VERIFIED | adminSettingsStore.ts (FOR UPDATE :115, rename to admin-settings.migrated-); tests "credentials are shared across clients, deletable, and refresh sees external changes", "a slow refresh that read old values never overwrites a newer refresh", "two processes migrating at once…", "a failure on the second credential insert rolls the whole migration back" |
| 02-06 Browser sync engine | 6 | 6 VERIFIED | workspaceSync.ts diffWorkspace :690/:699, rebaseItem :298/:543; syncTriggers.ts:4 `REFRESH_INTERVAL_MS = 12000` plus focus, online and visibility listeners (:54-58); viewState.ts in localStorage; outbox keeps keys across reload (CR-1/C-WR-03 fixes, regression tests) |
| 02-07 First start and Export/Import core | 6 | 6 VERIFIED | See SC1 and SC4. scripts/db-import.ts `--check` / `--replace-all [--yes]` |
| 02-08 Client reserved ids and idempotent publish | 4 | 4 VERIFIED | reserveWorkspaceId in AdminPillarsTopicsPanel.tsx:479/737, UploadVideoModal.tsx:202, App.tsx:215; VideoCatalogue.tsx:186 `topicId: entry.topic.id`; Stage5PublisherMonitor.tsx:141-143/177-179 topicId plus `publishAttemptKey`; tests "WR-06: … share one key", "the key survives a remount" |
| 02-09 HTTP endpoints and boot | 5 | 5 VERIFIED | workspaceRoutes.ts:98-175 (PUT → 410 at :107); server.ts:69-72 schema check → bootstrapStorage (admin migration first) → initAdminSettings, before listen (:186); health 503 (:102-111); SIGTERM closes the pool (:201-203); backupScheduler tests "a changed database gets one backup…", "pruning keeps the newest scheduled files and spares pre-import…", "concurrent scheduled backups write one file" |
| 02-10 Idempotent routes and recording | 4 | 4 VERIFIED | routeRecording.ts ttsReplayHooks and recordReceiptsWithRetry (pipelineRoutes.ts:446/468); recordArtifactOrFail (mediaUpload.ts:124, pipelineRoutes.ts:186); recordArtifactWithRetry for render (:225). Tests "tts compact stores a reference and expand restores identical audio", "receipts are recorded, retried and never throw". Note: routes moved from server.ts into server/pipelineRoutes.ts (registered at server.ts:124). Same behaviour. |
| 02-11 MCP and renderer on the DB | 7 | 7 VERIFIED | mcpServer.ts commitWorkspaceEdit ×10 incl. `stripView(parsed.workspace)` :1107/1199/1274/1355; headlessRenderer.ts:206-228 (expect on render inputs, 409 RUN_CHANGED) and recordRenderArtifact :218; mcp-stdio.ts:18-20 boot. Tests "save_script and an editor title change on the same topic merge; save_script never moves the view", "EDIT_CONFLICT is not stored under the idempotencyKey…" |
| 02-12 useWorkspaceSync cutover | 5 | 5 VERIFIED | useWorkspaceSync.ts loads only from fetchWorkspaceSnapshot (localStorage holds only the outbox and drafts); App.tsx:1199-1217 blocking error with correlationId and Retry; no `saveWorkspaceToServer` or whole-document PUT left in src |
| 02-13 Drafts panel and Import/Export UI | 3 | 3 VERIFIED | App.tsx:941 `<ConflictDraftsPanel`, :600 fetchWorkspaceExport(view), :646-647 importWorkspaceOnServer → resetFromSnapshot({clearDrafts:true}), :1182 ImportConfirmDialog; e2e "same field from both editors becomes a draft that can be re-applied or discarded", import-dialog.spec |
| 02-14 e2e databases and legacy removal | 4 | 4 VERIFIED | playwright.config.ts:43/90/106 per-run `E2E_DATABASE_NAME` prepared by scripts/e2e-db.ts, dropped in e2e/global-teardown.ts:26; grep finds no `loadWorkspaceFromDisk`, `saveWorkspaceToDisk`, `saveWorkspaceFromClient` or `getWorkspaceRevision` anywhere in the code; acceptance.spec waits on `/api/workspace/batch` |
| 02-15 Deploy, provisioning, docs, cutover | 4 | 2 VERIFIED, 1 PARTIAL, 1 HUMAN (deferred) | docker-compose.yml: postgres:16, `pgdata` volume, healthcheck, `service_healthy`, `db-migrate.ts && exec … server.ts`. Dockerfile:34 copies scripts. provision.sql has owner plus a DML-only app role, `\getenv` passwords, default privileges with no sequence setval, and a schema_migrations SELECT-only re-grant. **PARTIAL:** cutover runbook defects (see Gaps). **HUMAN:** the cutover itself, deferred by the user |

**Plan score:** 79/81 verified, 1 partial, 1 deferred human item.

## Requirements Coverage

| Req | Plans | Status | Evidence |
|---|---|---|---|
| DATA-01 relational storage with row-level transactions | 01, 03, 09, 10, 14, 15 | SATISFIED | 0001_initial.sql (pillars, topics, runs, run_telemetry, run_feedback_actions, publish_receipts, render_artifacts, sections); per-row FOR UPDATE and transactional batches |
| DATA-02 lossless first-start migration, original preserved | 07, 15 | SATISFIED | SC1 evidence and its firstStart tests |
| DATA-03 concurrent editors and MCP never lose updates | 02, 03, 06, 08, 09, 11, 12, 13, 14 | SATISFIED | SC2 evidence: concurrency.test.ts, MCP tests, two-editor e2e |
| DATA-04 idempotency keys, no duplicates | 04, 06, 08, 10, 11 | SATISFIED | SC3 evidence |
| DATA-05 export/import round-trip against the DB | 07, 09, 13, 14 | SATISFIED | SC4 evidence |
| DATA-06 AES-256-GCM at rest | 05 | SATISFIED | SC5 evidence |

No orphaned requirements: every Phase 2 ID in REQUIREMENTS.md (DATA-01..06) is claimed by at least one plan. REQUIREMENTS.md still shows them as `[ ]` / Pending. That is bookkeeping for the orchestrator to update.

## Key links (spot-checked by grep)

All the listed key links are present: applyWriteBatch → mergeItem and withWriterLock; firstStart → replaceWorkspaceData and migrateAdminSettingsFile; importWorkspaceDocument → pre-import backup; routes → `idempotent('…')`; publish → recordReceiptsWithRetry; mediaUpload → recordArtifactOrFail; MCP → commitWorkspaceEdit and runIdempotentTool; renderer → recordRenderArtifact; App → useWorkspaceSync, ConflictDraftsPanel, resetFromSnapshot and fetchWorkspaceExport; compose → db-migrate.ts; Dockerfile → /app/scripts; playwright → e2e-db.ts prepare; teardown → dropTestDatabase.

## Anti-patterns and accepted deferrals

No blocker stubs found. The accepted Info deferrals from 02-REVIEW-FIX.md are not gaps:
- A-IN-01: a post-commit cursor query failure reports a committed batch as failed.
- A-IN-02: the feed assembles run children outside the statement snapshot. Self-heals on the next poll.
- A-IN-04: receipts on a deleted or missing run stay live. Receipts for a missing run would not appear in Export.
- B-IN-02, B-IN-03, B-IN-04.
- B-IN-08: the render-headless topicId path skips range validation and storage-error mapping.
- B-IN-11: the upload hash does not cover the file bytes. This causes a replay, not a duplicate.
- C-IN-02 and C-IN-05: a manual re-click or upload retry gets a new key. Automatic retries reuse the key.
- C-IN-07.

Also documented and accepted: an MCP EDIT_CONFLICT retry regenerates, so the retry pays the provider again.

## Human Verification Required

### 1. kylo-ren production cutover (02-15 Task 3), deferred by the user until after review, security and PR merge
**Test:** Follow HANDOFF.md §7 "kylo-ren production cutover" (after the runbook fix below).
**Expected:** The log shows the workspace migrated; `workspace.migrated-*.json` and `admin-settings.migrated-*.json` exist; Admin credential statuses and routing are unchanged; `/api/health` shows `database: ok`; Topic 013 and a recent edit match; a two-browser edit persists in both; a new `backups/workspace-*.json` appears.
**Why human:** Production operation. Executors never touch production.

### 2. psql version on kylo-ren
**Test:** `psql --version` on the provisioning host.
**Expected:** 15 or later. provision.sql uses `\getenv`. beastmode has psql 18.7.
**Why human:** Production host.

## Gaps Summary

All the code meets the phase goal: storage, concurrency, idempotency, migration, export/import and encryption are implemented, wired and tested against real PostgreSQL. I reproduced lint, 385/385 tests, the vite build and the two-editor e2e. The single gap is in documentation, in the deferred cutover runbook (HANDOFF.md §7, lines 285-291), and it must be fixed before an operator uses it:

1. **No `npm ci` step.** Phase 2 adds the runtime dependency `postgres`. The established kylo-ren update procedure (`npx vite build` plus restart) would leave it uninstalled, so `db:import --check`, `db:migrate` and the service start all fail.
2. **Owner credentials in the runtime unit, and migrate cannot see them.** Step 3 puts `DATABASE_MIGRATION_URL` (DDL-capable owner) in the systemd unit, which the runtime never uses. That weakens D-02. Step 4's shell `npm run db:migrate` cannot see unit environment variables either. Pass the owner URL inline for the migrate command only, from the root-only password file.
3. **Rollback should warn about post-cutover changes.** Edits and credentials changed after cutover live only in the DB. It should give the carry-back option: the newest `backups/workspace-*.json` is in legacy workspace.json format.
4. **Role name mismatch (Info).** `.env.example:22` names the role `mustangmation_migrator`; provision.sql and HANDOFF use `mustangmation_owner`.

The rest of the runbook is consistent with the current code. It covers migration 0002: `db:migrate` runs before restart, and the build refuses to start while 0002 is pending. It states the psql 15+ `\getenv` requirement. Steps 1-2 are ordered correctly: `--check` needs no DB. Rollback restores the previous build and DATA_DIR, and the DB can be left unread.

---

_Verified: 2026-12-17T05:55:00Z_
_Verifier: Claude (gsd-verifier)_

## Gap resolution (coordinator, 2026-12-17)

The runbook gap is closed in HANDOFF.md §"Storage operations" → kylo-ren production cutover:
1. Step 1 now runs `npm ci` (new runtime dependency `postgres`) and `npx vite build`, and checks `psql --version` ≥ 15.
2. Only `DATABASE_URL` (app role) goes in the systemd unit; the owner URL is passed inline to `db:migrate` / `db:migrate -- --status` from `/root/mm_owner.pw` (D-02 least privilege preserved).
3. Rollback states that post-cutover changes live only in PostgreSQL and how to keep studio edits (newest `backups/workspace-*.json`, checked with `db:import --check`, placed as `workspace.json`; verified the Export's top-level keys match what the pre-Phase-2 loader reads). Admin settings changes after cutover must be re-entered.
4. `.env.example` role name corrected to `mustangmation_owner`.

Status is now human_needed: the remaining items are the deferred kylo-ren cutover (02-15 Task 3) and confirming psql ≥ 15 on kylo-ren.


## Human verification resolved (2026-12-17)

- psql on kylo-ren: 18.7 (≥ 15).
- kylo-ren production cutover performed per the fixed runbook; evidence in 02-15-SUMMARY.md "Task 3". Health `database: ok`, migrated file renamed with an unchanged checksum, database export identical to the original file in every section, scheduled backup written, no errors logged.
- Not exercised on production by the agent (to avoid writing test edits to live data): the two-browser edit and an Admin credential-status look; both are covered in CI by the Playwright two-editor spec and admin tests, and are listed as a browser spot-check for the user in STATE.md.

Status: passed.
