---
phase: 03-identity-secrets-access-control
plan: 08
subsystem: auth
tags: [express, account-api, admin-api, audit, idor]
requires: [03-04, 03-05]
provides:
  - server/auth/accountRoutes.ts (registerAccountRoutes, resetAccountLimitsForTests)
  - server/auth/adminUserRoutes.ts (registerAdminUserRoutes, requestOrigin)
key-files:
  created:
    - server/auth/accountRoutes.ts
    - server/auth/accountRoutes.test.ts
    - server/auth/adminUserRoutes.ts
    - server/auth/adminUserRoutes.test.ts
decisions:
  - Wrong-current-password throttle is a private in-module Map (8 per 15 min per user, 10k entries cap).
  - Role-change audit reads the previous role before the transaction (setUserRole onCommit only exposes the updated row).
metrics:
  tasks: 2
  completed: 2026-12-17
---

# Phase 3 Plan 08: Account and admin user APIs Summary

Self-service `/api/account/*` (profile, password change that revokes other sessions, own sessions, own MCP tokens, preferences) and admin `/api/admin/users|invites|audit` routes (invite, re-issue, revoke, role, disable/enable, revoke sessions, reset link, audit list and actors). Every mutation writes its audit row in the same transaction; session/token ownership is enforced in the repository call so foreign ids return the same 404 as unknown ids. Modules are not mounted yet (03-15).

## Commits
- 7887f16: accountRoutes + tests
- (task 2 commit): adminUserRoutes + tests

## Deviations from Plan
- The plan's "target's next request resolves 'disabled'" does not hold for a session that disableUser has already revoked: resolveSessionToken checks revoked_at before status and returns 'revoked'. The test asserts the session no longer resolves (ok: false). Behavior is from 03-04/03-05, unchanged.
- Blank/invalid token name body reuses code DUPLICATE_TOKEN_NAME with message 'Give the token a name.' (per 03-05).
- Fail-closed test uses a temporary trigger on the scratch DB audit table rather than a validator hook.

## Verification
- `npm run lint`: clean
- `npm test`: 485 pass, 0 fail
- `npm run build`: succeeded
- Playwright e2e not run (expected red until 03-18).

## Known Stubs
None.

## Self-Check: PASSED
