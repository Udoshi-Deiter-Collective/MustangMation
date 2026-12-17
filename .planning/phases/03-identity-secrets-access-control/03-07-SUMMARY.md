---
phase: 03-identity-secrets-access-control
plan: 07
subsystem: auth
tags: [express, sessions, rate-limit, audit, one-time-links]
requires: [03-04, 03-05]
provides:
  - createLoginLimiter (per-client and per-account failure limiter)
  - authenticate, requireRole, authFailure, sessionEndedReason (session middleware)
  - registerAuthRoutes, resetAuthLimitsForTests (/api/auth session, login, logout, links/inspect, links/accept)
affects: [03-15 mounts the routes]
key-files:
  created:
    - server/auth/loginLimiter.ts
    - server/auth/loginLimiter.test.ts
    - server/auth/sessionMiddleware.ts
    - server/auth/authRoutes.ts
    - server/auth/authRoutes.test.ts
decisions:
  - Link failures (invalid/used/expired) limited per client at 30 per 15 min; policy failures do not count and do not burn the link.
  - Non-active, non-disabled accounts (invited) get the generic 401 even with a matching hash.
metrics:
  tasks: 2
  completed: 2026-12-17
---

# Phase 3 Plan 07: Session middleware and /api/auth routes Summary

Named-account sign-in, sign-out, session state and invite/reset acceptance on top of the 03-04/03-05 repositories, with DB-checked sessions on every request and a per-client plus per-account limiter keyed by real account id.

## Commits
- c2559de: limiter and session middleware
- authRoutes commit: routes and tests (see git log)

## Deviations from Plan
None. Only files in files_modified were touched.

## Verification
- `npm run lint`: clean
- `npm test`: 491 pass, 0 fail (18 new route tests, 7 limiter tests)
- `npm run build`: succeeds
- Playwright e2e not run (expected red until 03-18).

## Known Stubs
None.

## Self-Check: PASSED
