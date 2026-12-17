---
phase: 03-identity-secrets-access-control
plan: 04
subsystem: auth
tags: [postgres, accounts, audit, one-time-links]
requires: [03-01, 03-02, 03-03]
provides:
  - server/auth/users.ts user repository (last-admin guard, atomic disable)
  - server/auth/oneTimeLinks.ts invite/reset links
  - server/auth/audit.ts append-only audit writer/reader
  - server/testSupport/authHarness.ts createTestUser, principalFor, withPrincipal
key-files:
  created:
    - server/auth/users.ts
    - server/auth/users.test.ts
    - server/auth/oneTimeLinks.ts
    - server/auth/oneTimeLinks.test.ts
    - server/auth/audit.ts
    - server/auth/audit.test.ts
    - server/testSupport/authHarness.ts
decisions:
  - Mutating functions (setUserRole, disableUser, enableUser) open their own transaction and take Sql (pool); onCommit hook lets callers write audit rows atomically.
  - Audit cursor queries alias the id column as id_text so ORDER BY uses the bigint, not the text cast.
metrics:
  tasks: 2
  completed: 2026-12-17
---

# Phase 3 Plan 04: Accounts, one-time links and audit repositories Summary

Real-PG-tested repositories for named accounts (case-insensitive unique email, disable-never-delete, advisory-locked last-admin guard, atomic revocation of sessions/MCP tokens/links on disable), hashed single-use invite/reset links, and an append-only audit writer/reader with secret-key denylist and cursor pagination, plus the route-test harness.

## Commits
- f5e9368: users.ts + authHarness + tests
- e392bca: oneTimeLinks.ts + audit.ts + tests

## Deviations from Plan

**1. [Rule 1 - Bug] Audit pagination ordered by text id.** `id::text as id` in the select made `order by id` sort lexicographically; renamed the alias to `id_text`. Caught by the 120-event pagination test.

Otherwise the plan was executed as written. Note: the generic `Sql | TxSql` parameters are cast to `Sql` internally because tagged-template calls on the union do not type-check.

## Verification
- `npm run lint` (tsc --noEmit): clean
- `npm test`: 440 pass, 0 fail (includes 3-way concurrent disable test)
- `npm run build`: succeeded
- No `mustangmation_test_*` databases left behind.

## Known Stubs
None.

## Self-Check: PASSED
