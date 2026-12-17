---
phase: 03-identity-secrets-access-control
plan: 15
subsystem: auth
tags: [express, sessions, route-policy, audit, csrf, startup-guards]
requires:
  - phase: 03-identity-secrets-access-control
    provides: auth routes, sessions, route policy, audit, startup guards, settings key (03-07..03-12)
provides:
  - installApi(): the single ordered /api stack shared by server.ts and the coverage test
  - audited credential save/remove/reveal with password or Authentik step-up
  - GET /api/settings/summary for editors
  - audited workspace import/export
  - production boot refusals wired into server.ts; MCP stdio key guard
  - two-way route-policy coverage test
affects: [03-16, 03-17, 03-18]
key-files:
  created: [server/registerRoutes.ts, server/routePolicyCoverage.test.ts]
  modified: [server/adminAuth.ts, server/adminAuth.test.ts, server/db/workspaceImport.ts, server/workspaceRoutes.ts, server.ts, mcp-stdio.ts, server/correlation.test.ts, server/requestLimits.test.ts, server/serverResilience.test.ts, server/auth/routePolicy.ts]
key-decisions:
  - "/api/mcp skips the cookie CSRF guard (bearer only); every other /api mutation keeps sameOriginMutation"
  - "Auth and route policy run before body parsers so unauthenticated uploads are refused before buffering"
  - "Reveal for an SSO-only account without a password hash returns 400 with code REAUTH_REQUIRED"
duration: ~1h
completed: 2026-12-17
---

# Phase 3 Plan 15: Server wiring Summary

Named-account authentication, central route policy, audited credential and workspace operations, and production boot refusals now run in the real server process.

## Tasks and commits
1. c83b0c5 adminAuth.ts rewrite: in-memory env admin removed; credential save/remove audited in the same transaction (failed audit leaves ciphertext unchanged); reveal requires password (rate limited 8/client, 20/account) or single-use 60 s reauth, fails closed on audit failure; `/api/settings/summary`; 14 tests.
2. 0d1a2ed `registerRoutes.ts` installApi, `server.ts` rewiring (settings key guard, dev admin seed, production account guard, warnings, hourly session purge, dev-gate escape deleted), import audited inside the import transaction (failures best effort), export audited best effort, `mcp-stdio.ts` key guard.
3. 660d194 Coverage test (OIDC off and on) plus editor/admin matrix on the real stack; correlation, requestLimits and serverResilience tests moved to email login (resilience seeds an active admin and a random settings key).

## Deviations from Plan
- [Rule 1 - Bug] `server/auth/routePolicy.ts` (not in files_modified) listed `GET /api/account/preferences`, which has no route (only PUT exists). The new coverage test caught it; I removed the entry. The route-policy test still passes.
- `/api/settings/summary` now exists, resolving the 03-12 gap.
- Reveal rate-limit and wrong-password errors go through apiErrorHandler as AccountError; other failures use settingsAction.
- The old "503 when storage unavailable on credential save" test was dropped: sign-in now needs the database, so that path is covered by the audit-failure test (5xx, ciphertext unchanged, no secret in the body).
- OIDC routes are always registered (they answer 404 when unconfigured), so the "optional" policy entries are checked against the stack in both modes.

## Verification
- `npm run lint`: clean
- `npm test`: 580 / 580 pass
- `npm run build`: succeeds
- `npm run test:render`: 5 / 5 pass
- Playwright e2e not run (expected red until 03-18).

## Known Stubs
None.

## Self-Check: PASSED
Created files exist (registerRoutes.ts, routePolicyCoverage.test.ts); commits c83b0c5, 0d1a2ed, 660d194 present.
