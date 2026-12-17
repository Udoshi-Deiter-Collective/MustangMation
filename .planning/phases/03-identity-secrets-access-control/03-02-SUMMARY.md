---
phase: 03-identity-secrets-access-control
plan: 02
subsystem: auth
tags: [auth, contracts, jose, idempotency, request-context]
requires: []
provides:
  - src/types/auth.ts shared auth contract
  - server/auth/context.ts Principal, setPrincipal/getPrincipal, roleAllows, SERVICE_PRINCIPAL
  - server/auth/errors.ts AccountError and ACCOUNT_MESSAGES
  - userId/role in request context and request logs
  - per-user idempotency scope
  - Phase 3 npm scripts, server/auth test glob, jose dependency, .env.example variables
affects: [all later Phase 3 plans]
tech-stack:
  added: [jose 6.3.1]
  patterns: [Node crypto.scrypt for KDF (decision), hand-written OIDC with jose]
key-files:
  created: [src/types/auth.ts, server/auth/context.ts, server/auth/context.test.ts, server/auth/errors.ts]
  modified: [server/requestContext.ts, server/idempotency.ts, package.json, package-lock.json, .env.example]
key-decisions:
  - "OIDC via jose ^6 with hand-written discovery/PKCE; KDF via built-in scrypt (N=2^17, r=8, p=1)"
requirements-completed: [AUTH-01, AUTH-05, AUTH-06]
duration: ~10m
completed: 2026-12-17
---

# Phase 3 Plan 02: Auth contracts and attribution Summary

Shared auth types, server Principal and AccountError, per-user request-log attribution and idempotency scoping, plus jose and the Phase 3 scripts/env docs, all landed once so later plans do not touch package.json.

## Tasks
1. Auth contract, Principal, AccountError, context tests - 31d2817
2. requestContext `setContextPrincipal`, `userId` in the completion log, `idempotencyOwner()` used in both scope strings - fef8a81
3. jose 6.3.1 (npm 10, lockfile v3), user/settings/backup scripts, `server/auth/*.test.ts` glob, `.env.example` rewrite - 2a71ac3

## Verification
- `npm run lint` (tsc --noEmit): pass
- `npm test`: 409 pass, 0 fail
- `npm run build`: pass
- `npm run test:render` not run (no render-path changes).

## Deviations from Plan
None. Plan executed as written. Note: `npm ci` needed in the fresh worktree (node_modules missing).

## Known Stubs
The scripts in package.json point at files (scripts/user-admin.ts, settings-rotate-key.ts, backup.ts) that later plans create.

## Self-Check: PASSED
