# Phase 1: Observability, Acceptance Harness & Housekeeping - Context

**Gathered:** 2026-12-16
**Status:** Ready for planning
**Mode:** `--auto`. The recommended option was chosen for every gray area; see 01-DISCUSSION-LOG.md.

<domain>
## Phase Boundary

This phase delivers:
- Traceable failures: correlation IDs on every error response and structured JSON logs with redaction, plus provider-call logging (OBS-01..04).
- An automated Playwright acceptance run gating every PR in CI, covering a success path and a failure path (TEST-01..03).
- Documented, enforced request and upload limits (OPS-02), a single npm lockfile (OPS-03), and docs corrected for commit 29c2bb0 (OPS-05).

Out of this phase: durable log storage and retention (operator visibility, later), named accounts (Phase 3; the "user" in logs is today's single session user), job IDs (Phase 4), and the compiled runtime image (Phase 8).

</domain>

<decisions>
## Implementation Decisions

### Correlation ID contract (OBS-01, OBS-03)
- **D-01:** The server always generates the correlation ID per request (`crypto.randomUUID()`). Inbound `X-Request-Id` / `X-Correlation-Id` headers are ignored, so clients cannot inject log content or collide IDs.
- **D-02:** The ID is propagated with `AsyncLocalStorage`, so any code path (formatApiError, provider clients, publishers, renderer) can read it without threading parameters.
- **D-03:** The ID is returned on **every** response as the `X-Correlation-Id` header. Non-2xx JSON bodies also carry `correlationId`. `ApiErrorBody` gains `correlationId: string`, and `formatApiError()` sets it. 4xx responses get one too.
- **D-04:** MCP: HTTP MCP responses get the header. MCP tool-error results (`textResult(body, true)` in `server/mcpServer.ts`) include `correlationId` in the body. Stdio MCP gets an ID per JSON-RPC request through the same AsyncLocalStorage context.
- **D-05:** UI: every error notice and toast that shows a server error shows "Reference: <first 8 chars>" with a copy-full-ID action. `apiClient.ts` error parsing preserves `correlationId` on the thrown `Error` (a typed `StudioApiError` class with `status`, `category`, `retryable`, `correlationId`).
- **D-06:** The fixed 500 message stays generic, but now reads "…Reference <id>." The full error (stack, cause, FFmpeg stderr) is logged at `error` level with the same ID, so `grep <id>` on the logs finds it (OBS-03).

### Log pipeline & redaction (OBS-02, OBS-04)
- **D-07:** Use **pino** (single new runtime dependency) writing JSON lines to stdout. No file transport. Docker/systemd collects stdout. Use `pino-pretty` only as an optional dev pipe and do not add it as a dependency.
- **D-08:** `LOG_LEVEL` env var, default `info` (`debug` in dev). Add it to `.env.example`.
- **D-09:** Required fields on request completion lines: `time`, `level`, `correlationId`, `route` (method + matched route pattern, not the raw URL with IDs), `status`, `durationMs`, `user` (session username, or `null` / `"mcp-bearer"` / `"mcp-stdio"`). MCP tool calls log `tool` in place of `route`.
- **D-10:** Redaction uses pino `redact` paths for `authorization`, `cookie`, `set-cookie`, `*.password`, `*.apiKey`, `*.token`, `*.accessToken`, `*.refreshToken`, `*.secret`, `*.clientSecret`, plus Admin credential value fields. A unit test asserts that a log line built from a request containing each of these keys contains none of the secret values (OBS-02 "no credentials").
- **D-11:** Request and response bodies are never logged, because workspace bodies contain editorial content and are large.
- **D-12:** Provider calls (Gemini, OpenAI, ElevenLabs, Deepgram, Runway, and the publishing platforms) log one line per call: `provider`, `model` (when applicable), `operation`, `taskId` (Runway / platform IDs when returned), `category` (from the existing failure categorization, `ok` on success), `latencyMs`, `attempt`. Instrument at the client seam (`server/providerClient.ts`, `server/geminiPolicy.ts`, `server/sceneClips.ts`, `server/publishers/*`), not at each caller.
- **D-13:** Replace the existing `console.error` / `console.log` server calls (pipelineService.formatApiError, headlessRenderer FFmpeg failure, the server.ts startup lines) with the logger. Startup logs one `info` line with port and bind host.

### Playwright harness & CI (TEST-01, TEST-02)
- **D-14:** Adopt `@playwright/test` (devDependency) with `playwright.config.ts` and specs under `e2e/`. Migrate `scripts/e2e-visual-check.mjs` checks (no horizontal overflow, at most one primary button, light and dark) into `e2e/visual.spec.ts`. `npm run test:e2e` runs `playwright test`.
- **D-15:** The harness starts the server itself (Playwright `webServer`) against a **production build** (`npm run build` then `NODE_ENV=production`) with a fresh temp `DATA_DIR`, a random port and a test-only admin username/password set through env. No provider keys: the run is credential-free and uses flite narration.
- **D-16:** `e2e/acceptance.spec.ts` (TEST-01) signs in → opens Topic 013 → Video Producer → Master MP4 (FFmpeg) → waits for completion (generous timeout, ~120 s) → asserts the six file checks are shown and passing → reloads → asserts the master and six passing checks are still shown.
- **D-17:** New CI job `e2e` ("E2E acceptance (Playwright)") in `.github/workflows/ci.yml` on `ubuntu-24.04`. Install FFmpeg + `fonts-dejavu-core` (same as the `render` job, including the flite/libx264 capability check), then `npx playwright install --with-deps chromium`, build, and test. Upload `playwright-report/` and traces as an artifact on failure only. Timeout 20 min. It runs on PRs and pushes to main like the other jobs.
- **D-18:** Use stable selectors: add `data-testid` attributes where role/label queries are ambiguous (render button, file-check list items, error notice). Prefer accessible-role queries first.

### Failure-path test (TEST-03)
- **D-19:** The deterministic, free failing input is a **render attempt on a topic whose storyboard is not approved**. Expected: the render is refused and the UI shows a clear explanation telling the editor what to do. If unapproved storyboards cannot reach the render action in the current UI, use the second option, **unsetting the manual YouTube unlisted-check approval**, and assert that the publish action is disabled with an explanation. Both paths are in scope to test. The planner verifies which one is reachable and covers at least one.
- **D-20:** A second failure assertion uses a server-side 500 (a test-only route or fault toggle is **not** allowed in production builds; prefer mocking the network in Playwright with `page.route` to return a 500 body with `correlationId`). It asserts the UI shows "Reference" with the ID (ties TEST-03 to OBS-01).

### Request & upload limits (OPS-02)
- **D-21:** Keep the current effective limits as defaults and make them env-configurable: standard JSON `10mb` (`STUDIO_JSON_LIMIT_MB`), transcode JSON `50mb` (`STUDIO_MEDIA_JSON_LIMIT_MB`), auth/admin JSON `16kb` (fixed, not configurable), video upload `MAX_VIDEO_UPLOAD_MB` (existing, 10–1024, default 250). Also confirm and document the `/api/mcp` limit (it uses standard JSON unless the code shows otherwise).
- **D-22:** Oversized bodies return **JSON 413** `{error, correlationId}` with an editor-readable message naming the limit, not Express's default HTML. Upload overflow returns the same shape. Integration tests through a real listener cover the standard JSON, admin and upload limits.
- **D-23:** Document all limits in one table in `APPLICATION_ARCHITECTURE.md` and the variables in `.env.example`.

### Lockfile & doc drift (OPS-03, OPS-05)
- **D-24:** Delete `bun.lock`. npm (`package-lock.json`) is the only package manager. Add a CI guard step that fails if `bun.lock`, `yarn.lock` or `pnpm-lock.yaml` exists.
- **D-25:** Doc fixes are targeted edits, not rewrites:
  - In `HANDOFF.md`, mark P2.1 shipped, describe P2.2 as built and not live-verified, fix the Compose mount description (`studio-data` named volume) and point the verification command list at `npm test` / `npm run test:render` / `npm run test:e2e`.
  - In `DEVELOPMENT_CHECKLIST.md`, update the items made true or partly true by 29c2bb0 (publishing adapters, external upload, Video Catalogue, categorized connectivity probes) and add a pointer to `.planning/ROADMAP.md`.
  - In `APPLICATION_ARCHITECTURE.md`, add the limits table and the logging/correlation-ID behaviour.
  - Add the logging and correlation-ID notes to `README.md` Checks if `test:e2e` changes.

### Claude's Discretion
- The exact pino configuration shape and module layout (for example `server/logger.ts` + `server/requestContext.ts`).
- How the existing toast/notice components render the reference chip (follow DESIGN.md / Emberline tokens).
- Whether Playwright browsers are cached in CI.
- Test-only admin credentials are generated per run rather than fixed.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project scope & requirements
- `.planning/ROADMAP.md` (Phase 1 section): goal and the five success criteria
- `.planning/REQUIREMENTS.md`: OBS-01..04, TEST-01..03, OPS-02, OPS-03, OPS-05
- `.planning/PROJECT.md`: constraints, security invariants and Validated list (what not to regress)

### Source checklist & readiness
- `DEVELOPMENT_CHECKLIST.md` §"Readiness review" R4, R7, R8, R12 and §"Prototype acceptance run": defines the acceptance steps Playwright automates
- `BETA_READINESS.md` §"Shared beta gates" P1 "Operator visibility": what logs must enable

### Architecture & invariants
- `HANDOFF.md` §5 (domain rules), §6 (security invariants: secrets never exposed, no shell interpolation), §7 (verification commands, to be updated)
- `APPLICATION_ARCHITECTURE.md`: request flow, sessions, rate limiting, `STUDIO_TRUST_PROXY`; add the limits and logging notes here
- `DESIGN.md`: Emberline tokens for the error-reference chip

### Code touchpoints
- `server/pipelineService.ts` `formatApiError()` / `ApiErrorBody` (≈ lines 44–74): the single error-shaping seam
- `server.ts` (≈ lines 95–120): body-parser limits and middleware order; every route catch block uses `formatApiError`
- `server/mcpServer.ts` (≈ line 336): MCP tool-error result path
- `server/adminAuth.ts` `requireSession`: source of the session user for log lines
- `server/geminiPolicy.ts`, `server/providerClient.ts`, `server/sceneClips.ts`, `server/publishers/*`: provider-call seams for OBS-04
- `src/utils/apiClient.ts`: client error parsing (3+ duplicated `error` extraction blocks, to consolidate into `StudioApiError`)
- `src/utils/toast.ts`, `src/components/ToastRegion.tsx`: toast surface for the reference chip
- `scripts/e2e-visual-check.mjs`: existing Playwright visual checks to migrate
- `.github/workflows/ci.yml`: existing `verify` / `render` / `docker` jobs; add `e2e`

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `formatApiError()`: every REST route and MCP tool already funnels errors through it, so adding `correlationId` here covers OBS-01 almost everywhere at once.
- Provider failure categorization (`overloaded`, `no_quota`, `rate_limited`, `model_unavailable`, `rejected`, `timed_out`, `failed`) is already computed and maps directly onto the OBS-04 `category` field.
- `scripts/e2e-visual-check.mjs` already has server-spawn and health-wait logic and temp `DATA_DIR` handling to borrow for the Playwright `webServer` config.
- The CI `render` job already installs FFmpeg with flite and checks capabilities; copy those steps.

### Established Patterns
- Server: Express 4 + `tsx`, `node:test` unit tests run via `npm test` (glob `src/utils/*.test.ts server/*.test.ts`). New server tests must match that glob or the script must be updated.
- HTTP tests run through a real Express listener (see `server/adminAuth.test.ts`), the pattern to use for the 413 and correlation-ID tests.
- Errors carry `statusCode` and editor-written messages, and unclassified errors become a fixed 500. Preserve this. Raw provider text never reaches clients.
- Client: no TanStack Query in this repo. `apiClient.ts` uses fetch/XHR helpers (`studioRequest`), so extend that rather than introducing a new data layer.
- TypeScript strict mode, so `npm run lint` must stay at 0 errors and `npx vite build` must pass.

### Integration Points
- The AsyncLocalStorage context middleware must be the first `app.use` (before session and body parsers) so 413s and auth failures also get IDs.
- The body-parser error handler, an Express error middleware with `err.type === 'entity.too.large'`, converts to JSON 413.
- The MCP stdio entry `mcp-stdio.ts` wraps each request in a context.

</code_context>

<specifics>
## Specific Ideas

- The editor-facing reference should be short (first 8 characters), and the full UUID is copyable. Operators grep the full ID.
- The acceptance spec mirrors DEVELOPMENT_CHECKLIST "Prototype acceptance run" steps 1–2 and 5, so the manual runbook and CI test describe the same flow.

</specifics>

<deferred>
## Deferred Ideas

- Durable log storage, retention and a log viewer in Admin belong to the operator-visibility work (not mapped in v1; candidate for the Phase 4/8 follow-up).
- Distributed tracing (OpenTelemetry) is unnecessary for a single-process studio. Revisit when workers split out in Phase 4.
- Playwright coverage beyond the acceptance and failure paths (per-stage regression suite) can grow incrementally in later phases.

</deferred>

---

*Phase: 01-observability-acceptance-harness-housekeeping*
*Context gathered: 2026-12-16 (auto mode)*
