# Application data model and backend

Verio is a React/Vite studio with a TypeScript Express server and a shared MCP tool router. Express serves the production bundle or embeds Vite for local development. Workspace records and admin settings live in PostgreSQL (schema `studio`); renders, backups and the settings key file live in a file-backed data directory. The Compose stack runs a `postgres:16` service on a named volume and mounts the data directory on a second named volume. In Compose the studio connects as the image's `POSTGRES_USER`, a database superuser, which suits self-hosting and development; host PostgreSQL deployments use `deploy/postgres/provision.sql` to split a schema owner from a least-privilege runtime role.

## Campaigns and production

[Campaign Studio](src/campaign/CampaignStudio.tsx) opens on desktop web. In guest mode the [client](src/campaign/client.ts) holds edits and media in the active tab. A [portable `.verio` file](src/campaign/portable.ts) includes the draft and source media, up to 256 MiB. Opening it creates a separate draft. Sign in for the saved library, reviews, production jobs and publishing.

The [campaign routes](server/campaign/routes.ts) use `/api/campaigns` and the authenticated user ID. Campaigns live separately from the production workspace and its change cursor. See [migration 0015](server/db/migrations/0015_campaigns.sql), [migration 0016](server/db/migrations/0016_creative_templates.sql) and [the repository](server/campaign/repository.ts).

| Table | Scope and behavior |
| --- | --- |
| `studio.creative_assets` | One account owns each media object. Its original bytes are stored as `bytea` up to 64 MiB per asset. An asset referenced by a current or saved version stays in the library. |
| `studio.creative_documents` | Campaigns, brand kits and reusable templates are keyed by owner and document. A save supplies the expected revision. A conflict returns HTTP 409. A successful edit advances the revision and clears approval and the finished file digest. |
| `studio.creative_versions` | Stores up to 20 previous revisions per document, including content and approval time. |
| `studio.creative_reviews` | The owner invites a named reviewer to a specific revision. The reviewer can see the current invited version and its referenced assets. An edit ends access to that revision. Outstanding reviews block sign-off. |

### From creative to delivery

