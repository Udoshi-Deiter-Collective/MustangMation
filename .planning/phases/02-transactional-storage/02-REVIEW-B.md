---
phase: 02-transactional-storage
area: B (server routes, boot, MCP, settings)
reviewed: 2026-12-17T05:09:42Z
depth: standard
diff_base: 2120d43
reviewed_ref: feature/phase-02-transactional-storage @ 3253713
files_reviewed: 18
files_reviewed_list:
  - server.ts
  - mcp-stdio.ts
  - server/workspaceRoutes.ts
  - server/idempotency.ts
  - server/routeRecording.ts
  - server/backupScheduler.ts
  - server/adminSettings.ts
  - server/adminSettingsStore.ts
  - server/adminAuth.ts
  - server/mcpServer.ts
  - server/headlessRenderer.ts
  - server/storage.ts
  - server/pipelineService.ts
  - server/mediaUpload.ts
  - Dockerfile
  - docker-compose.yml
  - .env.example
  - .github/workflows/ci.yml
findings:
  critical: 1
  warning: 7
  info: 11
  total: 19
status: issues_found
---

# Phase 2: Code Review Report, Area B (routes, boot, MCP, settings)

**Reviewed:** 2026-12-17T05:09:42Z
**Depth:** standard (with targeted cross-file tracing into server/db/*)
**Files Reviewed:** 18, plus their tests
**Status:** issues_found

## Summary

`idempotent()` sits in front of the handler on all 12 paid or expensive routes (script, storyboard, critic, tts, upload, transcode, render-headless, scene-clips, publish-package, feedback, publish/all, publish/:platform) and on the 4 workspace write routes. It runs after `requireSession`, `sameOriginMutation` and the body parsers, so the request hash covers the parsed body. Concurrent requests with the same key are serialized correctly. The losing insert blocks on the unique index, re-selects `FOR UPDATE`, and gets `409 IDEMPOTENCY_IN_PROGRESS`. A different body gets 422.

The main problem is the middleware's `'close'` handling. When the client connection drops while the handler is still running, the middleware deletes the key. The client's built-in network retry, or any manual retry with the same key, then runs the provider again. It can run concurrently with the original. On `publish/all` that means a second public post. I reproduced the Node behaviour on v22: `'close'` fires before the handler finishes, and `'finish'` never fires.

Confirmed items from the brief:
- **(1) Wiring and route-level test:** `idempotent()` runs before the provider on every paid route. There is no route-level test proving exactly one provider call on replay (B-WR-04).
- **(2) Own error bodies:** the error bodies use the same shape as `formatApiError` (`error`, `code`, `retryable`, `correlationId`). This is a minor duplication only (B-IN-01).
- **(3) Boot order:** `server.ts:100-103` runs `assertSchemaCurrent → bootstrapStorage (migrateAdminSettingsFile first, firstStart.ts:100) → initAdminSettings`, registers routes, then calls `listen` at :609. Only after that do the backup scheduler and the idempotency sweep start. `mcp-stdio.ts:15-23` runs the same sequence without the backup scheduler or the sweep. Both are correct.

Checked with no finding:
- **TTS replay path confinement:** `routeRecording.ts:40` re-validates `topicCode` and `filename` from the stored row through `assertSafeTopicCode`, `assertSafeFilename` and `resolveArtifactFilePath`.
- **Backup prune:** `WORKSPACE_BACKUP_RE` cannot match `workspace-preimport-*`. Pruning goes through `resolveConfinedPath`.
- **Health endpoint:** the 2 s race is correct, and the timer is cleared.
- **MCP auth:** still compares with `timingSafeEqual`.
- **Credentials:** ciphertext only in `studio.admin_credentials`. The key stays in env or `DATA_DIR`.
- **Compose:** the password is required (`:?`) and no Postgres port is published.
- **SQL logging:** `toStorageError` logs only identifiers. Nothing on the reviewed paths logs SQL parameters.

**Note for the orchestrator:** during this review the shared checkout at `/home/smudoshi/Github/UDC/Mustangmation` was switched to `main` (HEAD b22cb26) by another session. All code was read from `feature/phase-02-transactional-storage` via `git archive`. No source was modified.

## Critical Issues

### B-CR-01: A client disconnect releases the idempotency key while the paid handler is still running

**File:** `server/idempotency.ts:136-148`
**Issue:** `res.once('close', () => settle(false))` treats any `'close'` without a prior `'finish'` as a failure. It calls `releaseIdempotent`, which deletes the `in_progress` row, and stops the heartbeat. Node emits `'close'` on `ServerResponse` as soon as the socket is destroyed, while the async handler is still awaiting the provider. I verified this on Node 22.22: the events arrive in the order `close writableFinished=false`, then `handler-done`, with no `'finish'`. When the handler later calls `res.json(...)`, `settled` is already `true`, so the result is never stored.
**Failure scenario:**
1. An editor clicks Publish all. `studioRequest` sends `Idempotency-Key: K`.
2. Wi-Fi drops, or Apache's proxy timeout closes the upstream socket. The server sees `'close'` and deletes K.
3. `studioRequest` (`src/utils/studioRequest.ts:58-64`) retries the same key after 500 ms. `beginIdempotent` returns `new`, and a second `publishEpisodeToAll` runs alongside the first. The video is posted twice to YouTube, TikTok, Instagram and Facebook.

The same applies to script, storyboard, TTS, render (paid TTS and captions inside `renderHeadlessMaster`), scene clips (Veo) and feedback. This breaks the "no duplicate paid calls on retry" constraint on exactly the path idempotency exists to protect.
**Fix:** release only on a real handler failure. When the client goes away, keep the row locked and heartbeating until the handler actually produces its result, then store that result:
```ts
let clientGone = false;
res.json = ((body?: unknown) => {
  captured = { status: res.statusCode, body };
  const out = originalJson(body);
  if (clientGone) settle(true);          // 'finish' will never fire on a destroyed socket
  return out;
}) as Response['json'];
res.once('finish', () => settle(true));
res.once('close', () => {
  if (res.writableFinished) return;      // normal path, 'finish' already handled it
  clientGone = true;                     // keep heartbeat + lock; do NOT release
});
```
`settle(true)` must also complete when the socket is gone, using `captured`. Add a test that aborts the request mid-handler, retries with the same key, and asserts the provider stub ran once and the retry received the replayed body (or a 409 followed by the replay).

## Warnings

### B-WR-01: Failures after the provider has been paid release the key, so a retry pays again

**File:** `server/routeRecording.ts:84-98`, `server.ts:227-235` and `server.ts:296-303`, `server/headlessRenderer.ts:213-224`, `server/idempotency.ts:84-86` and `:194-209`
**Issue:** `isTransient(status)` treats any status ≥500 as "release the key". Several handlers turn a failure into a 5xx after the money is already spent:
- `/api/media/render-headless` (topicCode path): `renderHeadlessMaster` may call `runStage4TtsSynthesis` and `transcribeCaptions` (headlessRenderer.ts:142, 155). After that, `recordArtifactOrFail` deliberately maps a DB failure to 503.
- `/api/media/render-headless` (topicId path) and the MCP `render_master_mp4` tool: `renderWorkspaceMaster` calls `recordRenderArtifact` and `applyWriteBatch` after the render. A DB outage gives 503 (or 500 from `toStorageError`).
- `/api/pipeline/tts`: after `runStage4TtsSynthesis`, `fs.writeFileSync` (ENOSPC or EACCES) gives 500.
- MCP paid tools (`generate_script`, `synthesize_voiceover`, ...): a 503 from `commitWorkspaceEdit` reaches `runIdempotentTool`, which calls `releaseIdempotent`.

**Failure scenario:** PG restarts during a 90 s render with ElevenLabs narration. `recordArtifactOrFail` returns 503 and the key is released. The client retries, re-renders and pays for TTS and transcription again. The MP4 from the first run is already on disk.
**Fix:** once the paid step has succeeded, never return a transient status. Do what `recordReceiptsWithRetry` already does for publishing: retry the DB write briefly, then respond 200 with `{ ...result, artifactRecorded: false }` and log it. For TTS, store the result or a 4xx-class `__error` before the disk write can fail. Alternatively, give `idempotent()` an "after spend" marker (for example `res.locals.idempotencySpent = true`) that makes `settle` store even 5xx outcomes.

### B-WR-02: The import route's `compact` hook also rewrites stored error responses, so a replayed 400 or 428 loses its message

**File:** `server/workspaceRoutes.ts:175-178`, `server/idempotency.ts:141-143`
**Issue:** `settle` applies `options.compact` to every non-transient outcome, including 400, 409 and 428. The import hook reduces every body to `{ preImportBackup: '' }`. On replay, `expand` returns `{ snapshot: <entire workspace>, preImportBackup: '' }` with the original error status.
**Failure scenario:** an operator imports an invalid file. The server answers `400 "The workspace file is not valid: …"`, but the response is lost on a flaky link. The client's same-key retry receives a 400 with no `error` field and a multi-MB snapshot. The user sees "Request failed (400)" and the validation problems are gone. The same happens to the 428 confirmation response.
**Fix:** only compact and expand successful bodies. In `settle`, call `compact` only when `outcome.status < 300`. In the replay branch, call `expand` only when `result.status < 300`. Alternatively, guard inside the hooks:
```ts
compact: (body) => (body && typeof body === 'object' && 'snapshot' in body)
  ? { preImportBackup: (body as ImportResponse).preImportBackup ?? '' } : body,
expand: async (stored) => (stored && typeof stored === 'object' && 'preImportBackup' in stored && !('error' in stored))
  ? { snapshot: await readSnapshot(getSql()), preImportBackup: (stored as { preImportBackup: string }).preImportBackup } : stored,
```

### B-WR-03: MCP `EDIT_CONFLICT`, and tool results flagged `isError`, are stored under the key, so the advised retry replays the same failure

**File:** `server/mcpServer.ts:619-630`, `server/idempotency.ts:189-210`
**Issue:** `runIdempotentTool` stores non-transient errors, including `ConflictError` (409 `EDIT_CONFLICT`), as completed. It also stores every `isError: true` text result as a completed 200, for example "requires storyboard scenes". The tool schema tells agents to "Reuse the same value when retrying this exact call". The conflict message tells them to "Re-read the workspace … and call the tool again". An agent that follows both instructions sends the same arguments with the same key and gets the stored `EDIT_CONFLICT` back until the TTL expires (24 h). The conflict `details` are also dropped on replay. On top of that, the conflict happens after the paid provider call, and the generated script, storyboard or TTS is discarded rather than returned. `synthesize_voiceover` has already overwritten the WAV on disk by the time the run commit fails, so the file on disk no longer matches the run's stage4 metadata.
**Failure scenario:** an agent calls `generate_script` with key K. An editor changes the same run field during generation, so the agent gets `EDIT_CONFLICT`. It re-reads, retries with K, and gets `EDIT_CONFLICT` again indefinitely. Or it switches keys and pays for generation a second time.
**Fix:**
1. Do not store `EDIT_CONFLICT`. Treat it like a transient failure, or store it with a marker that a later attempt with the same key may re-run.
2. Make the hint explicit: "…call the tool again with a new idempotencyKey".
3. For paid tools, include the generated payload in the conflict result so the agent can re-apply it without paying again.
4. In `synthesize_voiceover`, write the WAV only after a successful commit, or to a temp name that is renamed after commit.

### B-WR-04: No route-level test proves a paid route calls its provider once on replay, and no test covers a client abort

**File:** `server/idempotency.test.ts` (tests at 85-185), `server/workspaceRoutes.test.ts:122`, `server/mcpServer.test.ts:646`
**Issue:** this confirms brief item 1. The idempotency tests exercise the middleware on a synthetic Express app. The only same-key replay tests on real routes cover `/api/workspace/batch` and the non-paid MCP `apply_telemetry_feedback`. Nothing stubs a provider (`runStage2ScriptGeneration`, `runStage4TtsSynthesis`, `publishEpisodeToAll`) and asserts one call across first request plus replay. Nothing tests a client abort or the `'close'`-before-`'finish'` path, which is how B-CR-01 went unnoticed.
**Failure scenario:** a future edit moves `idempotent()` after a handler, drops it from a route, or changes `settle`. CI stays green while paid calls double.
**Fix:** add a table-driven test over the 12 paid routes. Mount the real `createApp` routes, or extract the route registration into `registerPipelineRoutes(app)` so it can be mounted. Stub the provider, send the same key twice and assert `calls === 1` plus `Idempotent-Replayed: true`. Add one abort case with `AbortController` (see B-CR-01) and one 5xx-after-spend case (see B-WR-01).

### B-WR-05: The scheduled backup deadlocks the whole studio when `DATABASE_POOL_MAX=1`

**File:** `server/backupScheduler.ts:36-45`, `server/db/pool.ts:43`
**Issue:** `runScheduledBackup` opens `sql.begin(...)`, which reserves a pool connection and holds the advisory xact lock. Inside it, `writeWorkspaceBackup(sql, …)` runs `exportWorkspace` and `readSnapshot` on the outer `sql`, which needs a second connection. `DATABASE_POOL_MAX` is clamped to 1..50, so 1 is a supported value. With max=1 the export waits forever for the connection its own transaction holds. Every request then queues behind it. `statement_timeout` does not help because no statement is running, and no `idle_in_transaction_session_timeout` is set.
**Failure scenario:** an operator sets `DATABASE_POOL_MAX=1` on a small host. Five seconds after boot (`FIRST_RUN_DELAY_MS`), every API call hangs.
**Fix:** run the export inside the same transaction by passing `tx` to `exportWorkspace`/`writeWorkspaceBackup`, which also gives a consistent cursor. Or take the lock with a session-level `pg_try_advisory_lock` on a reserved connection, release it, and then export. Alternatively, clamp the pool minimum to 2.

### B-WR-06: The admin settings refresh can overwrite a newer snapshot with an older one, and its two reads are not consistent with each other

**File:** `server/adminSettingsStore.ts:37-57`, `:73`, `:101`, `:118`
**Issue:** `refreshAdminSettings` assigns `snapshot = await load(sql)` without ordering. A periodic tick that started before a mutation can resolve after the mutation's own refresh and restore the old values. `load` also runs the settings query and the credentials query as two separate statements outside a transaction, so a snapshot can pair old settings with new credentials.
**Failure scenario:** an admin removes a leaked ElevenLabs key or rotates the MCP token. The PUT response shows the change. A tick that started a moment earlier then resolves and puts the old ciphertext back. For up to `ADMIN_SETTINGS_REFRESH_MS` (5 s) `getCredential` keeps using the revoked key, `isValidMcpAuth` accepts the old token and rejects the new one, and the Admin UI shows the old values after a reload.
**Fix:** add a monotonically increasing generation number and apply a result only if it is newer than the last one applied. Read both tables in one `sql.begin('isolation level repeatable read read only', …)`, or in a single query.
```ts
let issued = 0, applied = 0;
async function apply(sql: Sql) { const gen = ++issued; const next = await load(sql); if (gen > applied) { applied = gen; snapshot = next; } }
```

### B-WR-07: `mcp-stdio` can write a non-JSON line to stdout at startup (dotenv 17 banner)

**File:** `mcp-stdio.ts:1`
**Issue:** `import 'dotenv/config'` with dotenv `^17` (17.4.2 installed) prints `◇ injected env (N) from .env // tip: …` through `console.log`, which goes to stdout, whenever a `.env` exists and `DOTENV_CONFIG_QUIET` is not set (`node_modules/dotenv/lib/main.js:294-308`). This line predates Phase 2. However, Phase 2 makes a `.env` with `DATABASE_URL` effectively required for stdio, and the invariant says stdout carries JSON-RPC only. `setLogDestination('stderr')` runs too late to stop it.
**Failure scenario:** Claude Desktop or Codex launches `npm run mcp` from the repo with a `.env`. The first stdout line is not JSON-RPC, so strict clients log a parse error or drop the session.
**Fix:** load dotenv quietly before anything else:
```ts
import dotenv from 'dotenv';
dotenv.config({ quiet: true });
```
Or set `DOTENV_CONFIG_QUIET=true` in the `mcp` npm script. Add a test that spawns `mcp-stdio.ts` with a `.env` present and asserts that every stdout line parses as JSON.

## Info

### B-IN-01: The idempotency middleware builds its own error bodies (brief item 2)

**File:** `server/idempotency.ts:39-43`, `:75-82`
**Issue:** `sendError` produces `{ error, code?, retryable?, correlationId }`, the same shape `formatApiError` returns, so clients see a consistent contract. Two gaps:
- The malformed-key 400 has no `code`, so a client cannot tell it apart from other 400s.
- These responses skip the `formatApiError` warn log. The request-completion log still records the status.

**Fix:** give the errors `statusCode` and `code`, including `IDEMPOTENCY_KEY_INVALID` for malformed keys, and send them through `formatApiError` so there is one serializer.

### B-IN-02: Replayed bodies carry the original request's `correlationId`

**File:** `server/idempotency.ts:112-116`, `server/workspaceRoutes.ts:127`
**Issue:** stored bodies from `formatApiError` and `/batch` include the first request's `correlationId`. On replay, the correlation `res.json` wrapper does not override an existing ID, so the body ID differs from the new `X-Correlation-Id` header. Support staff may search the logs for the wrong ID.
**Fix:** on replay, keep the original as `originalCorrelationId` and set `correlationId` to the current request's ID, or document the behaviour.

### B-IN-03: A TTS replay returns whatever WAV is currently on disk

**File:** `server/routeRecording.ts:33-49`, `server.ts:232`, `server/mcpServer.ts:857`
**Issue:** the voiceover filename is fixed per topic (`VID_<code>_voiceover.wav`). If another TTS request, whether HTTP or MCP, regenerates that topic within the 24 h TTL, replaying the original key returns the newer audio with the original metadata.
**Fix:** store a sha256 or size of the WAV in `audioRef` and return 410 on mismatch, or save each synthesis under a unique filename.

### B-IN-04: On shutdown, keys are released through a newly opened pool, and failed releases block retries for 15 minutes

**File:** `server.ts:615-625`, `server/db/pool.ts:59-63`
**Issue:** `closeSql()` sets `current = null` synchronously. The `'close'` events from `closeAllConnections()` fire on a later tick, so `releaseIdempotent(getSql())` opens a new pool that is never closed and is killed by `process.exit`. Releases that don't finish leave keys `in_progress` for `IDEMPOTENCY_IN_PROGRESS_TIMEOUT_SECONDS` (900 s). The client gives up polling after 300 s (`studioRequest` `pollTimeoutMs`). After a restart, an editor's retry fails with "still being processed" for up to 15 minutes. If B-CR-01 is fixed by not releasing on `'close'`, this release path goes away. Either way, `getSql()` after `closeSql()` should throw.
**Fix:** add a `closed` flag in `pool.ts` that makes `getSql()` throw after shutdown. Optionally, release the active keys explicitly before `closeSql()`.

### B-IN-05: Idempotency completion is fire-and-forget, so a failed write lets the work run again later

**File:** `server/idempotency.ts:141-145`
**Issue:** after `'finish'`, `completeIdempotent` runs unawaited and its errors are only logged. If it fails during a DB blip, the row stays `in_progress` without a heartbeat. Once `locked_until` passes, a same-key retry gets `new` and the provider is paid again.
**Fix:** retry `completeIdempotent` a few times with backoff, as `recordReceiptsWithRetry` does.

### B-IN-06: The admin settings file migration has no advisory lock and labels files it did not import as "migrated"

**File:** `server/adminSettingsStore.ts:158-177`
**Issue:**
1. A server and an `mcp-stdio` process started at the same moment against an empty DB can both pass the `existing.length` check. One then fails with a 23505 unique violation, which becomes a generic 500. Or one fails with a raw `ENOENT` from `renameSync` after the other has renamed the file, and that boot aborts.
2. If an `admin_settings` row already exists, for example after a boot with a wrong `DATA_DIR` followed by an Admin save, the file's credentials are not imported. The file is still renamed to `admin-settings.migrated-*.json`, which suggests it was imported. Only a warn log records what happened.

**Fix:** take `FIRST_START_LOCK` with `pg_advisory_xact_lock` inside the transaction and treat `ENOENT` on rename as done. When a row already exists, rename to `admin-settings.superseded-*.json` and log a restore hint, as `handleLeftoverFile` does for the workspace.

### B-IN-07: The compose healthcheck can report Postgres ready during initdb, and the studio is not restarted

**File:** `docker-compose.yml:13-17`, `:39`, `:42`
**Issue:** `pg_isready -U mustangmation -d mustangmation` uses the Unix socket. The postgres image's temporary init server listens on that socket while initdb runs, then stops and restarts. If the probe passes in that window, `db-migrate.ts` gets ECONNREFUSED or 57P03 and exits 1. With `restart: "no"`, the studio stays down on the first `docker compose up` against a fresh volume.
**Fix:** use `pg_isready -h 127.0.0.1 -U mustangmation -d mustangmation`, which goes over TCP and is unavailable during init. Optionally, add a short connect retry to `scripts/db-migrate.ts`.

### B-IN-08: The render-headless `topicId` path skips range validation and storage-error mapping, and `recordArtifactOrFail` can expose raw error messages

**File:** `server.ts:279-282`, `server/routeRecording.ts:91-96`, `server/db/errors.ts:40`
**Issue:**
1. `Number.isInteger(topicId)` accepts values such as `1e12`. `readItem` does not wrap its errors, so PG 22003 and connection errors reach `formatApiError` raw. That gives a generic 500, which is transient and releases the key, where a 400 or 503 is expected. The full `PostgresError` is also logged.
2. `toStorageError` returns non-PG errors unchanged. `recordArtifactOrFail` then sets `statusCode: 503` on them, so `formatApiError` sends `err.message` to the client, for example a serialization `TypeError`. That defeats the "fixed message for unexpected errors" rule.

**Fix:** validate `0 ≤ topicId ≤ 2^31-1` (as `parsePublishBody` already does) and wrap the reads with `toStorageError`. In `recordArtifactOrFail`, turn non-storage errors into `new StorageUnavailableError()` instead of reusing the original error object.

### B-IN-09: The restore command in `.env.example` is missing `--replace-all`

**File:** `.env.example:41`
**Issue:** the file says `npm run db:import -- --file <path>`. The CLI requires `--check` or `--replace-all` (`scripts/db-import.ts:12`), and the startup refusal message uses `--replace-all --file` (`server/db/firstStart.ts:20`). Run as documented, the command only prints usage.
**Fix:** `Restore with: npm run db:import -- --replace-all --file <path>`.

### B-IN-10: The pre-import snapshot is taken before the writer lock

**File:** `server/workspaceRoutes.ts:190`, `server/db/workspaceImport.ts:44-56`
**Issue:** `writeWorkspaceBackup` runs before the replace transaction takes `WRITER_LOCK`. Per-item writes committed between the snapshot and the replace are overwritten by the import and are also missing from the safety-net file. The window is short (one export), but D-17 promises a snapshot of what the import replaces.
**Fix:** take the snapshot inside the replace transaction after `withWriterLock(tx)`, by passing `tx` to the export. Write the file before commit and delete it if the transaction rolls back.

### B-IN-11: The `media.upload` request hash does not cover the uploaded bytes

**File:** `server/idempotency.ts:103`, `server.ts:248`
**Issue:** the upload body is a raw stream, so `req.body` is undefined and the hash covers only the method and URL (query). Reusing a key with a different file and the same query replays the earlier upload's result instead of returning 422. Today's client sends a fresh key per upload, so this matters only for third-party callers.
**Fix:** include `content-length`, and optionally a client-supplied `X-Content-SHA256`, in the hash for this scope. Or document that upload keys are single-use per file.

---

_Reviewed: 2026-12-17T05:09:42Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
