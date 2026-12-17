---
phase: 03-identity-secrets-access-control
plan: 01
subsystem: database
tags: [postgres, migrations, audit, least-privilege]
requires: []
provides:
  - "Migration 0003: studio.users, sessions, one_time_links, mcp_tokens, oidc_handshakes, audit_events"
  - "restrictAuditAppendOnly (exported), applied on every runMigrations"
  - "USERS_LOCK advisory lock constant (7243005)"
key-files:
  created:
    - server/db/migrations/0003_identity_access.sql
    - server/db/auditAppendOnly.test.ts
  modified:
    - server/db/migrate.ts
    - server/db/locks.ts
    - server/db/migrate.test.ts
    - deploy/postgres/provision.sql
    - scripts/db-provision-rehearsal.ts
key-decisions:
  - "Append-only enforced by grants (revoke on every migrate run, provision.sql) plus an owner-level trigger"
requirements-completed: [AUTH-01, AUTH-03, AUTH-06]
duration: ~15min
completed: 2026-12-17
---

# Phase 3 Plan 01: Identity schema and append-only audit Summary

Migration 0003 adds the six identity tables; the runtime role holds only INSERT/SELECT on `studio.audit_events`, enforced on every `db:migrate`, by `provision.sql`, and proven in CI and by the rehearsal.

## Tasks
1. Migration 0003, USERS_LOCK, restrictAuditAppendOnly, migrate tests - bc5eb7a
2. auditAppendOnly.test.ts, provision.sql grants, rehearsal checks - see following commit on branch

## Deviations from Plan
- [Rule 1] `migrate.test.ts` had a hardcoded `pending == ['0001','0002']` assertion; updated to include `0003`.

## Verification
- `npm run lint` (tsc) pass; `npm test` 407 pass / 0 fail; `npm run build` pass.
- Provisioning rehearsal (scratch DB/roles only, never production): all PASS after migrations and after re-provisioning, cleanup PASS, exit 0.

## Known Stubs
None.

## Self-Check: PASSED
