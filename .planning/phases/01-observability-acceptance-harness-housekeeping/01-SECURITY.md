---
phase: 01-observability-acceptance-harness-housekeeping
audited_at: 2026-12-16
head: 8911baa
asvs_level: 1
threats_total: 34
threats_closed: 34
threats_open: 0
unregistered_flags: 0
---

# Phase 01 Security Verification

Mitigations were verified against code at HEAD 8911baa, not against SUMMARYs. Line numbers refer to that commit.

## Threat Register

| ID | Category | Disposition | Status | Evidence |
|----|----------|-------------|--------|----------|
| T-01-01 | Spoofing | mitigate | CLOSED | `server/requestContext.ts:15-17,48` ID comes only from `randomUUID()`; inbound `X-Correlation-Id` and `X-Request-Id` are never read. Test `server/correlation.test.ts:58-60` sends an attacker header and asserts it is not echoed. |
| T-01-02 | Tampering (log injection) | mitigate | CLOSED | `server/logger.ts:76-93` uses pino, which JSON-encodes strings. `requestContext.ts:41-45` logs the matched route pattern or `normalizePathForLog` (`logger.ts:115-121`, query stripped, ID-like segments become `:id`). `user` comes from `sessionUser()` (`adminAuth.ts:60-62`), the configured username, never request input. |
| T-01-03 | Information disclosure | mitigate | CLOSED | `logger.ts:16-22,85` fast-redact paths. Review fix WR-01 added the recursive case-insensitive `scrubSecrets` as `formatters.log` (`logger.ts:27-53,83`), covering depth over 2, capitalised headers, snake_case OAuth fields and `err.cause`. Request bodies and headers are never passed to the logger (`requestContext.ts:75-85`, `requestLimits.ts:94`). `pipelineService.ts:70` logs only a 2,000-character message slice. Orchestrator live check: sentinel secret absent from logs. |
| T-01-04 | Information disclosure | mitigate | CLOSED | `server/pipelineService.ts:86-92` returns a fixed message plus the correlationId. The `err` goes to the log only. `server/errorHandler.ts:10-11` routes through `formatApiError`. |
| T-01-05 | Repudiation | mitigate | CLOSED | `requestContext.ts:69-85` emits one `request completed` line per request with correlationId, user, status and duration. User is set at `server.ts:86-89`, and `server.ts:533` sets `mcp-bearer`. WR-05 (`logger.ts:111-113`, called at `adminAuth.ts:128,200,215` and `publishers/index.ts:70`) closes the gap where swallowed 500s returned an ID with no matching log line. |
| T-01-06 | Denial of service (log volume) | accept | CLOSED | Rationale: non-`/api/` paths and `GET /api/health` log at debug (`requestContext.ts:72-74`). Stdout is collected by Docker or systemd. Durable retention is deferred in 01-CONTEXT. |
| T-01-07 | Information disclosure | mitigate | CLOSED | `server/providerLog.ts:206-221` logs only method, hostname and `normalizePathForLog(pathname)`. Query string and headers are never logged. `providerLog.test.ts:63-73` asserts `uploadType` and the token are absent. |
| T-01-08 | Information disclosure | mitigate | CLOSED | `mcpServer.ts:~386-392` and `server.ts:~521-527` return `formatApiError`'s safe message and `data.correlationId`, not the raw `err.message`. |
| T-01-09 | Information disclosure | mitigate | CLOSED | `mcpServer.ts:~362-376` logs only tool, status, duration and user. The comment states arguments are never logged. |
| T-01-10 | Tampering (stdio transport) | mitigate | CLOSED | `mcp-stdio.ts:7` calls `setLogDestination('stderr')`, so stdout stays JSON-RPC only. IN-01 (`mcpServer.ts` `handleMcpStdioLine`) gives parse errors a fixed -32700 message and sends other failures through `formatApiError`. |
| T-01-11 | Spoofing (MCP IDs) | mitigate | CLOSED | `mcpServer.ts` `handleMcpStdioLine` creates the ID with `newCorrelationId()` per line (`runWithContext`). HTTP IDs come from `correlationMiddleware`. No client-supplied ID path exists. |
| T-01-12 | Repudiation (provider spend) | mitigate | CLOSED | `providerLog.ts:180-203` logs provider, model, operation, taskId, category and latency. The line is emitted inside the request's ALS context, so the mixin attaches the correlationId (`logger.ts:87-90`). |
| T-01-13 | Denial of service | mitigate | CLOSED | `requestLimits.ts:99-120` applies per-class limits before handlers. `resolveRequestLimits` (`:56-63`) clamps env values. The media ceiling is 256 MB (WR-03), tighter than the planned 1024. |
| T-01-14 | Denial of service (upload) | mitigate | CLOSED | `mediaUpload.ts:41-46` rejects early on Content-Length. `:79-89` counts bytes while streaming and calls `req.pause()`. `:125-129` removes the temp dir in `finally`. `:49-52` refuses an already-consumed body. WR-02 normalisation (`requestLimits.ts:33-43`) makes path variants skip parsing. Orchestrator live check: no temp-dir leak. |
| T-01-15 | Tampering (upload paths) | mitigate | CLOSED | `mediaUpload.ts:32` `assertSafeTopicCode`; `:~39` `assertAllowedUploadExtension`; `:55-56` `resolveConfinedPath` for both the mkdtemp base and the temp file. |
| T-01-16 | Information disclosure (413/400) | mitigate | CLOSED | `requestLimits.ts:76-95` uses fixed messages and never forwards parser error text. |
| T-01-17 | Elevation of privilege (auth/admin size) | mitigate | CLOSED | `requestLimits.ts:19,60` fix the limit at 16 KB, not env-configurable. `:40` and `:33-35` match auth and admin case-insensitively with trailing slashes stripped (WR-02). Orchestrator live check: 413 on `/API/AUTH/LOGIN` and `/api/auth/login/`. |
| T-01-18 | Tampering (UI injection) | mitigate | CLOSED | `src/utils/apiError.ts:48-53,69-73` accept an ID only if it matches the UUID regex. `ErrorReference.tsx:107` returns null otherwise. `grep dangerouslySetInnerHTML\|innerHTML src` returns no matches. |
| T-01-19 | Information disclosure | accept | CLOSED | Rationale: client messages are the server's editor-safe `formatApiError` output (`apiError.ts:63`). The client adds only the validated ID. |
| T-01-20 | Spoofing (clipboard) | accept | CLOSED | Rationale: `ErrorReference.tsx:115-121` copies only the validated UUID, from a click handler (user gesture). |
| T-01-21 | Tampering (XSS) | mitigate | CLOSED | Stage notices render through `ErrorReference` and React text (`ErrorReference.tsx:128`). There is no raw-HTML sink anywhere in `src`. |
| T-01-22 | Elevation of privilege | mitigate | CLOSED | The phase added display-only explanations. The server-side gate is untouched, and the phase added no route that bypasses `validateStoryboard`. `e2e/failure.spec.ts` (WR-04) asserts the unchecked YouTube-unlisted gate keeps Proceed disabled. |
| T-01-23 | Information disclosure (publish partial failure) | accept | CLOSED | Rationale: per-platform error strings are existing editor-safe publisher messages. The phase adds only the correlationId. `publishers/index.ts:70` logs unsafe rejections server-side and returns a generic message. |
| T-01-24 | Information disclosure (AdminCredentialRow reveal) | mitigate | CLOSED | `AdminPanel.tsx:291` reveal success path is unchanged. Error paths use `toErrorNotice`, which carries only message and ID (`apiError.ts:86-90`). `value` is redacted at `logger.ts:18`, and the WR-05 test asserts the submitted key value never appears in logs. |
| T-01-25 | Tampering (XSS) | mitigate | CLOSED | Same as T-01-18 and T-01-21: UUID-validated IDs, React text only. |
| T-01-26 | Spoofing (StudioLogin) | accept | CLOSED | Rationale: sign-in error texts are unchanged, so there is no username-enumeration change. The reference adds no account information. |
| T-01-27 | Information disclosure (e2e env) | mitigate | CLOSED | `playwright.config.ts:46-51,104` blanks every `CREDENTIALS` env var plus `EXTRA_PROVIDER_ENV` (IN-06). `:41-42` generates admin credentials per run with `randomBytes`. `:97-101` blanks `STUDIO_ORIGIN`, `STUDIO_SETTINGS_KEY` and the proxy settings. |
| T-01-28 | Tampering (teardown) | mitigate | CLOSED | `e2e/global-teardown.ts:116-123` deletes only a path inside `tmpdir()` whose basename starts with `mustangmation-e2e-`. The stale-dir sweep (`playwright.config.ts:13-31`, IN-07) uses the same prefix and root. |
| T-01-29 | Elevation of privilege (fault injection) | mitigate | CLOSED | `e2e/failure.spec.ts:49,126` uses `page.route` network mocks. `grep` of `server.ts` and `server/*.ts` finds no fault toggle or test-only route. |
| T-01-30 | Denial of service (server binding) | mitigate | CLOSED | `playwright.config.ts:34,54,91-97` set a random port in 4100-4899, `STUDIO_BIND_HOST=127.0.0.1` and a blank `STUDIO_ORIGIN`. |
| T-01-31 | Information disclosure (CI e2e job) | mitigate | CLOSED | `.github/workflows/ci.yml:8-9` has `permissions: contents: read`. The e2e job (`:59-93`) references no `secrets.*`. |
| T-01-32 | Information disclosure (traces) | mitigate | CLOSED | `ci.yml:85-93` uploads only `if: failure()` with `retention-days: 7`. `playwright.config.ts:71` has `trace: 'retain-on-failure'`. Content is limited to per-run generated credentials and seed data. |
| T-01-33 | Tampering (dependency resolution) | mitigate | CLOSED | `ci.yml:22-27` fails on a missing `package-lock.json` or on bun, yarn or pnpm lockfiles. All jobs use `npm ci`. |
| T-01-34 | Repudiation (docs accuracy) | accept | CLOSED | Rationale: docs describe behaviour covered by the phase's tests. 01-VERIFICATION checks the strings. |

