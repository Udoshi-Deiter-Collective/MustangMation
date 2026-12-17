---
phase: 01-observability-acceptance-harness-housekeeping
reviewed: 2026-12-17T01:22:41Z
depth: standard
diff_base: 3ffcb5c
files_reviewed: 52
files_reviewed_list:
  - .dockerignore
  - .env.example
  - .github/workflows/ci.yml
  - .gitignore
  - mcp-stdio.ts
  - package.json
  - playwright.config.ts
  - server.ts
  - server/adminAuth.ts
  - server/errorHandler.ts
  - server/headlessRenderer.ts
  - server/logger.ts
  - server/mcpServer.ts
  - server/mediaUpload.ts
  - server/pipelineService.ts
  - server/providerClient.ts
  - server/providerLog.ts
  - server/publishers/index.ts
  - server/publishers/types.ts
  - server/requestContext.ts
  - server/requestLimits.ts
  - server/sceneClips.ts
  - src/App.tsx
  - src/components/AdminCredentialRow.tsx
  - src/components/AdminPanel.tsx
  - src/components/ErrorReference.tsx
  - src/components/SceneClipControls.tsx
  - src/components/Stage2ScriptWriter.tsx
  - src/components/Stage3Animator.tsx
  - src/components/Stage4VideoProducer.tsx
  - src/components/Stage5PublisherMonitor.tsx
  - src/components/StudioLogin.tsx
  - src/components/ToastRegion.tsx
  - src/components/UploadVideoModal.tsx
  - src/components/VideoCatalogue.tsx
  - src/utils/apiClient.ts
  - src/utils/apiError.ts
  - src/utils/productionRun.ts
  - src/utils/studioRequest.ts
  - src/utils/toast.ts
  - e2e/acceptance.spec.ts
  - e2e/failure.spec.ts
  - e2e/global-teardown.ts
  - e2e/support/studio.ts
  - e2e/visual.spec.ts
  - server/correlation.test.ts
  - server/logger.test.ts
  - server/mcpServer.test.ts
  - server/providerLog.test.ts
  - server/requestLimits.test.ts
  - src/utils/apiError.test.ts
  - src/utils/productionRun.test.ts
findings:
  critical: 0
  warning: 5
  info: 10
  total: 15
status: issues_found
---

# Phase 01: Code Review Report

**Reviewed:** 2026-12-17T01:22:41Z
**Depth:** standard
**Diff base:** 3ffcb5c
**Files Reviewed:** 52
**Status:** issues_found

## Summary

I reviewed the phase 01 source diff: the pino logger and redaction, the AsyncLocalStorage correlation context, body and upload limits, the MCP error paths, provider and publisher call logging, the `ErrorNotice`/`StudioApiError` UI conversions, the Playwright harness and the CI `e2e` job with its lockfile guard.

The core contracts hold. The server always generates the correlation ID and ignores inbound IDs. The ID is on every response header, and the `res.json` wrapper adds it to every JSON body with status 400 or higher, including body-parser 413/400, the `/api` 404 and the MCP 401/503 envelopes. Provider and publisher log lines record host plus normalized path only, so query-string tokens (`upload_id`, `upload_token`, signed CloudFront URLs) never reach the logs. Request and response bodies are never logged. MCP tool errors carry `correlationId`, and the stdio logger writes to stderr. `dotenv/config` defaults to `quiet: true`, so stdout stays clean. The React conversions are type-safe and I found no state bugs.

Every finding below was checked against the code. Where the code alone did not settle it, I reproduced the behaviour in a scratch harness using the project's express 4 and pino 10.4.0. Main concerns:

1. **Redaction gaps.** Capitalized `Authorization`, snake_case OAuth fields and anything three or more levels deep (including `err.cause.*`) are not redacted. I confirmed this empirically.
2. **Body-limit classification mismatch.** `classifyBodyLimit` is case- and trailing-slash-sensitive, but Express routing is not. This bypasses the 16 KB sign-in limit. It can also hang the upload handler permanently, leaking a temp directory and a file descriptor (reproduced).
3. **Unsafe media JSON ceiling.** `STUDIO_MEDIA_JSON_LIMIT_MB` can be set above V8's maximum string length. raw-body would then throw inside a stream listener and crash the process.
4. **Weak unlisted-check test.** The YouTube unlisted-check failure test can never catch a regression in the gate it targets (see WR-04; the suspected test-order coupling is not the real problem).
5. **Unlogged errors.** Several 500 paths now return a correlation ID, but the underlying error is never logged under it.

