---
phase: 03-identity-secrets-access-control
plan: 05
subsystem: auth
tags: [sessions, mcp-tokens, postgres, idor]
requires: [03-01, 03-02, 03-03]
provides:
  - server/auth/sessions.ts (PG session store, cookie helpers, reauth marker)
  - server/auth/mcpTokens.ts (personal MCP tokens)
affects: [03-07, 03-15, 03-17]
key-files:
  created:
    - server/auth/sessions.ts
    - server/auth/sessions.test.ts
    - server/auth/mcpTokens.ts
    - server/auth/mcpTokens.test.ts
decisions:
  - Role and status are read from studio.users on every resolve (no cache).
  - Touch bookkeeping is throttled to 5 minutes and swallowed on error.
metrics:
  completed: 2026-12-17
---

# Phase 3 Plan 05: Sessions and MCP tokens Summary

PostgreSQL-backed sessions (SHA-256 digest only, 30-day idle / 90-day absolute, configurable) and personal MCP tokens (hashed, shown once, owner-scoped), as standalone modules not yet wired into server.ts (plan 03-15).

## Tasks
1. sessions.ts + tests, commit af7d749
2. mcpTokens.ts + tests, commit 5c196cb

## Deviations from Plan
- AuthErrorCode has no TOKEN_NAME_REQUIRED code, so the blank-name 400 reuses code `DUPLICATE_TOKEN_NAME` with the specified message 'Give the token a name.' (statusCode distinguishes it). Callers should key on message/status; a dedicated code can be added in a later plan.
- TOO_MANY_TOKENS has no entry in ACCOUNT_MESSAGES, so its message is defined inline in mcpTokens.ts.

## Verification
- `npm run lint`: clean
- `npm test`: 440 pass, 0 fail (includes 16 new tests on real PG, test databases only)
- `npm run build`: succeeded

## Known Stubs
None.

## Self-Check: PASSED
Files and commits af7d749, 5c196cb exist.
