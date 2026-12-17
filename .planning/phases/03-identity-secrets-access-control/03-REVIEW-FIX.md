---
phase: 03-identity-secrets-access-control
fixed_at: 2026-12-17
review: 03-REVIEW.md
status: all_fixed
critical_fixed: 1
warnings_fixed: 21
info_fixed: 26
info_partial: 2
info_skipped: 2
info_accepted: 1
parts:
  - 03-REVIEW-FIX-S1.md (auth core + server wiring: 26/26 in scope)
  - 03-REVIEW-FIX-S2.md (backup/restore, stdio MCP, deploy units: 8/8)
  - 03-REVIEW-FIX-C.md (browser client + e2e: 9/9 warnings, 11/13 info; IN-C07/IN-C08/IN-C10 partial or kept-by-design, IN-C06/IN-C09 skipped — need server API additions)
---

# Phase 3 Review Fix — Index

- **CR-A01/CR-B01 closed two ways:** case-sensitive routing enforced by `createStudioApp()` (installApi refuses an app without it) and path normalisation + stricter-of-two policy lookup; unlisted `/api/admin/*` defaults to admin. Regression tests run against the real installApi stack and fail on the pre-fix code.
- **Behaviour changes worth knowing:** locked-out sign-in answers 401 like a wrong password (no 429 oracle); operator `user:disable` may disable the last *active* admin only when another admin can still sign in (dev-admin recovery); password hashing concurrency cap (2 running / 64 queued, then 429 busy); `user:reset` revokes personal MCP tokens unless `--keep-mcp-tokens`; stdio MCP refuses to start without `STUDIO_MCP_TOKEN` or a configured shared token; migration `0004_audit_no_truncate.sql` added.
- **Orchestrator follow-up:** unified `INVALID_TOKEN_NAME` / `SESSION_USER_CHANGED` into the shared `AuthErrorCode`; resolved one HANDOFF.md conflict (kept S1's Authentik note and S2's stdio MCP text).

Gates after merge: lint clean; `npm test` 629/629; build OK; test:render 5/5; Playwright 23/23.

Open items carried forward: IN-C06 (audit date filter in local time needs a server API change), IN-C09 (session lifetimes not exposed by `/api/account`), two-tab WR-C01 check needs a human run.