**On the suspected test-order coupling (focus area 5):** the unlisted-check test does **not** depend on the master rendered by `acceptance.spec.ts`. In the full suite, the first failure test clicks "Re-open flag". That goes through `onUpdateStoryboard` → `buildStage4FromStoryboard`, which rebuilds Stage 4 without `masterRender` (src/App.tsx:1074, src/utils/productionRun.ts:5-45). So no master exists by the time the unlisted test runs, in isolated, `--shard` and full-suite runs alike. Isolated and sharded runs therefore pass. The real problem is the opposite one, covered in WR-04.

## Warnings

### WR-01: Redaction misses capitalized `Authorization`, snake_case OAuth fields, depth ≥3 and `err.cause`

**File:** `server/logger.ts:8-22` (test: `server/logger.test.ts:14-25`)

**Issue:** fast-redact paths are case-sensitive and match only the exact depths listed. I ran `createStudioLogger` against pino 10.4.0. None of these were redacted:
- `{ headers: { Authorization: 'Bearer …' } }`: the codebase itself builds header objects with a capital `Authorization` (`server/providerClient.ts:352`, `:400`; Runway headers in `sceneClips.ts`).
- `{ access_token, refresh_token, client_secret, api_key }`: the shapes of the Google and TikTok OAuth refresh bodies and responses (`server/publishers/youtube.ts:35-53`, `tiktok.ts:47-63`).
- `err.config.headers.authorization` (depth 3) and `err.cause.headers.authorization`. `errWithCause` serializes `cause` as a nested object, so anything under it sits at depth 3 or more.

I found no code path that logs these shapes today. Bodies are not logged, and publisher and provider errors are re-thrown as clean `publishError`/`providerError`. But D-10 promises redaction as the safety net, and the unit test only proves lowercase keys at depth 2 or less. The likely way this breaks: someone adds a log line that includes an `err` with `config`/`headers`, or a third-party SDK error reaching `formatApiError`'s "Unhandled studio error" branch (`pipelineService.ts:87`) carries request headers. The bearer token or OAuth secret would then be written to stdout and collected by Docker/systemd.

**Fix:** Add case and snake variants, and cover `err`/`cause` explicitly. A serializer that walks keys case-insensitively is more robust than enumerating every depth:
```ts
const SENSITIVE = /^(authorization|cookie|set-cookie|password|api[-_]?key|x-goog-api-key|xi-api-key|(access|refresh|id)[-_]?token|token|(client[-_]?)?secret|value)$/i;
function scrub(v: unknown, depth = 0): unknown {
  if (!v || typeof v !== 'object' || depth > 6) return v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SENSITIVE.test(k) ? '[REDACTED]' : scrub(x, depth + 1)]));
}
// serializers: { err: (e) => scrub(pino.stdSerializers.errWithCause(e)) }, and keep redact paths for top-level fields
```
Extend `logger.test.ts` with `Authorization`, `access_token`, `refresh_token`, `client_secret`, `api_key`, a depth-3 key and an `Error` with `cause.headers.authorization`.

### WR-02: `classifyBodyLimit` is case- and trailing-slash-sensitive while Express routing is not: bypasses the 16 KB auth limit and can hang uploads forever, leaking a temp dir and a file descriptor

**File:** `server/requestLimits.ts:18-23`, `server/mediaUpload.ts:41-85`

**Issue:** Express 4 matches routes case-insensitively and ignores a trailing slash by default (`case sensitive routing` and `strict routing` are not set anywhere). `classifyBodyLimit` uses exact `===` and a case-sensitive regex on `req.path`. I reproduced both consequences with the project's express:
1. `POST /API/AUTH/LOGIN` with a 100 KB JSON body returns 200. It is classified `standard` (10 MB) but still routed to `app.post('/api/auth/login')`. Unauthenticated clients can therefore make the server buffer and `JSON.parse` 10 MB bodies on the public sign-in route, 625 times the documented 16 KB limit.
2. `POST /api/media/upload/` or `/API/MEDIA/UPLOAD` with `Content-Type: application/json` is classified `standard`, so `express.json` consumes the stream. `handleMediaUpload` then runs `mkdtempSync` (line 41) and opens `fs.createWriteStream` before attaching `data`/`end` listeners to an already-ended stream. `end` never fires again and `aborted` never fires on a completed request, so the promise at line 44 never settles and `finally` (line 110) never runs. Each such request permanently leaks one `.upload-*` directory and one open fd. A signed-in user (or a client bug adding a trailing slash) can exhaust file descriptors. In my repro the client timed out and the server-side handler never completed.

