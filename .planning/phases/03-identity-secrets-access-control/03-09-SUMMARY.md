---
phase: 03-identity-secrets-access-control
plan: 09
subsystem: auth
tags: [oidc, authentik, pkce, jose, sso]
requires: [03-04, 03-05]
provides:
  - server/auth/oidc.ts (env state, discovery cache, PKCE, auth URL, code exchange, ID-token verification)
  - server/auth/oidcRoutes.ts (GET /api/auth/oidc/start and /callback, sign-in and reauth)
  - server/testSupport/fakeOidcProvider.ts (loopback IdP for tests and 03-18 e2e)
affects: [03-11, 03-15, 03-18]
key-files:
  created: [server/auth/oidc.ts, server/auth/oidcRoutes.ts, server/auth/oidc.test.ts, server/testSupport/fakeOidcProvider.ts]
decisions:
  - Routes are not mounted yet (03-15); startup refusal for 'partial' config is left to 03-11/03-15 via oidcEnvState().
  - Reauth callback binds to the handshake's session_id because mm_session is SameSite=Strict and absent on the cross-site return.
  - Failure audit rows use action auth.sign_in outcome failure with a fixed reason code only (reauth failures use reason reauth_*).
metrics:
  tasks: 2
  completed: 2026-12-17
---

# Phase 3 Plan 09: Authentik OIDC sign-in and SSO step-up Summary

Optional Authentik sign-in (authorization code + S256 PKCE, single-use server-side handshake, Lax state cookie with constant-time compare, nonce, jose signature/issuer/audience/age checks) and an SSO re-authentication path (prompt=login, max_age=0, auth_time check) that marks the signed-in session for one credential reveal. SSO never creates accounts: first sign-in links only an invited/active account with the same email and boolean email_verified true, then matches by issuer+sub.

## Commits
- 036ffce: oidc.ts and fake provider
- Task 2 commit: oidcRoutes.ts and oidc.test.ts (see git log)

## Deviations from Plan
None. Minor: the failure for a replayed/missing handshake logs and audits as reason `failed`; the reauth callback treats an unlinked-at-callback or non-active user as failure.

## Verification
- `npm run lint`: clean
- `npm test`: 476 pass, 0 fail (10 new OIDC tests against the fake provider on a scratch DB)
- `npm run build`: succeeded
- Playwright e2e not run (expected red until 03-18).

## Known Stubs
None.

## Self-Check: PASSED
