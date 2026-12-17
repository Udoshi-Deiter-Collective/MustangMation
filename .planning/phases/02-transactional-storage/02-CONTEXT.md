# Phase 2: Transactional Storage - Context

**Gathered:** 2026-12-17
**Status:** Ready for planning

<domain>
## Phase Boundary

Move studio data out of the single `workspace.json` document into PostgreSQL, so that concurrent editors and MCP clients writing at the same time never lose each other's updates. In scope:

- **Storage:** topics, pillars, runs, render artifacts metadata, publish receipts, telemetry and feedback, learned hooks and templates, ban list, A/B hypotheses, monetization, admin settings and encrypted credentials are stored relationally, with row-level transactional updates (DATA-01, DATA-06).
- **Migration:** an existing `workspace.json` migrates losslessly on first start, including older formats and backups (DATA-02).
- **Concurrent writes:** per-item writes replace the current whole-document save (DATA-03).
- **Idempotency:** idempotency keys on writes (DATA-04).
- **Export/import:** workspace export and import round-trip against the database (DATA-05).

Media files themselves (renders, uploads, audio) stay on disk under `DATA_DIR`; only their metadata moves.

Not in scope: named users, roles and sessions (Phase 3), the durable job queue (Phase 4), and realtime push infrastructure.

</domain>

<decisions>
## Implementation Decisions

### Database engine
- **D-01:** PostgreSQL is the database. SQLite was rejected: a single writer, one server instance only, and Phase 4 would need a separate queue design. Phase 4's durable jobs are expected to reuse PG (e.g. `SKIP LOCKED`).
- **D-02:** In production, use a dedicated database plus a **least-privilege application role** on the **existing host PostgreSQL on kylo-ren** (prod is the systemd service behind Apache at www.mustangmation.com). The app connects via `DATABASE_URL`. Schema migrations run under a separate, more privileged role or step from the runtime role, so the runtime role has no DDL.
- **D-03:** The Docker/self-host path must still work. Enable the commented-out `postgres:16` service in `docker-compose.yml` (named volume) for people running the image. Production does not use it.
- **D-04:** Tests use **real PostgreSQL everywhere**, with no in-memory fake repository:
  - CI: a PG service container.
  - Locally: a throwaway scratch database per run on host PG.
  - Unit, integration, concurrency, migration and e2e (Playwright) suites all run against real PG.
  - Each run creates and drops its own database, so runs never collide.

### Concurrent-edit behavior
- **D-05:** Replace the whole-workspace `PUT /api/workspace` (single `If-Match` revision; any concurrent save gets a 412) with **per-item writes**. Topics, runs, pillars and each workspace section (ban list, learned hooks/templates, A/B hypotheses, monetization) are separately versioned items.
- **D-06:** Edits to **different items or sections always succeed**, with no notice and no 412. This is the core fix.
- **D-07:** When two writers change the **same item**, behavior depends on the field:
  - Edits to **different fields merge silently**.
  - When both change the **same field**, the later writer gets a "changed by someone else" outcome. Their value is **kept as a draft** in the UI to re-apply or discard. Nothing is ever dropped silently, so last-write-wins is rejected.
  - **Bounded exception (recorded at planning, 2026-12-17):** a few derived bookkeeping fields are last-write-wins: run `updatedAt`, topic `priority` and `bumpedReason` (queue ordering and renormalization), and pillar `topicRange`. If two editors reorder the queue at the same moment, one ordering may win. That is acceptable for queue bookkeeping, and the alternative would flood editors with conflict drafts on every renormalization. No editorial content field (title, script, storyboard, scenes, QA, publish data) is ever last-write-wins.
- **D-08:** Editors see others' changes through **background refresh**: a lightweight poll about every 10–15 s while the tab is visible, plus a refresh when the tab regains focus. Items the editor is not currently editing update in place. No SSE or websockets in this phase.
- **D-09:** **MCP clients follow the same rules** as human editors. Writes go through the same per-item transactional path with version checks. On a same-field clash the tool gets a clear error carrying the `correlationId` (Phase 1 contract) and can re-read and retry. MCP gets no special priority.

### Cutover & rollback
- **D-10:** Migration is **one-way**:
  - On first start against an empty database, import `workspace.json` in **one transaction**.
  - Then rename the file to `workspace.migrated-<timestamp>.json` and never touch it again.
  - The database is the only source of truth from then on; there is no dual-write.
  - To roll back, run the previous build against the archived file.
