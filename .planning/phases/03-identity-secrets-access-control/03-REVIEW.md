---
phase: 03-identity-secrets-access-control
reviewed: 2026-12-17
depth: deep
files_reviewed: 126
findings:
  critical: 1
  warning: 21
  info: 30
  total: 52
status: issues_found
parts:
  - 03-REVIEW-A.md (auth/authz core, DB, operator CLIs — 1 critical, 6 warnings, 10 info)
  - 03-REVIEW-B.md (server wiring, credentials, MCP, backup/restore, CI — 1 critical, 6 warnings, 7 info)
  - 03-REVIEW-C.md (browser client, Playwright e2e — 0 critical, 9 warnings, 13 info)
---

# Phase 3 Code Review — Index

Three parallel deep reviews over the 126 source files changed in Phase 3 (diff base a68f48f).

## Critical (de-duplicated)

- **CR-A01 = CR-B01 — case-variant paths bypass the route policy.** `enforceRoutePolicy` matched paths case-sensitively while Express 4 routes case-insensitively. Reproduced on a scratch database: anonymous `GET /API/workspace/export` → 200; editor `POST /api/Admin/invites {role:"admin"}` → 201; editor `POST /api/ADMIN/keys/gemini/reveal` → credential. Introduced in Phase 3 (the old prefix-mounted `requireSession` did not have it); never deployed — production still runs Phase 2.

## Warnings

See the part files: WR-A01..A06, WR-B01..B06, WR-C01..C09. Cross-group items: WR-C08 (session check order in `server/auth/sessions.ts`), the blank-token-name error code (03-05 deviation, IN-A / WR-C06), and WR-C01's `X-Studio-User` server check.

## Status

Fix results are recorded in 03-REVIEW-FIX.md.