**Fix:** Normalize before classifying, and make the upload handler refuse a consumed stream:
```ts
export function classifyBodyLimit(rawPath: string): BodyLimitKind {
  const path = rawPath.toLowerCase().replace(/\/+$/, '') || '/';
  if (path === '/api/media/upload') return 'upload';
  if (/^\/api\/(auth|admin)(?:\/|$)/.test(path)) return 'account';
  if (path === '/api/media/transcode') return 'media';
  return 'standard';
}
// mediaUpload.ts, before mkdtempSync:
if (req.readableEnded || req.complete) { res.status(400).json({ error: 'Upload body was already consumed. Send the video as a raw body.' }); return; }
```
Alternatively, `app.set('case sensitive routing', true); app.set('strict routing', true)` makes routing match the classifier. Add requestLimits tests for `/API/AUTH/LOGIN` (expect 413) and `/api/media/upload/` with a JSON content type (expect a prompt 4xx).

### WR-03: `STUDIO_MEDIA_JSON_LIMIT_MB` ceiling of 1024 exceeds V8's maximum string length; a large transcode body crashes the process

**File:** `server/requestLimits.ts:34`

**Issue:** `express.json` passes `encoding: 'utf-8'` to raw-body 2.5.3. raw-body decodes incrementally with `buffer += decoder.write(chunk)` inside its `data` listener, with no try/catch (`node_modules/raw-body/index.js:266`). V8's maximum string length on 64-bit is 0x1fffffe8 (about 512 MiB). With the clamp allowing up to 1024 MB, a body larger than about 512 MiB to `/api/media/transcode` makes the concatenation throw `RangeError: Invalid string length` from inside a stream `emit`. That becomes an uncaught exception, and no `uncaughtException` handler exists, so the whole studio process exits. Even below 512 MiB, the body is held as a raw string and then as the parsed object, so a single request can use well over 1 GB of heap. An operator raising the limit "to be safe" turns a signed-in user's oversized browser-recorded master into an outage.

**Fix:** Clamp to a ceiling that is safe for in-memory JSON, and say so in `.env.example`:
```ts
mediaJsonMb: clampedInt(env.STUDIO_MEDIA_JSON_LIMIT_MB, 1, 256, 50),
```
Update `.env.example` (`1-256`) and the limits table in `APPLICATION_ARCHITECTURE.md`. Masters larger than that should use the streaming `/api/media/upload` path.

### WR-04: The YouTube-unlisted failure test cannot detect a regression in the gate it targets

**File:** `e2e/failure.spec.ts:44-59`

**Issue:** When this test runs, Topic 013 never has a master render:
- In the full suite, the preceding test's "Re-open flag" (line 16) calls `handleToggleFlag` → `onUpdateStoryboard` → `buildStage4FromStoryboard(…, prev.stage4)`. That function rebuilds Stage 4 without carrying `masterRender` (`src/App.tsx:1074-1084`, `src/utils/productionRun.ts:5-45`), so the master from `acceptance.spec.ts` is erased.
- In isolated or `--shard` runs, the fresh `DATA_DIR` seed has no master.

So `expect(proceed).toBeDisabled()` (line 51) always passes because "Render a master MP4…" is a blocker, whatever the checkbox does. The blocked-reason text comes from `publicationBlockers`, a separate function from the `canRecordPublication` that drives `disabled`. After `checkbox.check()`, the test only asserts the label left the panel, never that the button enables. If `canRecordPublication` stopped honouring `youtubeUnlistedVerified`, or the checkbox `onChange` stopped persisting, this e2e test would still pass. TEST-03's second path is therefore not actually proven end-to-end. The unit tests in `productionRun.test.ts:49-53` do cover the gating logic.

**Fix:** Give the test a state where the checkbox is the only blocker, then assert both directions. For example, `page.route('**/api/media/render-headless', …)` can fulfil a passing `MasterRenderResult`, or the test can render once in a `beforeAll`. Then:
```ts
await checkbox.uncheck();
await expect(proceed).toBeDisabled();
await expect(page.getByTestId('publish-blocked-reason')).toContainText('YouTube Unlisted Copyright Pre-Check');
await checkbox.check();
await expect(proceed).toBeEnabled();
await expect(page.getByTestId('publish-blocked-reason')).toHaveCount(0);
```
Alternatively, have the "unapproved storyboard" test restore state without erasing the master. Either way, document in the spec that tests within `failure.spec.ts` share workspace state.