- **D-11:** Migration is **all-or-nothing**. On any error: roll back, **refuse to start**, and log the failing record (topic ID or run ID) with a correlation ID. Leave the source file untouched. There is no partial import and no quarantine.
- **D-12:** If `workspace.json` is **unreadable or corrupt**, refuse to start. Log which file failed and list the newest valid `backups/workspace-*.json`. The operator names one explicitly, for example with an import flag or command. Never auto-pick a backup.
- **D-13:** The migration must accept the **current and older workspace formats and backup files**, and tolerate unknown keys. It reuses or extends the existing normalization in `loadWorkspaceFromDisk()` / `backfillSampleGraphicLabels()` and `src/utils/workspaceSchema.ts`.
- **D-14:** The `backups/` folder becomes a **scheduled export**. The app periodically writes a full workspace export to `backups/`, in the same JSON format as Export, keeping the existing retention and interval settings (`WORKSPACE_BACKUP_LIMIT`, default 48; `WORKSPACE_BACKUP_INTERVAL_SECONDS`, default 300). Host PG backups cover the database itself. Restoring stays as easy as importing a JSON file.

### Shared vs per-editor view state
- **D-15:** `activeTopicId` and `activeStage` become **per-browser** (localStorage) now, so one editor's navigation never moves another's. They become a per-user preference in Phase 3 once accounts exist. They are not stored as shared database state.
- **D-16:** For compatibility, Export still writes `activeTopicId` and `activeStage`. On Import they set only the importing browser's view.
- **D-17:** Import into the shared database means **replace all, with a safety net**:
  1. An explicit confirmation.
  2. An automatic **pre-import export snapshot** to `backups/`.
  3. **One transaction** that replaces the studio data.

  This keeps DATA-05 a true round-trip. Import becomes admin-only in Phase 3. Import moves server-side: today it is client-side, setting state and then autosaving.

### Claude's Discretion
- Query layer and migration tooling for TypeScript/Node, e.g. Drizzle, Kysely or `postgres.js` plus versioned SQL migrations. Pick a well-maintained option that fits strict TypeScript. Migrations are versioned and run explicitly (see D-02), never silently destructive.
- Schema shape:
  - Normalized tables where rows are queried or written independently (topics, runs, receipts, telemetry, artifacts).
  - `jsonb` columns for deep, mostly opaque nested structures, e.g. stage payloads inside a run.
  - Per-item `version` columns for D-07.
  - Field-level merge granularity, i.e. what counts as "the same field".
- Idempotency-key design (DATA-04): header name, storage, TTL, and scope per route and MCP tool. Retrying with the same key must not duplicate records and must return the original result. No duplicate paid provider calls on retry (PROJECT cost constraint).
- The exact poll interval and the change-feed mechanism for D-08, e.g. a `since` cursor or `updated_at` with per-item versions.
- How `admin-settings.json` and the encrypted credentials move into the database:
  - Keep AES-256-GCM.
  - Keep `STUDIO_SETTINGS_KEY` / `admin-settings.key` key handling.
  - Migrate the file once, with the same preserve-original rule as D-10.
  - Ciphertext only in the database; no key material in the database.
- The browser's local copy of the workspace (today App.tsx keeps one and says "Changes are saved in this browser"):
  - It may remain as a draft cache.
  - It must **never auto-push a stale local copy over newer server data**.
  - It must not survive in a way that breaks D-06/D-07.
- Connection pooling and per-request transactions, with correlation IDs (Phase 1) carried into DB error logs.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Phase scope & requirements
- `.planning/ROADMAP.md` §"Phase 2: Transactional Storage" — goal and the 5 success criteria
- `.planning/REQUIREMENTS.md` — DATA-01..DATA-06
- `.planning/PROJECT.md` — Constraints:
  - security invariants (HANDOFF §6)
  - compatibility: migrate `workspace.json` including older workspaces; tolerate unknown keys
  - cost: no duplicate paid calls on retry
  - the CI gates

### Prior phase decisions
- `.planning/phases/01-observability-acceptance-harness-housekeeping/01-CONTEXT.md` — correlation-ID contract (every non-2xx carries `correlationId`), logging redaction (never log bodies or secrets), Playwright harness conventions
- `APPLICATION_ARCHITECTURE.md` — request/upload limits table and logging/correlation sections (updated in Phase 1)
- `HANDOFF.md` §5 (domain rules), §6 (security invariants), and the `studio-data` volume notes