## Review Findings (relevant to security)

WR-01 (redaction gaps), WR-02 (case and trailing-slash limit bypass, upload hang), WR-03 (media limit above V8's string cap), WR-05 (500 without a log line) and IN-06 (e2e credential leakage) were fixed in 01-REVIEW-FIX and re-verified in code above. IN-02 to IN-05 and IN-08 to IN-10 were deferred as out of scope by the orchestrator. None is a registered threat, and the review classes them as informational.

## Invariants Check (CLAUDE.md / HANDOFF section 6)

| Invariant | Result | Evidence |
|-----------|--------|----------|
| No shell interpolation | PASS | Phase 1 diff adds no `spawn`, `exec` or `child_process` use. Existing FFmpeg callers (`mediaEngine.ts`, `headlessRenderer.ts`, `headlessAudio.ts`) were not modified in the security-relevant sense. |
| File I/O confined | PASS | The only new filesystem paths are in `mediaUpload.ts:32,55-56` (`assertSafeTopicCode` and `resolveConfinedPath`) and the e2e temp dir, which is guarded as in T-01-28. `storage.ts:350-357` `deleteTopicArtifacts` is confined and was not introduced by this phase. |
| Secrets server-side only, never `VITE_*` | PASS | `grep VITE_` matches only the HANDOFF and CLAUDE prose. `vite.config.ts` has no `define` and no `loadEnv` of secrets. The new env vars (`LOG_LEVEL`, `STUDIO_JSON_LIMIT_MB`, `STUDIO_MEDIA_JSON_LIMIT_MB`, `E2E_*`) are all server or test side. |
| OAuth tokens encrypted at rest | PASS | Unchanged: AES-256-GCM in `adminSettings.ts:117-139`. The phase adds only log redaction for `access_token`, `refresh_token` and `client_secret`. |
| Constant-time MCP auth | PASS | `server.ts:50-63` keeps `crypto.timingSafeEqual` after a length check, the standard pattern. The 401 and 503 branches precede `setContextUser`. |
| No credential values in logs | PASS | `logger.ts:16-53` plus the unit tests (15 secret values), WR-01 tests and WR-05 tests. Orchestrator live sentinel check agrees. |
| New env vars in `.env.example` | PASS | `.env.example` documents the limit variables (WR-03). |

## Residual Notes (no action required, none OPEN)

- `scrubSecrets` is key-name based. A secret placed under an unlisted key name would not be censored. Call sites pass only identifiers, and `value` is covered at depths 0-1.
- Playwright traces from a failed CI run contain the per-run generated test credentials. They are throwaway and the retention is 7 days.
- `sessionUser()` logs the configured username (a single account). It is not request-derived, so there is no log-injection path.

## Accepted Risks Log

| ID | Risk | Rationale |
|----|------|-----------|
| T-01-06 | Log volume | Health and static traffic at debug, with Docker or systemd collection. Retention is deferred. |
| T-01-19 | Client shows server messages | The server messages are already editor-safe. |
| T-01-20 | Clipboard copy of the ID | The value is a validated UUID and the action needs a user gesture. |
| T-01-23 | Publisher error strings in the response | The strings are editor-safe publisher messages. |
| T-01-26 | Sign-in error text unchanged | There is no new enumeration surface. |
| T-01-34 | Docs accuracy | Verified by tests and the verifier. |

## Unregistered Threat Flags

None. No SUMMARY `## Threat Flags` section raised an unmapped item.
