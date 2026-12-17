---
phase: 03-identity-secrets-access-control
plan: 19
subsystem: testing
tags: [process-tests, boot-refusals, session-restart, sec-04, canary]
requires: [03-15, 03-17]
provides: [startStudioProcess, expectRefusal, freePort, sessionRestart.test, productionBoot.test, sec04Leak.test]
key-files:
  created: [server/testSupport/studioProcess.ts, server/sessionRestart.test.ts, server/productionBoot.test.ts, server/sec04Leak.test.ts]
  modified: []
requirements: [AUTH-02, AUTH-03, AUTH-07, SEC-01, SEC-04]
completed: 2026-12-17
---
# Phase 3 Plan 19: Process-level and SEC-04 proofs Summary

Real-process tests prove session persistence across restarts, production boot refusals and CLI recovery, and a canary sweep proves a stored credential leaves only via the audited reveal.

## Tasks and commits
1. 3ae3f52 - `studioProcess.ts` (spawns `server.ts` in production mode, scratch cwd, ephemeral port, refuses non-`mustangmation_test_*`/`e2e_*` DB names), `sessionRestart.test.ts`, `productionBoot.test.ts`.
2. SEC-04 sweep commit - `sec04Leak.test.ts`: every GET in ROUTE_POLICY as admin and editor (bodies and headers), error paths, MCP initialize/tools/resources, workspace export, captured debug logs, audit_events/idempotency_keys/sessions/admin_settings/users/one_time_links, ciphertext (decrypts to the canary only with the key), backup archive (dump, data files, manifest; canary and 64-hex settings key absent), positive control via the reveal.

## Behaviours proven
- Session cookie A works after a restart; once revoked from a second session the next request is 401 `SESSION_ENDED`.
- Refusals name their fix: missing `STUDIO_SETTINGS_KEY`, key file on the data volume, `STUDIO_ADMIN_*` set, no admin (also with `STUDIO_DEV_PROXY_AUTH=true`).
- `user:create --admin` then the printed token accepted via `/api/auth/links/accept` signs in; after the admin is disabled in SQL the process refuses, and `user:reset --promote-admin` lets it start again.

## Deviations from Plan
- None in production code. In the SEC-04 test the unknown-tool probe uses a fixed tool name with the canary as an argument value instead of as the tool name: the MCP server (correctly, as caller-supplied input) echoes the requested tool name in its error and logs it in the `mcp tool call` warn line. That is the caller's own input, not a stored-credential leak, but note unsanitised tool names reach logs (minor log-hygiene observation, not changed).
- Test-only env detail: the dev-proxy case sets `STUDIO_SECURE_COOKIES`/`STUDIO_TRUST_PROXY` because a non-local origin has its own boot guards that otherwise fire first.

## Verification
- `npm run lint` clean; `npm test` 603/603 pass; `npm run build` succeeds.
- Only scratch `mustangmation_test_*` databases and temp dirs were used; no port 3100; spawned processes stopped by the helper.

## Known Stubs
None.

## Self-Check: PASSED
