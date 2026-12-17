---
phase: 01-observability-acceptance-harness-housekeeping
fixed_at: 2026-12-17T01:45:00Z
review_path: .planning/phases/01-observability-acceptance-harness-housekeeping/01-REVIEW.md
iteration: 1
findings_in_scope: 8
fixed: 8
skipped: 0
deferred: 7
status: all_fixed
---

# Phase 01: Code Review Fix Report

**Fixed at:** 2026-12-17T01:45:00Z
**Source review:** .planning/phases/01-observability-acceptance-harness-housekeeping/01-REVIEW.md
**Base commit:** c4d174c
**Iteration:** 1

**Summary:**
- Scope (set by the orchestrator): WR-01 to WR-05, IN-01, IN-06, IN-07
- Findings in scope: 8
- Fixed: 8, each in its own atomic commit with a regression test
- Skipped: 0
- Deferred (out of scope by instruction): IN-02, IN-03, IN-04, IN-05, IN-08, IN-09, IN-10

| ID | Status | Commit | Regression test |
| --- | --- | --- | --- |
| WR-01 | fixed | cd1151b | `server/logger.test.ts` (6 new tests) |
| WR-02 | fixed: requires human verification | f465262 | `server/requestLimits.test.ts` (8 new tests, real listener) |
| WR-03 | fixed | a7d3a6e | `server/requestLimits.test.ts` clamp assertions |
| WR-04 | fixed | 1dfbba1 | `e2e/failure.spec.ts` (verified to fail when the gate is broken) |
| WR-05 | fixed | 7072c35 | `server/adminAuth.test.ts`, `server/publishers.test.ts` |
| IN-01 | fixed | 95855a4 | `server/mcpServer.test.ts` (4 new tests) |
| IN-06 | fixed | 658371f | `e2e/harness.spec.ts` (new) |
| IN-07 | fixed | c01b666 | Manual check: `--list` creates no dir; stale-dir sweep checked (see below) |

## Fixed Issues

### WR-01: Redaction misses capitalized `Authorization`, snake_case OAuth fields, depth ≥3 and `err.cause`