### WR-05: Several 500 paths return a correlation ID but never log the underlying error (OBS-03 / D-06 gap)

**File:** `server/adminAuth.ts:123-128`, `server/adminAuth.ts:196`, `server/adminAuth.ts:210`, `server/publishers/index.ts:64-72`

**Issue:** `settingsAction` and both connectivity routes use a bare `catch {}` and respond with a fixed 500. The publish-all aggregator turns any rejection without a `statusCode` into `Could not publish to <platform>.` and logs nothing. Because of the `res.json` wrapper and the new `correlationId` on `PublishAllOutcome`, the editor now sees a Reference. But `grep <id>` only finds the `request completed` line, or for publish-all a `provider call … category: failed` line with no message or stack. The most likely admin failure, a settings-key decryption or permission error, is exactly the one the reference cannot explain. D-06 requires the full error at `error` level under the same ID.

**Fix:**
```ts
function settingsAction(res: Response, action: () => void) {
  try { action(); } catch (err) {
    getLogger().error({ err }, 'admin settings action failed');
    res.status(500).json({ error: 'Could not access admin settings. Check storage permissions and the settings key.' });
  }
}
// connectivity routes: catch (err) { getLogger().error({ err, service }, '…'); … }
// publishers/index.ts, in the rejected branch when statusCode is absent:
getLogger().error({ err: result.reason, platformId }, 'publish failed');
```
Logging the full `err` here makes WR-01's depth and cause coverage matter more, so fix WR-01 together with this.

## Info

### IN-01: MCP stdio reports every failure as `-32700 Parse error: <raw message>`; `null` input leaks a raw TypeError

**File:** `mcp-stdio.ts:39`, `server/mcpServer.ts:249`
**Issue:** `handleMcpJsonRpc` reads `req.id` before its `!req` guard, so a stdio line of `null` throws `TypeError: Cannot read properties of null (reading 'id')`. The stdio catch returns that text verbatim as a "Parse error". It is benign, but it contradicts "raw exception text no longer reaches clients" and uses the wrong JSON-RPC code (-32600, invalid request, is correct for this case). HTTP is unaffected because body-parser's strict mode rejects a top-level `null`.
**Fix:** In `handleMcpJsonRpc`, read `const id = req && typeof req === 'object' ? req.id ?? null : null;` and keep the `!req` check first. In `mcp-stdio.ts`, separate the `JSON.parse` failure (-32700 with a fixed message) from other errors (route them through `formatApiError` → -32603 with `data.correlationId`).

### IN-02: Upload overflow leaves the connection held open

**File:** `server/mediaUpload.ts:57-66`
**Issue:** On streaming overflow the handler calls `req.pause()`, rejects, and sends 413, but never closes the socket or drains the request. A data listener was attached, so Node does not auto-dump the body. The socket stays paused until `server.requestTimeout` (300 s by default), and the browser's XHR may keep waiting on the stalled upload instead of seeing the 413. The same applies to the `aborted` path. This behaviour existed before the phase; the code moved verbatim from `server.ts`.
**Fix:** Before sending the 413, call `res.setHeader('Connection', 'close')`, then `req.unpipe?.(); req.destroy()` after `res.on('finish')`. Do the same for the early `Content-Length` 413 at line 36.

### IN-03: Generic 500s show the reference twice

**File:** `server/pipelineService.ts:90`, `src/components/ErrorReference.tsx`
**Issue:** The fixed 500 message embeds `Reference <full UUID>.`, and every notice also renders the `Reference: 3f2b8c1e` chip. Editors see a 36-character ID in the sentence and an 8-character one in the chip. D-06 asks for the ID in the message, but in the UI the duplication is noise. The e2e test at `failure.spec.ts:80` only passes `toContainText('Reference')` because of the message text.
**Fix:** On the client, strip a trailing `Reference <uuid>.` from `message` when `correlationId` is present (in `apiErrorFromResponse`), keeping the server text intact for API and MCP callers.

### IN-04: Aborted requests produce no completion log line

**File:** `server/requestContext.ts:69`
**Issue:** The completion line is emitted only on `res` `finish`. Cancelled uploads and clients that disconnect mid-render never emit `finish`, so they have no `request completed` line with route, status, user and duration (D-09).
**Fix:** Listen to `close` as well, with a once-guard, and log `status: res.writableFinished ? res.statusCode : 499` (or `aborted: true`).

### IN-05: The rationale comment for `rebindRequestContext` is inaccurate