### Current persistence (being replaced)
- `server/storage.ts` — `loadWorkspaceFromDisk`, `saveWorkspaceToDisk`, `saveWorkspaceFromClient` (If-Match), `getWorkspaceRevision`, `backupWorkspaceFile`, `createSeedWorkspace`, the confined-path helpers, and the artifact listing and deletion helpers
- `server/adminSettings.ts` — AES-256-GCM encrypted credentials in `admin-settings.json`, key from `STUDIO_SETTINGS_KEY` or `admin-settings.key`
- `src/types/pipeline.ts` — `PipelineWorkspaceState` and the nested `ProductionRun`/`TopicItem` types that define the export format
- `src/types/admin.ts` — the `CREDENTIALS` registry
- `src/utils/workspaceSchema.ts` — `parseWorkspacePayload`, the client-side import validation
- `src/utils/apiClient.ts` — `saveWorkspaceToServer` (the 412 conflict path)
- `src/App.tsx` — autosave and sync notices (around lines 160–200), Export/Import handlers (around lines 672–710)
- `server/mcpServer.ts`, `server/headlessRenderer.ts`, `server.ts` — every server-side reader and writer of the workspace file (about 27 call sites)
- `docker-compose.yml` — the commented-out `postgres:16` service stub

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- **Confined-path helpers** (`resolveConfinedPath`, `assertSafeTopicCode`, `assertSafeFilename`) and artifact listing: keep them for the on-disk media that stays on disk.
- **Normalization:** `loadWorkspaceFromDisk()` already normalizes older and partial workspaces and backfills labels. It is the natural input stage for the migration (D-13).
- **Import validation:** `parseWorkspacePayload` in `src/utils/workspaceSchema.ts` validates imports. Server-side import (D-17) should share this schema rather than fork it.
- **Encryption:** the encryption helpers in `adminSettings.ts` (AES-256-GCM, key loading) carry over unchanged in concept.
- **Phase 1 seams:** `formatApiError`, `getCorrelationId`, `logSwallowedError` and the pino logger. Database errors and conflict responses go through them.

### Established Patterns
- **Revision checks:** optimistic concurrency via revision and `If-Match` already exists, at whole-document granularity. D-05 generalizes it to per-item versions.
- **Atomic writes:** file writes are atomic (temp file plus rename, `wx`, mode `0600`). Its database equivalent is transactions.
- **Embedded audio:** run payloads can embed `ttsAudioBase64`. Both client and server strip it before saving (App.tsx around line 165, storage.ts around line 264). The migration must apply the same stripping, so audio blobs are not stored in rows.
- **Env limits:** read through `nonNegativeIntegerEnv`, with defaults documented in `.env.example`.

### Integration Points
- **Every workspace reader and writer changes:** `server.ts` (`/api/workspace` plus pipeline routes), `server/mcpServer.ts` (tools that read and write topics and runs), and `server/headlessRenderer.ts` (render reads the run, then writes artifacts and QA).
- **Client save model:** `src/App.tsx` autosave and `src/utils/apiClient.ts` move from whole-document save to per-item writes, conflict drafts (D-07) and background refresh (D-08).
- **CI:** `.github/workflows/ci.yml` gains a Postgres service for the `verify`, `render` and `e2e` jobs. `playwright.config.ts` provisions a per-run database (D-04).
- **Docs:** `docker-compose.yml` and `.env.example` gain `DATABASE_URL` and the Postgres service. `APPLICATION_ARCHITECTURE.md` and `HANDOFF.md` gain storage and deploy notes. The kylo-ren deploy needs a database, a role and a migration step.

</code_context>

<specifics>
## Specific Ideas

- The conflict UX in D-07 keeps the losing editor's value as a draft they can re-apply. "Changed by someone else" must never mean "your edit is gone".
- Rollback is deliberately simple: the archived `workspace.migrated-<timestamp>.json` plus the previous build. Nothing writes back to JSON after cutover except the scheduled export snapshots in `backups/`.
- Production follows the same pattern as the user's other kylo-ren apps: host PG, a dedicated database, and a least-privilege runtime role.

</specifics>

<deferred>
## Deferred Ideas

- Realtime push (SSE or websockets) for instant cross-editor updates. Revisit if 10–15 s polling proves too slow in beta.
- A "someone else is editing Topic X" presence indicator. Rejected for this phase; it could come with realtime push later.
- Per-user view state and admin-only Import: Phase 3, once accounts and roles exist.

</deferred>

---

*Phase: 02-transactional-storage*
*Context gathered: 2026-12-17*