- **Campaign export.** The [campaign painter](src/campaign/paint.ts) draws all twelve placements. A signed-in editor can [finish a video](server/campaign/encode.ts) with FFmpeg. The [direct production handoff](src/campaign/bridge.ts) requires an approved vertical animation or video. The server [records the digest](server/campaign/master.ts) of the finished file against that revision and verifies the uploaded bytes before associating the master with the campaign.
- **Storyboard.** A campaign can also start a separate production with its own script, storyboard approval and durable jobs. The [browser player](src/video/PreviewPlayer.tsx) and [master encoder](server/masterEncoder.ts) share the [9:16 compositor](src/video/compositor/index.ts). The [default renderer](server/jobs/config.ts) is `compositor`. The preview uses narration time for playback. Keep inherited UI typography off drawing canvases so browser measurement matches the exported layout.
- **External edit.** The [editing kit](docs/OPENREEL.md) supplies clips, audio, a cut list, optional titles and subtitles when available. [Upload video](src/components/UploadVideoModal.tsx) creates a new production. The optional [manifest reader](src/utils/editReturn.ts) accepts the title, public copy and required wording. Approvals, destinations and receipts stay with the original. The uploaded file receives its own [File QA report](#measured-file-qa).
- **Publishing.** The [server checks](server/provenance/publishGate.ts) the active master and report at delivery, including scheduled delivery. For a linked campaign it rechecks ownership, approved revision and file binding. For an ad it validates the copy and required wording for each selected channel. An old approval cannot authorize a replacement creative.

## Workspace records

[TypeScript domain types](src/types/pipeline.ts) define the structure of the workspace document ([seed and path helpers](server/storage.ts), [storage layer](server/db/workspaceRepository.ts)). A topic ID is the numeric key used in memory and in `runs`. The associated padded `topicCode` identifies its media directory. One current run is stored for each topic.

| Record | Main fields and relationships |
| --- | --- |
| Content pillar | Numeric ID, code, name and weight. Each topic references one pillar. The initial pillar is Campaigns. |
| Topic | ID, topic code, title, learning pearl, priority, status and optional demo flag. A new workspace contains one Untitled brief with no production run. |
| Production run | Topic ID, format, update timestamp and optional stage outputs. The two formats are approximately 30 seconds and 62–68 seconds. |
| Script output | Topic keyword, payoff, research stats/bullets, learning pearls, three hook variants, selected hook and timed narration beats. |
| Storyboard output | Timed scenes with visual actions, template IDs, narration, kinetic copy, SFX, asset prompts and highlight words. Critic flags and approval status belong to the storyboard. |
| Producer output | Audio direction, voiceover timestamp and provider, an optional note that YouTube showed no copyright claims, manifest and most recent master result. The result records the file URL, narration and caption sources, and an eleven-check report with source-specific results. |
| Publishing output | Platform-specific metadata, manual publication timestamp, saved direct-upload receipts (`receipts[]`), telemetry rows and proposed feedback actions. Feedback can reorder topics or add a learned hook or visual template. |
| Shared editorial state | Active stage/topic, learned hooks and templates, ban list, A/B hypotheses and monetization profile. |

### PostgreSQL storage model

Schema `studio` is created by forward-only SQL migrations in `server/db/migrations` (`npm run db:migrate`; applied versions and checksums are in `studio.schema_migrations`). The studio refuses to boot on a stale or unknown schema.

| Table | Holds |
| --- | --- |
| `studio.pillars`, `studio.topics` | One row per item: `value` JSONB plus generated columns (topic code, pillar, status, priority, archived), `position`, `version`, `change_seq`, soft-delete `deleted_at`. |
| `studio.runs` | One current run per topic (`value` JSONB, `version`, `change_seq`). Telemetry rows and feedback actions are split into `studio.run_telemetry` and `studio.run_feedback_actions`. |
| `studio.publish_receipts` | Server-recorded direct-upload receipts, keyed by topic and receipt ID. |
| `studio.render_artifacts` | Metadata of each rendered or uploaded master (filename, source, file QA result, generated pass flag). The media files stay in `DATA_DIR/renders`. |
| `studio.workspace_sections` | The shared editorial lists: `banList`, `learnedHooks`, `learnedTemplates`, `abHypotheses`, `monetization`. |
| `studio.id_reservations` | Last reserved topic and pillar ID, so two browsers never mint the same ID. |
| `studio.studio_meta` | Small server state (first-start marker, unknown top-level import keys, last backup cursor). |
| `studio.idempotency_keys` | Stored responses for retried writes. |
| `studio.admin_settings`, `studio.admin_credentials` | Admin settings and AES-256-GCM credential ciphertext. The encryption key stays in `STUDIO_SETTINGS_KEY` or `DATA_DIR/admin-settings.key`. |

Each editable workspace item carries a `version` and a global `change_seq` from `studio.change_seq`. Clients read `GET /api/workspace` (snapshot and cursor) and then `GET /api/workspace/changes?cursor=...`. Writers hold a transaction-scoped advisory lock (`WRITER_LOCK`) so commit order equals `change_seq` order and no reader skips a row.

**Field-level merge.** A write names the fields it changed with the value it started from (`base`) and the new value (`next`). If the stored value still equals `base`, or already equals `next`, the field applies. A different stored value is a conflict for that field only, so two editors changing different fields of one topic both succeed. Nested objects flatten to dotted fields; lists merge as set members or as keyed entries (for example scenes by ID) and fall back to whole-list replacement. Bounded last-writer-wins fields: `priority` and `bumpedReason` on topics, `updatedAt` on runs, `topicRange` on pillars. `$item` creates or deletes a whole item. `stage5.receipts` is server-owned and rejected in client writes. Inline voiceover audio (`stage4.ttsAudioBase64`) is stripped and never stored in the database.

**Conflict to draft.** `POST /api/workspace/batch` and `PATCH /api/workspace/items/:kind/:id` return per-item results (`applied`, `unchanged`, `conflict`, `rejected`) with the current server value for conflicts. The browser keeps a conflicting edit as a draft in the "Changes not saved" panel (re-apply or discard) instead of overwriting the other editor. MCP tools return the structured error code `EDIT_CONFLICT` for the same condition.

**Background refresh.** Each open tab polls the change feed every 12 seconds while visible and again when the window regains focus.

**Idempotency.** Mutating requests accept an `Idempotency-Key` header (8-128 characters: letters, digits, `.`, `_`, `:`, `-`); mutating MCP tools accept an optional `idempotencyKey` argument. The key is scoped by route or tool and compared with a hash of the request. A repeat returns the stored response with `Idempotent-Replayed: true`; a different request under the same key is rejected; a request still running returns HTTP 409 (retry shortly). Keys expire after `IDEMPOTENCY_KEY_TTL_HOURS` (24) and an in-progress lock after `IDEMPOTENCY_IN_PROGRESS_TIMEOUT_SECONDS` (900).

**View state is per browser.** The active stage and topic, filters and similar view state are kept in `localStorage` in each browser and are not shared through the database. `PUT /api/workspace` returns HTTP 410; the studio no longer replaces the whole workspace in one write.

**First start.** If the database has no workspace, the server imports `DATA_DIR/workspace.json` in one transaction and renames the imported file to `workspace.migrated-<timestamp>.json`. An unreadable or invalid file stops startup and leaves the source intact. With no file, [bootstrap](server/db/firstStart.ts) uses `createStarterWorkspace` from [storage](server/storage.ts). The larger seed is a fixture for tests. `admin-settings.json` is migrated the same way (`admin-settings.migrated-<timestamp>.json`, ciphertext copied verbatim).

## Media and preferences

| Location | Contents |
| --- | --- |
| `DATA_DIR/workspace.migrated-*.json` | The original file after the one-time import into PostgreSQL. `workspace.superseded-*.json` is a file that reappeared after initialization and was set aside, not loaded. |
| `DATA_DIR/backups/` | Scheduled full exports in the same JSON as Export (`workspace-<stamp>-<seq>.json`), written every `WORKSPACE_BACKUP_INTERVAL_SECONDS` (default 300) when data changed; the newest `WORKSPACE_BACKUP_LIMIT` (default 48) are kept. `workspace-preimport-*.json` snapshots taken before an import replaces data are never pruned. |
| `DATA_DIR/renders/topic_<code>/` | Voiceover WAVs, final and failed master MP4s, and downloaded cloud scene clips. The renderer produces the file in temporary storage, runs FFprobe, then commits it. |
| `DATA_DIR/renders/topic_<code>/.clips/` | Per-scene Runway task receipt with task ID, provider, status and expected artifact filename. The client can refresh the provider’s task status after reload. |
| Admin settings | Stored in PostgreSQL (`studio.admin_settings`, `studio.admin_credentials`): provider choice by production task, ElevenLabs voice ID, Gemini model overrides, publishing platform defaults/IDs, and AES-256-GCM-encrypted credential entries. Each process refreshes its cache every `ADMIN_SETTINGS_REFRESH_MS`. This data is separate from workspace export and import. |
| `DATA_DIR/admin-settings.key` | Local encryption key when `STUDIO_SETTINGS_KEY` is absent. The key file uses owner-only permissions and the key is never stored in the database. A separately supplied encryption key provides stronger separation from the data volume. |
| Express process memory | Hashed session tokens, expiry times, failed-authentication counters and per-process render or clip guards. A restart signs browser clients out. |

Saved credential entries override their matching environment variables. Gemini model IDs follow the same order: the Admin value, then `GEMINI_TEXT_MODEL` / `GEMINI_TTS_MODEL`, then the built-in default. Admin can list the models the key can see and send a one-word test request that reports whether a model responds, is overloaded, has no quota, or is unavailable. Admin returns a credential's source and status during a normal settings read. A reveal call requires the session and current password and sends a no-store response. The UI clears the visible value after 30 seconds, when hidden, or on leaving the panel. Provider adapters use credentials on the server. Gemini generation requests retry only transient 5xx responses (`GEMINI_RETRY_ATTEMPTS`, default 3, 2–8 s backoff). Quota errors and timeouts fail at once. Failures reach the studio and MCP as `{error, category, retryable}` with an actionable message, never raw provider text. [Retry and failure policy](server/geminiPolicy.ts) · [Admin settings](server/adminSettings.ts) · [Session and key routes](server/adminAuth.ts)

## Request and upload limits

| Route | Limit | Variable | Over the limit |
| --- | --- | --- | --- |
| `POST /api/auth/*`, `/api/admin/*` | 16 KB JSON | fixed | 413 JSON `{error, correlationId}` |
| `POST /api/campaigns/assets` | 64 MiB per binary asset | fixed | HTTP 413 |
| `POST /api/campaigns/encode` | 192 MiB MP4 or WebM | fixed | HTTP 413 on declared or streamed overflow |
| `POST /api/media/transcode` | 50 MB JSON | `STUDIO_MEDIA_JSON_LIMIT_MB` (1–256; higher values clamp to 256 to stay under V8's string limit) | 413 JSON |
| `POST /api/media/upload` | 250 MB streamed video | `MAX_VIDEO_UPLOAD_MB` (10–1024) | 413 JSON (declared Content-Length or streamed overflow) |
| `POST /api/mcp` | 10 MB JSON | `STUDIO_JSON_LIMIT_MB` | 413 JSON (JSON-RPC errors carry `error.data.correlationId`) |
| All other `/api/*` JSON routes | 10 MB JSON | `STUDIO_JSON_LIMIT_MB` (1–200) | 413 JSON |

Malformed JSON returns 400 JSON. Session-gated routes (`/api/workspace`, `/api/pipeline`, `/api/media`, `/api/publish`) check the session before reading the body. Those routes and `/api/jobs` and `/api/topics/:topicId/(provenance|approvals)` run in the signed-in account's workspace (`accountWorkspaceScope` in `server/registerRoutes.ts`). See [request limits](server/requestLimits.ts), [campaign asset input](server/campaign/routes.ts) and [video finishing](server/campaign/encode.ts).

## Logging and correlation IDs

Every response carries `X-Correlation-Id`, a server-generated UUID (inbound IDs are ignored). Non-2xx JSON bodies and MCP tool-error results include `correlationId`, and the UI shows "Reference: <first 8 characters>" with a copy action. An unclassified 500 says "…Reference <id>." and the full error (stack, cause, FFmpeg stderr) is logged at `error` with the same ID, so searching the logs for that ID finds it.

Logs are pino JSON lines on stdout (stdio MCP: stderr) at `LOG_LEVEL` (`info` in production, `debug` otherwise). Request lines carry time, level, correlationId, route (method plus route pattern), status, durationMs and user. MCP tool lines carry `tool` instead of route. Provider lines carry provider, model, operation, taskId, category (`ok` or the failure category), latencyMs and attempt; Gemini lines add `maxAttempts`, and SDK-internal 5xx retries happen inside one logged call. Credential, token and cookie keys are redacted, and request and response bodies are never logged. The app does not store logs durably; collect stdout through Docker or systemd. See [server/logger.ts](server/logger.ts) and [server/requestContext.ts](server/requestContext.ts).

## Identity and access

Phase 3 replaced the single shared login with named accounts. Modules live under `server/auth/`:

- `users.ts`, `passwords.ts`, `oneTimeLinks.ts`, `tokens.ts`: accounts (roles `editor` / `admin`), password hashing and policy, one-time invite and reset links, token hashing. Only hashes are stored.
- `sessions.ts`, `sessionMiddleware.ts`, `loginLimiter.ts`: sessions persisted in PostgreSQL (idle and absolute expiry, revocation), cookie handling and sign-in rate limits.
- `oidc.ts`, `oidcRoutes.ts`: optional Authentik sign-in for people who already have an account; also used to re-authenticate credential reveals.
- `routePolicy.ts`: the table that assigns every `/api` route `public`, `editor` or `admin` access; `server/routePolicyCoverage.test.ts` fails when a route has no entry.
- `mcpAuth.ts`, `mcpTokens.ts`: MCP identity. A personal token acts as its owner; the deprecated shared `MCP_API_TOKEN` acts as the built-in Service identity (editor).
- `audit.ts`: append-only audit trail (permissions plus trigger) written in the same transaction as the change it records.
- `startupGuards.ts`: production boot refusals (key, usable admin, dev account, leftover env admin, partial OIDC) and warnings.
- `authRoutes.ts`, `accountRoutes.ts`, `adminUserRoutes.ts` (and `server/adminAuth.ts`, `server/registerRoutes.ts`): the HTTP surface.

Outside the request path, `scripts/user-admin.ts` (operator recovery, audit actor `Operator CLI`), `scripts/settings-rotate-key.ts` and `scripts/backup.ts` (`server/backup/`) work directly against the database.

Request pipeline for `/api`:

```
request -> authenticate (session cookie, or MCP bearer on /api/mcp)
        -> route policy (public / editor / admin; unknown route = deny)
        -> CSRF check (mutating session requests)
        -> body limits
        -> route handler -> audit row (same transaction) -> response
```

The settings key (`STUDIO_SETTINGS_KEY`) encrypts stored provider credentials; in production it comes from the environment and never from the data volume or a backup. See HANDOFF.md, Accounts and roles, Settings key, and Backup and restore.

## Durable jobs

Renders, voiceovers and scene clips are jobs in `studio.jobs` (migration 0006), not in-memory requests. Handlers live in `server/jobs/handlers/` (render, tts, sceneClip); one service (`server/jobs/service.ts`) is shared by the REST routes, the legacy compat endpoints and the MCP tools, so they all get the same validation, de-duplication and audit.

- **Account workspaces.** Every job, artifact version and approval carries the `workspace_id` of the account library it belongs to (0006 builds on `0005_account_workspaces`; the zero UUID is the original library and the column default). Submit records `workspaceId()` from the request or MCP context. The worker pool is shared, but the runtime runs each handler, its cleanup, its shutdown settle and recovery's provider cancels inside the job's workspace context, so workspace reads, the data directory (`DATA_DIR/workspaces/<id>/` for accounts) and provenance writes resolve to the job's account. Request paths only see their own account's jobs: another account's job id answers 404 `JOB_NOT_FOUND` for get, cancel and retry, admins included.

- **Claiming.** A per-kind worker in each web process (`server/jobs/runtime.ts`, enabled by `JOB_WORKER_ENABLED`) polls with a `setTimeout` chain and claims rows with `FOR UPDATE SKIP LOCKED` while holding the transaction-level advisory lock `JOB_CLAIM_LOCK`, so the per-kind limits (`JOB_CONCURRENCY_RENDER`, `_TTS`, `_SCENE_CLIP`) are global across instances.
- **Serial keys and dependencies.** Jobs that touch the same artifact never run at once: `render:<code>`, `tts:<code>` and `clip:<code>:<scene>`, per workspace (two accounts' Topic 013 do not wait on each other). A render queued behind a voiceover waits through `dependsOn`, a composite reference that can only name a job of the same workspace.
- **Leases and fencing.** A running job holds a lease (`JOB_LEASE_SECONDS`) renewed by a heartbeat (`JOB_HEARTBEAT_SECONDS`). Every write by the lease holder is fenced on `locked_by` and `state = running`, so a worker that lost its lease cannot overwrite the recovered job. Progress writes are throttled.
- **De-duplication.** A fingerprint over the job's kind, topic, scene and content revisions (plus the workspace id for account libraries; the original library keeps its unscoped hash) has a partial unique index on `(workspace_id, fingerprint)` over active jobs, so concurrent identical submits in one account converge on one row, while equal inputs in two accounts are two jobs. A matching succeeded job of the same account is reused; `force` (New take) bypasses reuse and is audited.
- **Retry policy and the spend rule.** Provider calls retry with jittered backoff (`JOB_RETRY_*`, `Retry-After` honoured) only before the provider accepted or charged the request. Once spend is recorded (`spent_at`) or a provider task id is stored, the job never resubmits; it resumes by polling the stored task, or fails or is interrupted.
- **Recovery** (`server/jobs/recovery.ts`, under `JOB_RECOVERY_LOCK`, at boot and on expired leases): a stored provider task id means **resume**; unpaid work means **rerun**; paid work that may have started means **interrupt** (the operator confirms a paid retry). Graceful shutdown (`SIGTERM`) lets running jobs finish for `JOB_SHUTDOWN_GRACE_SECONDS`, then applies the same rules. Cancellation aborts through an `AbortSignal` (FFmpeg is killed; a Gemini TTS call cannot be aborted mid-call) and cancels a provider task where the provider supports it.
- **Compat wait.** Legacy endpoints submit a job and wait up to `JOB_COMPAT_WAIT_SECONDS`, then answer `202 { job }`. MCP tools wait `waitSeconds` (default `MCP_JOB_WAIT_SECONDS`, max 900). The stdio MCP entrypoint has no job runtime, so it only enqueues; a web process sharing the database runs the job.
- **Client.** One visibility-aware poller store in the browser (2 s with active work, 15 s with the tray open and idle, paused when hidden) feeds the inline job panel, the Jobs indicator and the tray.

## Provenance and approvals

- **Artifact versions.** `studio.artifact_versions` holds every master, voiceover and scene clip as a numbered version (`pending`, `active`, `superseded`, `failed`, `cancelled`, `purged`) with its filename (`..._master_v<N>.mp4`, `..._voiceover_v<N>.wav`, `_failed` on a QA failure, `VID_<code>_scene_<n>_<taskId>.mp4`) and the content revisions it was made from. Numbering, file names and "current" are keyed by `(workspace_id, topic_code, ...)`: each account's Topic 013 starts at version 1 and keeps its files in its own data directory. A unique index allows one `active` version per workspace, topic, kind and scene; activating a new version supersedes the previous one of the same workspace in the same transaction. Files are never overwritten. Every query in `server/provenance/artifacts.ts` filters by the current workspace.
- **Revisions.** `server/provenance/revisions.ts` computes version-tagged SHA-256 hashes over canonical JSON of selected fields: narration, captions, visuals, the storyboard, the voiceover fingerprint and the master input. Because they are selective, a caption-only edit does not invalidate narration or the voiceover.
- **Approvals** are append-only rows keyed by `(workspace_id, topic_id, stage)` (source `user`, `mcp` or `migrated`); the chain, the storyboard gate and the publish gate read only the current account's rows. Update and delete are revoked for the runtime role and blocked by an owner trigger. Validity is computed, not stored: the storyboard approval stands only while its revision still equals the current one. The storyboard is the only stage approved; the voiceover and master are judged by whether their revisions still match it, reported through `GET /api/topics/:topicId/provenance`; `POST .../approvals` answers `APPROVAL_STALE` or `APPROVAL_BLOCKED`.
- **Stale narration.** Each voiceover version stores a per-scene narration baseline. If any scene's narration changed afterwards the voiceover is stale and a master render is refused with `NARRATION_STALE` (no override).
- **Legacy adoption** (`server/provenance/adoption.ts`, `PROVENANCE_ADOPTION_LOCK`) runs once per topic: existing masters, voiceovers and clips become legacy version 1 with baselines taken from the current run, pending clips become resume-only jobs, and an already approved storyboard gets a `migrated` approval. No file is renamed. The one-time boot adoption covers the original library only (the only one with pre-Phase-4 approvals). The per-topic adoption on a provenance read or render runs in the caller's workspace and reads only that workspace's files, and it never mints approvals, so a new account inherits no approvals. Limitation: staleness that happened before the upgrade cannot be detected.

- **Publish gate.** `assertMasterPublishable` requires the active master and its passing report (`qaSchema: 'measured-1'`, D-18). For a studio render it also checks that the storyboard, narration and captions are current. See [delivery checks](#from-creative-to-delivery) for campaign approvals and copy. The Phase 5 claims stage was removed on 2026-12-24; its ledger rows and the widened stage CHECK stay.

## Editorial integrity

- **Grounded Stage 2.** On the Gemini route the research call is made with the Interactions `google_search` tool in the same single call. Citations are built only from returned `url_citation` annotations: byte offsets are mapped (multibyte-safe) to the stats they overlap (`server/groundingMap.ts`) and Google redirect URLs are resolved through the SSRF-safe resolver. The outcome is recorded as grounded, `no_sources` or `not_available` (non-Gemini routes make no extra call). `STAGE2_GROUNDING_ENABLED=false` turns it off. A tool-rejecting HTTP 400 is retried once without tools. Editors add, replace and remove sources per stat in Stage 2, and MCP `save_script` citations are always attributed editor citations.
- **Claim flags.** The deterministic lint in `src/utils/claimLint.ts` (shared by client and server) catches absolute and over-precise wording. The critic and Stage 5 add model claim flags that survive only when the quoted text is verbatim at the stated location. The workspace keeps them separately from `criticFlags`, keyed by a stable FNV-1a flag key. [Claims check](src/components/ClaimsCheck.tsx) presents optional wording review in Stages 3 and 5.
- **Link checker.** `server/linkCheck.ts` checks citation URLs with pinned validated DNS, manual re-validated redirects, bounded size, time and count, and a cache. The storyboard, scene clip and citation code share its URL safety rules.

## Measured file QA

- **Checks.** `server/fileQa.ts` measures the rendered file with FFmpeg: loudness (ebur128, -14 LUFS ±1), first speech onset (3-6 kHz band, where the studio pluck bed sits 15-20 dB under narration; 10 ms RMS windows; the first voiced run within 12 dB of the file's speech level whose peak does not decay like a struck note; unmeasurable is `Not measured`, never 0; `<= 0.33 s`), safe zones and caption band (recorded text boxes plus `signalstats` crops), caption lines and words, and first proof (`< 5.0 s`; only text the renderer tags with the `proof` role, i.e. figure-template values such as `graphicLabels.value`/`unit`/`compareValue`, counts, so scene labels like `SCENE 01`, headlines and captions with digits never do; the declared box is verified against the decoded frame's luma). Together with six format checks, these make eleven entries in the `measured-1` report. A failed check or a required result of `Not measured` fails the master. A failing master is kept as `_failed`.
- **Studio render.** For a drawn master the server compares layout evidence with decoded pictures. For full-frame footage it checks the overlay boxes and caption statistics, since picture content can extend outside the text area. The first proof in footage requires visual review.
- **Flattened files.** Uploads and browser transcodes have eight automated checks, covering format, loudness and speech onset. The report marks the first proof figure, safe zones and brand fonts as `Not assessed`. Review those three visually in the [master frame inspector](src/components/MasterFrameReview.tsx). The optional binary probe in MCP `run_qa_gate` and `/api/media/probe` cover format only. Use the saved master report for the full set of checks.
- **Re-run QA.** `POST /api/topics/:topicId/master/requalify` redraws the layout in memory and measures the stored file with no render and no provider call, so pre-Phase 5 masters can become publishable. Single flight per topic, at most two globally, audited as `master.requalified`.
- **Loudness.** The master mix uses two-pass linear loudnorm to -14 LUFS with saved-voiceover lead silence trimmed (`leadTrimSec`). A near-silent mix cannot reach target in linear mode and is reported as a finding.
- **Caption timings.** `server/captionAlign.ts` takes word times from flite phoneme timings (`-psdur`) mapped to caption tokens by edit-distance DP, with a proportional `estimated` fallback when flite is missing, or a stored paid-provider transcript (reused without a new paid call). `stage4.captionTimings` holds the provider baseline and editor `edited` words; `GET/PUT /api/topics/:topicId/caption-timings` read and correct them, and an edit stales only the master through the caption revision.
- **Fonts and CSP.** The OFL brand fonts live in `public/fonts` and are registered headlessly with a load proof (`server/brandFonts.ts`); the browser self-hosts them and the CSP no longer allows Google font hosts.

## Retention

`server/retention.ts` runs on worker-enabled instances (first run about 10 minutes after start, then every `RETENTION_INTERVAL_HOURS`; 0 disables) under `RETENTION_LOCK` with a `retention_last_run` marker, so one instance purges per interval. It deletes failed, cancelled and orphaned pending versions after `RETENTION_FAILED_DAYS` (7), superseded unpublished versions after `RETENTION_SUPERSEDED_DAYS` (30), finished job rows after `RETENTION_JOB_DAYS` (90) and stale temp entries (7). Active and published versions, and pending versions owned by a live job, are never selected. It works one workspace at a time (the original library, every account library, and any workspace with rows to age out): each workspace's files are resolved through the confinement helpers inside that workspace's context, so a purge can only ever reach its own data directory, and they are removed only after the database commit; version rows stay as `purged`. One `retention.purged` audit row is written per run (its `bytesFreed` is 0; real bytes are in the log).

## Backend flow

1. Every response carries an `X-Correlation-Id`; see Logging and correlation IDs. Browser clients sign in through `/api/auth/login`. The server sets an eight-hour HttpOnly, SameSite=Strict cookie and verifies it for workspace, media, pipeline and Admin APIs. Mutations also require a studio request header and a matching Origin when the browser sends one. Failed sign-ins and key reveals are limited to 8 per client address and 20 per account in 15 minutes; only attempts on the real account name count toward the account limit. Behind a reverse proxy, `STUDIO_TRUST_PROXY` (hop count, `loopback` or proxy addresses) makes the client address the one the limit sees. It is required for a non-local origin, and blanket trust is refused because clients could spoof `X-Forwarded-For`. HTTP MCP uses a separately configured bearer token. Stdio MCP uses the local OS process boundary. [API entry point](server.ts) · [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
2. `/api/workspace` reads and writes the workspace. `/api/admin/settings` and `/api/admin/publishing` read and update provider routing and publishing account settings. `/api/admin/keys/:credential` saves or removes an encrypted credential, and its `/reveal` action checks the current password. `/api/admin/connectivity` and `/api/admin/connectivity/:service` run live server-side connectivity probes across AI, publishing and studio services without exposing secrets. Cloud clip routes live under `/api/media/scene-clips`. [API entry point](server.ts) · [Settings catalog](src/types/admin.ts) · [Connectivity checker](server/connectivityChecker.ts)
3. `/api/pipeline/*` and the generation MCP tools resolve the active provider for each operation. Text generation can use Gemini Interactions or OpenAI JSON output with local validation. Stage 4 narration can use the saved voiceover, local synthesis, Gemini or ElevenLabs. Cloud captions transcribe dry narration with Deepgram or ElevenLabs. Video is made in one pass only, as one film of the whole storyboard (decision D-04, phase 06.1): `routing.sceneClips` is always `one-pass`, and no new scene clip can be started. Clips made earlier are read-only: Stage 3 lists them under "Earlier scene clips" for download, and new masters never use them. [Pipeline service](server/pipelineService.ts) · [Provider clients](server/providerClient.ts) · [Whole video job](server/jobs/handlers/video.ts) · [Stored scene clips](server/sceneClips.ts)
4. The headless renderer feeds native Canvas frames and mixed audio to FFmpeg. FFprobe and FFmpeg measure duration, dimensions, frame rate, codecs, bitrate and audio continuity. Externally produced videos (`MP4`, `MOV`, `WebM`, `MKV`, `M4V`) can also be streamed into the studio via `POST /api/media/upload`, validated by FFprobe, optionally normalized to `1080×1920` H.264/AAC, and managed alongside studio-rendered episodes in Stage 4, Stage 5 and the Video Catalogue. `GET /api/media/artifacts` indexes saved render artifacts across all topics in a single scan. [Headless renderer](server/headlessRenderer.ts) · [Media engine](server/mediaEngine.ts)
5. Stage 5 builds metadata, supports one-click official uploads via `POST /api/publish/:platform` and `POST /api/publish/all` (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph API Instagram Reels & Facebook Reels), records saved upload receipts and telemetry, and routes feedback actions back to Stages 1–3. Long-running work (renders, voiceovers, scene clips) runs as durable jobs in the web process's worker (see Durable jobs). Automated analytics collection remains a future milestone. Jobs, versions and approvals are covered by `pg_dump` backups but not by workspace Export/Import. [Publishing adapters](server/publishers/index.ts) · [Feedback engine](src/utils/feedbackEngine.ts) · [Beta gates](BETA_READINESS.md)
