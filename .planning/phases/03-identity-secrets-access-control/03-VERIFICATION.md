---
phase: 03-identity-secrets-access-control
verified: 2026-12-17T00:00:00Z
status: human_needed
score: 5/5 must-haves verified
overrides_applied: 0
human_verification:
  - test: "Real Authentik round trip (invite-only SSO sign-in, not_invited / email_unverified refusals, fresh re-auth for credential reveal)"
    expected: "Linked invited user signs in; uninvited user is refused with ?sso=not_invited"
    why_human: "Needs a live Authentik IdP; automated tests use a fake OIDC provider"
  - test: "Two real browser tabs: revoke or disable in one tab, observe the other (WR-C01)"
    expected: "Second tab returns to sign-in with the matching banner on its next request"
    why_human: "Cross-tab behaviour needs real browsers; carried forward from REVIEW-FIX"
  - test: "kylo-ren production rollout and restore drill per HANDOFF runbook"
    expected: "Rollout steps and restore drill succeed on the real host"
    why_human: "D-24: production rollout is deliberately outside this phase; runbook only"
---

# Phase 3: Identity, Secrets & Access Control Verification Report

**Phase Goal:** Only invited, named users can use the studio, with roles enforced on the server and secrets protected, rotatable and recoverable.
**Status:** human_needed (all automated truths verified, no gaps)
**Re-verification:** No, initial verification

## Observable Truths (ROADMAP success criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Admin creates named editor/admin accounts; production refuses admin/admin | VERIFIED | `server/auth/adminUserRoutes.ts` (invite/role), `server/auth/startupGuards.ts` `assertProductionAccountStartup` refuses STUDIO_ADMIN_* env, dev-seeded active account, and no usable admin; `server/auth/passwords.ts` scrypt N=2^17; `productionBoot.test.ts` AUTH-02 spawns the real server. Dev login also refused on non-loopback bind. |
| 2 | Sessions survive restart until idle/absolute expiry; revoke/disable effective on next request | VERIFIED | Sessions in PG with SHA-256 digests (`server/auth/sessions.ts`); `sessionRestart.test.ts` restarts the server and checks revoked session fails; disable revokes sessions/tokens/links in one transaction (`users.ts`) |
| 3 | Editor cannot reach admin settings, reveal, publishing config; audit is append-only, without values | VERIFIED | `server/auth/routePolicy.ts` marks /api/admin/*, keys reveal, publishing, export/import admin; unlisted /api/admin defaults to admin; `routePolicyCoverage.test.ts` enumerates real app routes; migrations 0003/0004 revoke UPDATE/DELETE/TRUNCATE, `db/auditAppendOnly.test.ts`; same-transaction audit via onCommit (`settingsKey.test.ts`); reveal requires password or fresh OIDC (D-19). D-11 honoured: editors can publish (Stage 5). |
| 4 | Production refuses without external STUDIO_SETTINGS_KEY; rotation lossless; backup restore reproduces workspace and credentials | VERIFIED | `server/adminSettings.ts` refuses missing/malformed key and key file on volume; `scripts/settings-rotate-key.ts` single-transaction with rollback test; `backup/backupRestore.test.ts` restores into clean DB and empty dir, wrong key fails before writing; HANDOFF.md "Settings key" and "Backup and restore" sections |
| 5 | Locked-out admin recovers via CLI; tests prove no credential/private data leak | VERIFIED | `scripts/user-admin.ts` (`user:create`, `user:reset --promote-admin`), `productionBoot.test.ts` AUTH-07 lockout recovery; `sec04Leak.test.ts` covers GET routes, spelling variants, errors, MCP, export, logs/tables, backups; per-user IDOR tests in `accountRoutes.test.ts`, idempotency scoped per user |

**Score:** 5/5

## Requirements Coverage

All 11 IDs appear in plan frontmatter and REQUIREMENTS.md; none orphaned.

| Req | Plans | Status |
|-----|-------|--------|
| AUTH-01 | 01-09, 11, 13-16 | SATISFIED |
| AUTH-02 | 06, 11, 15 | SATISFIED |
| AUTH-03 | 01, 03, 05, 07, 08, 13, 15, 16 | SATISFIED |
| AUTH-04 | 04, 05, 07, 08, 12, 14, 15 | SATISFIED |
| AUTH-05 | 02, 06, 07, 12-16 | SATISFIED |
| AUTH-06 | 01, 02, 04, 07-12, 14, 15 | SATISFIED |
| AUTH-07 | 04, 11 | SATISFIED |
| SEC-01 | 10, 15, 17 | SATISFIED |
| SEC-02 | 10 | SATISFIED |
| SEC-03 | 17 | SATISFIED |
| SEC-04 | 03, 05, 08, 15 | SATISFIED |

## Behavioral Spot-Checks

| Behavior | Command | Result |
|----------|---------|--------|
| Unit and integration suite | `npm test` | 629/629 pass, 0 skipped (re-run during verification) |
| Lint, build, render, Playwright | not re-run | last integrated run: clean, OK, 5/5, 23/23 (REVIEW-FIX) |

## Anti-Patterns

None blocking. Review findings (1 critical, 21 warnings) reported fixed in 03-REVIEW-FIX.md; regression tests exist.

## Minor Open Items (not gaps)

- IN-C06 audit date filter uses local time (needs server API change); IN-C09 session lifetimes not shown in `/api/account`. Informational only.
- Prior phase (02) regression: transactional storage tests remain in the passing 629.

## Human Verification Required

1. Real Authentik round trip (see frontmatter).
2. Two-tab revoke/disable check (WR-C01).
3. kylo-ren rollout and restore drill (D-24, runbook only).

---
_Verified: 2026-12-17_
_Verifier: Claude (gsd-verifier)_