**Files modified:** `server/logger.ts`, `server/logger.test.ts`
**Commit:** cd1151b
**Applied fix:** Added an exported, non-mutating `scrubSecrets()` that walks the log object recursively and censors credential keys case-insensitively (`authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `password`, `api[-_]key`, `x-api-key`, `x-goog-api-key`, `xi-api-key`, `token`, `access/refresh/id/bearer/session/upload` + `[-_]token`, `[client_]secret`, `private[-_]key`). It is wired in as `formatters.log`, so every line is covered at any depth. `Error` values, including `err` and nested causes, are first serialized with `errWithCause` and then scrubbed. The `err` serializer passes already-scrubbed objects through, which keeps `type` intact, and scrubs real Errors from child bindings. Cycles become `[Circular]`, depth is capped at 10 (`[Truncated]`), and Buffers, Dates and other `toJSON` values pass through untouched. The existing fast-redact paths stay as a second layer, and they keep `value` redaction limited to depth 0–1. This is one walk over small log objects, so the cost is negligible.
**Test:** New tests cover capitalized header names (`Authorization`, `Cookie`, `Set-Cookie`, `X-Goog-Api-Key`, `XI-API-KEY`), snake_case `access_token`/`refresh_token`/`client_secret`/`api_key`/`id_token` (`client_id` survives), keys at depth 3 or more including inside arrays, `err.config.headers.authorization` with `err.cause.headers.Authorization` (with checks that `err.type`, `message`, `stack` and `cause.message` survive), an Error passed as the first argument and in child bindings, and `scrubSecrets` cycle handling without mutating its input.

### WR-02: `classifyBodyLimit` case/trailing-slash mismatch; upload handler can hang

**Files modified:** `server/requestLimits.ts`, `server/mediaUpload.ts`, `server/requestLimits.test.ts`
**Commit:** f465262
**Applied fix:** Added `normalizeRoutePath()`, which lowercases the path and strips trailing slashes, matching Express 4's default case-insensitive, non-strict routing. `classifyBodyLimit` now classifies the normalized path. As a result, `/API/AUTH/LOGIN` gets the 16 KB limit and the `/api/media/upload/` and `/API/MEDIA/UPLOAD` variants skip JSON parsing. `handleMediaUpload` now refuses a body that was already consumed (`req.readableEnded` or body-parser's `_body` flag). It returns a JSON 400 with a correlationId before it creates the temp dir, and the check runs again inside the stream promise. No request can now wait forever on an `end` event that already fired.
**Test:** Unit cases for the normalized classifier. Real-listener tests check that `/API/AUTH/LOGIN`, `/api/auth/login/` and `/Api/Auth/Login/` return JSON 413 "16 KB". They also check that a JSON-typed POST to `/api/media/upload/`, `/API/MEDIA/UPLOAD` and `/Api/Media/Upload/` answers promptly (15 s abort) with a JSON error and correlationId and leaves no `.upload-*` dir. A route that runs `express.json()` before `handleMediaUpload` must return JSON 400 "already read" quickly, with no temp dir. With the source reverted, the new tests failed: the classifier, `/API/AUTH/LOGIN`, `/Api/Auth/Login/` and the upload-hang test timed out.
**Note:** This changes routing classification logic, so please confirm the normalization matches your intent. One known superset: `//` trailing slashes are stripped, although Express would 404 them. The stricter limit is the safe side.

### WR-03: `STUDIO_MEDIA_JSON_LIMIT_MB` ceiling exceeds V8's max string length

**Files modified:** `server/requestLimits.ts`, `server/requestLimits.test.ts`, `.env.example`, `APPLICATION_ARCHITECTURE.md`
**Commit:** a7d3a6e
**Applied fix:** Added `MEDIA_JSON_LIMIT_MAX_MB = 256` as the clamp ceiling, with a comment explaining why. `.env.example` now states `1-256`, says higher values are clamped and points to `/api/media/upload` for large files. The limits table in `APPLICATION_ARCHITECTURE.md` now reads `(1–256; higher values clamp to 256 …)`.
**Test:** `resolveRequestLimits` clamps 5000, 1024 and 257 to 256, and keeps 256 and 255 unchanged.

### WR-04: The YouTube-unlisted failure test cannot detect a regression

**Files modified:** `e2e/failure.spec.ts`
**Commit:** 1dfbba1
**Applied fix:** The test now mocks a passing `MasterRenderResult` with `page.route('**/api/media/render-headless')`. The duration is picked from the requested format, so there is no FFmpeg cost, and the YouTube unlisted check becomes the only publication blocker. The test then asserts both directions. Unchecked: the checkbox is unchecked, Proceed is disabled, the "YouTube Unlisted Copyright Pre-Check" list item is present, and it is the only blocker. Checked: the item is gone, Proceed is enabled and the blocked panel is gone. Unchecking again blocks again. Afterwards the mocked master is cleared by toggling the emblem checkbox twice, which by design clears `masterRender`, so `visual.spec.ts` still sees the same workspace as before. A comment documents that tests in this file share workspace state. No other assertions were changed.
**Verified it can fail (breaks applied locally, observed, reverted, never committed):**
1. Making `canRecordPublication` ignore `qa-yt-unlisted` fails the test at `await expect(proceed).toBeDisabled()` ("unexpected value enabled").
2. Making the checkbox `onChange` stop persisting (always `false`) fails it at `checkbox.check()` ("Clicking the checkbox did not change its state").

### WR-05: 500 paths return a correlation ID but never log the error

**Files modified:** `server/logger.ts`, `server/adminAuth.ts`, `server/publishers/index.ts`, `server/adminAuth.test.ts`, `server/publishers.test.ts`
**Commit:** 7072c35
**Applied fix:** Added `logSwallowedError(err, msg, fields)` to the logger seam. It logs at `error` level with `correlationId: getCorrelationId()`, and WR-01 scrubs the `err`. It is called from `settingsAction`, which now also guards `headersSent`, from both admin connectivity routes (the single-service route adds `{ service }`), and from publish-all's generic branch (`{ platformId }`), but only when the rejection has no safe `statusCode`/`message`. User-facing messages are unchanged. Only identifiers are added as fields; bodies and credential values are never logged.
**Test:** `adminAuth.test.ts` sets a malformed `STUDIO_SETTINGS_KEY`, signs in and PUTs `/api/admin/keys/gemini` through a real listener. It expects a 500 whose `correlationId` matches exactly one error line with `msg: 'admin settings action failed'` and the `STUDIO_SETTINGS_KEY` cause. It also asserts that neither the submitted key value nor the session cookie appears in any log line. `publishers.test.ts` sends a malformed upload-init response (no `headers`), which produces a raw TypeError. It asserts the outcome is "Could not publish to youtube." with the CID, that exactly one `publish failed` error line has that CID, `platformId: youtube` and `err.type: TypeError`, and that no OAuth secret, refresh token or access token was logged. Both tests failed with the source reverted.

### IN-01: MCP stdio reports every failure as -32700 and `null` leaks a raw TypeError

**Files modified:** `server/mcpServer.ts`, `mcp-stdio.ts`, `server/mcpServer.test.ts`
**Commit:** 95855a4
**Applied fix:** `handleMcpJsonRpc` now accepts `unknown` and checks that the input is a non-array object before reading anything. Otherwise it returns -32600 `Invalid JSON-RPC 2.0 request.` with `data.correlationId`. Ids are echoed only when they are a string or number. The new `handleMcpStdioLine(line)` runs each line in its own `mcp-stdio` correlation context. If `JSON.parse` fails, it returns -32700 `Parse error: the message is not valid JSON.` with a correlationId and a warn log, and no raw parser text. Anything thrown later goes through `formatApiError` and becomes -32603, with the full error logged. `mcp-stdio.ts` now only writes the result. HTTP MCP behaviour is unchanged apart from the extra `data.correlationId` on -32600.
**Test:** `null`, `42`, a string, `[]`, `true` and objects with a missing or wrong `jsonrpc` all return -32600 with a UUID correlationId, and the text contains neither "TypeError" nor "Cannot read". A non-scalar id returns `id: null`. Malformed JSON returns -32700 with the fixed message and no "Unexpected". Blank lines return null and a valid ping echoes its id. `handleMcpJsonRpc(null)` does not throw. Smoke test of the real binary: `printf 'null\n{bad\n{"jsonrpc":"2.0","id":1,"method":"ping"}\n' | npx tsx mcp-stdio.ts` printed -32600, -32700 and `{"result":{}}`.

### IN-06: The e2e server does not blank publishing credentials

**Files modified:** `playwright.config.ts`, `e2e/harness.spec.ts` (new)
**Commit:** 658371f
**Applied fix:** The webServer `env` now spreads `credentialFreeEnv()`, which blanks every `CREDENTIALS[*].env` from `src/types/admin.ts`. That covers GEMINI/OPENAI/ELEVENLABS/DEEPGRAM/RUNWAYML, `YOUTUBE_CLIENT_ID`/`_CLIENT_SECRET`/`_REFRESH_TOKEN`, `TIKTOK_CLIENT_KEY`/`_CLIENT_SECRET`/`_ACCESS_TOKEN`/`_REFRESH_TOKEN`, `IG_ACCESS_TOKEN`, `FB_PAGE_ACCESS_TOKEN` and `MCP_API_TOKEN`. It also blanks `EXTRA_PROVIDER_ENV`: `META_PAGE_ACCESS_TOKEN`, `IG_BUSINESS_ACCOUNT_ID`, `FB_PAGE_ID`, `GEMINI_TEXT_MODEL` and `GEMINI_TTS_MODEL`. These names came from grepping the server code for every `process.env` read and credential env name. Because the list is derived, a credential added later is blanked automatically.
**Test:** The new `e2e/harness.spec.ts` signs in, reads `/api/admin/settings`, and asserts that every credential is `missing` and that no platform is publish-ready. With `YOUTUBE_CLIENT_SECRET` and `TIKTOK_ACCESS_TOKEN` exported in the shell, it passes with the fix and fails on the old config, listing `youtubeClientSecret` and `tiktokAccessToken`.

### IN-07: The temp `DATA_DIR` is created on config load and can leak

**Files modified:** `playwright.config.ts`
**Commit:** c01b666
**Applied fix:** The config no longer calls `mkdtempSync`. It only computes a random path, `tmpdir()/mustangmation-e2e-<12 hex>`, and the studio creates `DATA_DIR` on first write. Loading the config (`--list`, or a webServer that fails to start) leaves nothing behind. When the runner process first sets `E2E_DATA_DIR`, it also sweeps `mustangmation-e2e-*` dirs in tmpdir whose mtime is older than 6 h. That cleans up after SIGKILL'd or cancelled runs without touching a concurrent run's directory, since CI caps a run at 20 min. `globalTeardown` is unchanged, and its prefix guard still applies.
**Test:** There is no automated test, because the config's module-load side effects are not reachable from the `npm test` glob. Manual checks: `npx playwright test --list` created no new dir. A dir aged 7 h, `mustangmation-e2e-zzstaletest`, was removed, and a 60 s-old dir, `mustangmation-e2e-zzfreshtest`, was kept (then removed by hand). After the full e2e run, which renders a master and so creates the dir lazily, teardown removed it. A pre-existing, 30-min-old `/tmp/mustangmation-e2e-vmebDl` from an earlier session was correctly left alone.

## Deferred Issues (out of scope by instruction; untouched)

| ID | Title | Reason |
| --- | --- | --- |
| IN-02 | Upload overflow leaves the connection held open | Deferred: scope limited to WR-01..05, IN-01, IN-06, IN-07 |
| IN-03 | Generic 500s show the reference twice | Deferred (same) |
| IN-04 | Aborted requests produce no completion log line | Deferred (same) |
| IN-05 | `rebindRequestContext` rationale comment is inaccurate | Deferred (same) |
| IN-08 | Circular imports between logger modules | Deferred (same). WR-05 added one more `logger` import into `adminAuth.ts` and `publishers/index.ts`, but neither creates a new cycle. |
| IN-09 | MCP 413/400 body-parser errors are not JSON-RPC envelopes | Deferred (same) |
| IN-10 | Provider-log `attempt` field is always 1 | Deferred (same) |

## Gate Results (HEAD c01b666)

| Gate | Result |
| --- | --- |
| `npm run lint` | exit 0, `tsc --noEmit` reported 0 errors |
| `npx vite build` | exit 0, `✓ built in 292ms` (only the existing >500 kB chunk-size warning) |
| `npm test` | exit 0, `# tests 134 / # pass 134 / # fail 0` (114 before these fixes) |
| `LOG_LEVEL=warn npm run test:e2e` (full suite) | exit 0, `12 passed (22.7s)`: acceptance, 3 failure, harness, 7 visual |
| `npx playwright test e2e/failure.spec.ts` (isolated) | exit 0, `3 passed (5.9s)` |
| `npx playwright test e2e/failure.spec.ts -g unlisted` (single test) | `1 passed (2.9s)` |

```
# npm test (tail)
1..134
# tests 134
# pass 134
# fail 0

# LOG_LEVEL=warn npm run test:e2e (tail)
  ✓   1 acceptance: render Topic 013 master, six passing file checks, survives reload (11.7s)
  ✓   2 failure paths › an unapproved storyboard cannot be rendered and the UI says why (1.0s)
  ✓   3 failure paths › an unset YouTube unlisted check blocks publishing with an explanation (1.1s)
  ✓   4 failure paths › a server error shows a copyable reference (864ms)
  ✓   5 the e2e studio runs credential-free (363ms)
  ✓ 6-12 visual and accessibility regression (7 tests)
  12 passed (22.7s)

# npx playwright test e2e/failure.spec.ts (tail)
  3 passed (5.9s)
```

---

_Fixed: 2026-12-17T01:45:00Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
