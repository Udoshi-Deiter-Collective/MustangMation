---
phase: 03-identity-secrets-access-control
plan: 11
subsystem: auth
tags: [operator-cli, startup-guards, dev-seed]
requires: [03-04, 03-05]
provides: [operatorCli, user-admin script, startupGuards, devSeed]
key-files:
  created: [server/operatorCli.ts, server/operatorCli.test.ts, scripts/user-admin.ts, server/auth/startupGuards.ts, server/auth/devSeed.ts, server/auth/startupGuards.test.ts]
metrics:
  completed: 2026-12-17
---

# Phase 3 Plan 11: Operator CLI, startup guards, dev seed Summary

Host operator CLI (`user:create|reset|list|disable`) with audited one-time links, production startup refusals for unsafe account states, and a development-only labelled admin seed.

## Commits
- ebd9e39: operator CLI (Task 1)
- bf9d180: startup guards and dev seed (Task 2)

## Notes
- Reset runs in a single transaction under USERS_LOCK with direct SQL. Purpose is `invite` if the account has no password or OIDC identity, else `reset`.
- Exit codes: 0 ok; 2 usage, not found, duplicate; 1 runtime errors, LAST_ADMIN, missing DB URL.
- server.ts is not changed here; 03-15 adopts the guards.
- Tests ran only against scratch mustangmation_test_* databases. The CLI was never pointed at production.

## Deviations from Plan
None. Test row objects are spread into plain objects before deepEqual (postgres Row prototype).

## Verification
- `npm run lint` clean; `npm test` 483/483 pass; `npm run build` OK. Playwright not run (expected red until 03-18).

## Self-Check: PASSED