**File:** `server/requestContext.ts:91-93`
**Issue:** raw-body 2.5.3, used by body-parser 1.20.9, binds its callbacks with `AsyncResource` (`raw-body/index.js:317-326`). In a scratch app, ALS context survived `express.json` on both the success path and the `entity.too.large` / `entity.parse.failed` error paths. The middleware is harmless but redundant. The comment, and the matching one in `requestLimits.ts:69`, will mislead the next maintainer into adding more rebinding.
**Fix:** Reword both comments as defensive ("in case a parser loses async context") or remove the rebind and keep the `correlation.test.ts` "context survives body parsing" test as the guard.

### IN-06: The e2e server does not blank publishing credentials from a developer `.env`

**File:** `playwright.config.ts:49-67`
**Issue:** Only the AI-provider keys and `MCP_API_TOKEN` are set to empty strings. `YOUTUBE_CLIENT_ID/SECRET/REFRESH_TOKEN`, `TIKTOK_*`, `IG_ACCESS_TOKEN`, `FB_PAGE_ACCESS_TOKEN`, `META_PAGE_ACCESS_TOKEN`, `IG_BUSINESS_ACCOUNT_ID`, `FB_PAGE_ID`, `GEMINI_TEXT_MODEL` and `GEMINI_TTS_MODEL` still load from a local `.env` into the "credential-free" run (D-15). No current spec clicks a publish or connectivity action, so nothing is spent today, but a future spec could post to a real account.
**Fix:** Build the blank list from `CREDENTIALS` in `src/types/admin.ts` (`Object.values(CREDENTIALS).map((c) => [c.env, ''])`), and add the Meta and Gemini model variables.

### IN-07: The temp `DATA_DIR` is created on config load and can leak

**File:** `playwright.config.ts:9`, `e2e/global-teardown.ts`
**Issue:** `mkdtempSync` runs whenever the config is evaluated. Any invocation that does not reach `globalTeardown` leaves a `mustangmation-e2e-*` directory behind: a SIGKILL'd run, a CI cancel, or an invocation that loads the config without running tests. After the acceptance spec, that directory holds rendered MP4s. The teardown's path guard is correct.
**Fix:** Create the directory lazily in a `globalSetup` (exporting the path through `process.env` before `webServer` starts is not possible, so alternatively have the webServer command `mktemp -d` itself), or sweep stale `mustangmation-e2e-*` directories older than a day at setup.

### IN-08: Circular imports between logger modules

**File:** `server/providerLog.ts:3` ↔ `server/providerClient.ts:6`; `server/logger.ts:2` ↔ `server/requestContext.ts:4`
**Issue:** Both pairs work only because the cross-module symbols are used at call time, not at module evaluation. A future top-level call, such as a module-level `getLogger().child(...)` in `requestContext.ts` or a constant derived from `isProviderError`, would hit a TDZ or `undefined` binding depending on load order.
**Fix:** Move `isProviderError` and the `PROVIDER_ERROR` symbol into a small `providerError.ts` that both modules import. Pass `getCorrelationId` into the logger via a setter, or move `normalizePathForLog` and the ALS store into a dependency-free module.

### IN-09: MCP 413/400 body-parser errors are not JSON-RPC envelopes

**File:** `server/requestLimits.ts:70`
**Issue:** An oversized or malformed `/api/mcp` request gets `{ error, correlationId }`, while every other MCP failure, including 401, uses `{ jsonrpc, id, error: { code, message, data } }`. Strict JSON-RPC clients may report "invalid response" instead of the limit message.
**Fix:** When `req.path === '/api/mcp'`, respond with `{ jsonrpc: '2.0', id: null, error: { code: type === 'entity.parse.failed' ? -32700 : -32600, message: error } }`. The `res.json` wrapper already injects `data.correlationId`.

### IN-10: The provider-log `attempt` field is always 1

**File:** `server/providerLog.ts:91`, `server/pipelineService.ts:245-257`, `server/providerClient.ts:327-330`
**Issue:** Gemini retries happen inside the SDK (`retryOptions`, `geminiRequestOptions`), so `trackProviderCall` logs one line per logical call with `attempt: 1` and a separate `maxAttempts`. The line therefore reports `attempt: 1` even when the call succeeded on attempt 3 after two 503s, so D-12's `attempt` field is misleading for retried calls.
**Fix:** Either rename the field to `attempts` and fill it from the SDK's retry hook, if available, or drop `attempt` for SDK-retried calls and keep `maxAttempts`. Document that latency includes retries.

---

_Reviewed: 2026-12-17T01:22:41Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
