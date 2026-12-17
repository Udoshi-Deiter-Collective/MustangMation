---
phase: 03-identity-secrets-access-control
plan: 03
subsystem: auth
tags: [scrypt, tokens, password-policy, tdd]
requires: []
provides: [hashPassword, verifyPassword, checkPasswordPolicy, token generators, normalizeEmail, limiterClientKey]
key-files:
  created: [server/auth/passwords.ts, server/auth/tokens.ts, server/auth/email.ts, server/auth/clientKey.ts, server/auth/common-passwords.txt, server/auth/passwords.test.ts, server/auth/tokens.test.ts]
requirements-completed: [AUTH-01, AUTH-03, SEC-04]
metrics:
  completed: 2026-12-17
---

# Phase 3 Plan 03: Auth Primitives Summary

scrypt (N=2^17, r=8, p=1) password hashing with constant-time verify and dummy-derivation timing equalisation, NIST-style policy with a bundled 1,422-entry common list, 256-bit hashed tokens, email normalization and the IPv6 /64 limiter key.

## Commits
- f789cac test(03-03): RED, failing tests (modules missing)
- bd609bd feat(03-03): GREEN, implementation

## Notes
- Common list sourced from SecLists `Passwords/Common-Credentials/Pwdb_top-100000.txt` (the planned `10-million-password-list-top-100000.txt` path returned 404), filtered to 12+ chars, lowercased, deduped, plus the required seed entries. Saved to scratchpad only, never executed.
- `server/adminAuth.ts` untouched; plan 03-15 switches it to `clientKey.ts`.
- No REFACTOR step needed.

## Verification
- `npx tsx --test server/auth/passwords.test.ts server/auth/tokens.test.ts`: 13 pass, 0 fail
- `npm run lint` (tsc --noEmit): clean. Full `npm test` not run (only new isolated modules).

## Deviations from Plan
None beyond the list source path noted above.

## Known Stubs
None.

## Self-Check: PASSED
