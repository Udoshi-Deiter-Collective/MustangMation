---
phase: 03-identity-secrets-access-control
fixer: S1 (auth/authz core + server wiring)
fixed_at: 2026-12-17T18:43:11Z
review_paths:
  - .planning/phases/03-identity-secrets-access-control/03-REVIEW-A.md
  - .planning/phases/03-identity-secrets-access-control/03-REVIEW-B.md
  - .planning/phases/03-identity-secrets-access-control/03-REVIEW-C.md
base_commit: b5e224f7f46d7b0d46730b98faa3c2393e6332f7
iteration: 1
findings_in_scope: 26
fixed: 26
skipped: 0
status: all_fixed
---

# Phase 3: Code Review Fix Report (Fixer S1)

**Fixed at:** 2026-12-17T18:43:11Z
**Base:** `b5e224f` (feature/phase-03-identity-access, review docs included)
**Scope:** CR-A01/CR-B01, WR-A01..A06, WR-B05, WR-B06, WR-C01 (server), WR-C06 (server), WR-C08 (server), IN-A01..A10, IN-B01, IN-B02, IN-B04.

**Summary**
- Findings in scope: 26. CR-A01 and CR-B01 are one bug, and WR-C06 and IN-A06 share a commit.
- Fixed: 26. Skipped: 0.
- IN-A03 is accepted by design (D-03). It was documented only, with no change in behaviour.
- Gates on the final tree: `npm run lint` passes, `npm test` passes (622/622, 0 skipped), `npm run build` passes.
- No scratch databases were left behind (`mustangmation_test_%` count is 0).

Fixes marked **requires human verification** change logic (limits, ordering, recovery rules). The tests pass, but a person should confirm the intended policy.

## Fixed Issues

### CR-A01 / CR-B01: Route policy bypass via path case

**Commit:** `0604884`
**Files:** `server/registerRoutes.ts`, `server/auth/routePolicy.ts`, `server.ts`, `server/routePolicyCoverage.test.ts`, `server/auth/routePolicy.test.ts`, `server/sec04Leak.test.ts`

The fix has two layers.

**1. Express routing is case-sensitive.**
- `createStudioApp()` sets `case sensitive routing` before the lazy router exists. `server.ts` and both real-stack harnesses (`routePolicyCoverage`, `sec04Leak`) use it.
- `installApi` throws if given an app without the setting, or one whose router was already created case-insensitively. A test covers this.
- Non-canonical `/api` prefixes (`/API`, `/Api`, `//api`) get a JSON 404 and do not fall through to the SPA.

**2. The policy normalises paths.**
- `canonicalApiPath()` reuses `normalizeRoutePath`, collapses `//` and strips the trailing slash.
- The policy classifies both the lightly normalised path and the slash-collapsed path, and applies the stricter result.
- Unlisted `/api/admin*` paths default to admin, and other `/api` paths to editor.

**Regression tests on the real `installApi` stack:**
- `/API/...`, `/Api/Workspace/Export`, `/api/Admin/...`, `/api/ADMIN/keys/gemini/reveal`, `/api//admin/settings`, `/api//admin//users`, trailing slashes, `//api/...`, and case variants of the media, publish, pipeline and account routes.
- Anonymous: only 401 or 404.
- Editor on admin routes: only 403 or 404.

With the old policy and routing, the test fails with `editor GET /api/Workspace/export gave 200`.

### WR-A01: Invite link redeemable after SSO activation

**Commit:** `3de7aa9`

- `linkOidcIdentity` revokes pending links in the same statement (data-modifying CTE).
- `inspectLink` and `consumeLink` accept an `invite` link only while the account is still `invited`.
- A self-service password change revokes outstanding reset links.
- Tests: the invite becomes invalid after the SSO link (OIDC end to end and unit) and after activation, and the reset link becomes invalid after a password change.
- Existing link tests now issue invite links to invited users, which is the real flow.

### WR-A02: Account limiter enumeration and lockout (requires human verification)

**Commits:** `2121fcc`, `15e0b33`

- The limiter verdict now reports a scope. Only the per-client limit answers 429.
- A tripped per-account counter answers the generic 401 `INVALID_CREDENTIALS`, after the KDF has run, with no `Retry-After`.
- Unknown emails get an evictable `unknown:<sha256>` counter, so known and unknown emails behave the same.
- Following the reviewer's "consider": while the account counter is tripped, the correct password still works from a client address with no recent failures, so the owner cannot be locked out remotely.
- Trade-off: once the account counter trips, an attacker rotating addresses gets 1 evaluated guess per fresh address instead of 8.
- `adminAuth.test` "failures against the account are limited across addresses" now asserts the new behaviour:
  - 401 rather than 429;
  - the correct password from a guessing address is refused;
  - the correct password from a clean address is admitted.

### WR-A03: Session purge ignored `SESSION_IDLE_DAYS`

**Commit:** `a7abc36`

The purge now deletes only:
- revoked sessions older than the retention period;
- unrevoked sessions past the configured idle or absolute lifetime plus retention.

Test: with `SESSION_IDLE_DAYS=60`, a session idle for 40 days survives and still resolves.

### WR-A04: Dev-seeded admin recovery deadlock (requires human verification)

**Commit:** `8f1e456`

- `operatorDisableUser` passes `operator: true`. The last-admin guard then accepts any other usable admin as the replacement: an active admin, or an invited admin with a live link (`hasUsableAdmin({ excludeUserId })`).
- The Admin UI rule is unchanged. A test confirms that an invited admin does not replace the last active admin there.
- The boot refusal now prints the working order: `user:create --admin …` first, then `user:disable <dev email>`. The HANDOFF recovery table is updated.
- An operator test covers the exact sequence, including the cases where no replacement exists and where the replacement's invite has expired.

### WR-A05: Key rotation could delete the only copy of the new key

**Commit:** `b594ab8`

- The key file is written with `open(wx, 0600)`, then the file and its directory are fsynced, before the database transaction starts.
- On failure, the script opens a fresh connection and calls `rotationCommitted()`. That check looks for an audit row with the new key id, or any credential that decrypts with the new key.
- The file is deleted only when that check proves the database is still on the old key. Otherwise the file is kept, and the message tells the operator to verify it with `--dry-run --current-key-file`.
- Tests cover a database that was not rotated, one that was, a zero-credential rotation and an unreachable database. The existing "corrupt credential removes the file" test still passes.

### WR-A06: Append-only test could not detect a missing revocation

**Commit:** `30bcca2`

- The test now asserts `has_table_privilege` for the runtime role: UPDATE, DELETE and TRUNCATE are false; INSERT and SELECT are true.
- The refusal must be PostgreSQL's own "permission denied", not the trigger's "append-only" message.

### WR-B05: Production boot with a key that cannot decrypt credentials

**Commit:** `114f4fd`

- In production, `assertSettingsKeyForStartup` decrypts every stored credential. On failure it raises a named `StartupRefusal` that gives the credential id only (never the value or the key) and points to `settings:rotate-key`.
- It runs after `initAdminSettings`, so `getCredential('mcp')` can no longer crash boot on the generic path.

### WR-B06: Default dev login exposed on a non-loopback bind

**Commit:** `fdbd966`

- `assertDevLoginNotExposed()` runs in `server.ts` after `seedDevAdmin`.
- Outside production, the server refuses to start while the dev admin still uses the default password and `STUDIO_BIND_HOST` is not loopback (`127.x`, `::1`, `localhost`).
- Docker and production (`NODE_ENV=production`) are unaffected.

### WR-C08 (server side): Disabled status checked after revoked

**Commit:** `989e009`

- `resolveSessionToken` now checks `u_status === 'disabled'` before `revoked_at`.
- Tests now assert `ACCOUNT_DISABLED` (code and message) after a real `disableUser`. Before, they accepted either `ACCOUNT_DISABLED` or `SESSION_ENDED`.
- `e2e/` was not touched; the client fixer owns `e2e/invite.spec.ts`.

### WR-C06 (server side) + IN-A06: Token-name error code and token cap race

**Commit:** `c25d86a`

- A blank, non-string or over-60-character name returns **400 `INVALID_TOKEN_NAME`** with the message "Give the token a name of 1 to 60 characters." This applies in both `createMcpToken` and the route's body check.
- `DUPLICATE_TOKEN_NAME` stays at 409. The server maximum stays at 60 (`MAX_TOKEN_NAME_LENGTH`).
- The new code is a server-side `AccountErrorCode` (`AuthErrorCode | 'INVALID_TOKEN_NAME' | 'SESSION_USER_CHANGED'`) in `server/auth/errors.ts`. `src/types/auth.ts` was **not** edited, so **the client fixer should add both codes to the client union.**
- The 20-token cap is now counted under `SELECT … FOR UPDATE` on the owner's row, inside a transaction (or a savepoint when called within one).
- A concurrent test (15 existing tokens plus 12 parallel creates gives exactly 20) passes, and fails on every run without the lock.

### WR-C01 (server side): Stale tab acting as another user (requires human verification)

**Commit:** `7f129e9`

- `authenticate()` reads an optional `X-Studio-User` header (`EXPECTED_USER_HEADER`). If it is present and differs from the user the session resolves to, the request gets **401 `{ error, code: 'SESSION_USER_CHANGED', correlationId }`**. The response goes through the normal error handler, and the session is neither revoked nor cleared.
- If the header is absent, behaviour is unchanged.
- If there is no session, the usual `SIGN_IN_REQUIRED` / `SESSION_ENDED` applies.
- `POST /api/auth/login` and `/api/auth/links/accept` are exempt, because they establish a new identity. Every other route, including `/api/auth/session` and logout, is checked.
- Tests run on the route harness and on the real `installApi` stack.

### IN-A01: TRUNCATE bypassed the append-only trigger

**Commit:** `71faa67`

- New forward migration `0004_audit_no_truncate.sql` adds a `before truncate … for each statement` trigger that reuses the append-only function. Migration 0003 is untouched.
- Its first line is `-- destructive-ok:`, because `assertNonDestructive` matches the word "truncate". The migration only adds a guard.
- `migrate.test` now expects 0004 pending and asserts that the owner's TRUNCATE is refused.
- The HANDOFF rollout step and the rollback note name both migrations.

### IN-A02: Malformed filters returned 500

**Commit:** `547d218`

- `Object.hasOwn` for the audit group.
- Dates are checked as real calendar dates (round trip).
- Cursors must be at most the bigint maximum.
- The strict UUID regex is used in `users.ts`, `accountRoutes.ts` and `audit.ts`.

### IN-A03: OIDC linking of active password accounts (accepted by design)

**Commit:** `f9892d0` (docs only)

D-03 and CONTEXT accept invite-match plus `email_verified`. The HANDOFF Authentik setup now states the trust boundary: a truthful `email_verified` mapping, no self-service email change, and matching by `sub` after linking. Behaviour is unchanged. Limiting auto-linking to `invited` accounts would contradict D-03 and D-07 (an active user adding SSO), so it was not done.

### IN-A04: Unauthenticated resource amplification (requires human verification)

**Commit:** `aa3e7be`

- At most 2 scrypt derivations run at once, with a 64-deep queue. Past the queue, the request gets 429 `RATE_LIMITED` ("The studio is busy…"), never counted as a wrong password.
- `GET /api/auth/oidc/start` is limited to 30 starts per client per 15 minutes. Over the limit it redirects to the existing SSO-failed page without inserting a handshake row.

### IN-A05: A sign-in success reset the client counter

**Commit:** `b2662f2`

- `recordSuccess` now decrements the client counter by one instead of deleting it.
- A test shows that alternating 7 guesses with one success is blocked within 2 rounds.

### IN-A07: Operator CLI target not visible

**Commit:** `b6ec2be`

- `user:*` prints `Target: host:port/db as role (from VAR)` to stderr (never the password).
- `create` and `reset` warn when the link origin is the localhost default.
- With `NODE_ENV=production` and no `STUDIO_ORIGIN`, `--origin` is required.

### IN-A08: Audit method and client address

**Commit:** `5feaf89`

- Sign-out is audited with `method: 'session'`.
- The OIDC link, success and failure audit rows now carry `clientAddress`.

### IN-A09: Recovery left MCP tokens active

**Commit:** `a864f5f`

- `user:reset` revokes personal MCP tokens by default (reason `operator`, count in the audit details). `--keep-mcp-tokens` opts out. HANDOFF is updated.
- Admin reset accepts an optional `{ revokeMcpTokens: true }`. Without it, tokens are kept as before. This is not yet exposed in the UI, which is the client fixer's call.

### IN-A10: Reset link for a disabled account

**Commit:** `5626bae`

- Admin reset of a disabled account now returns 409 "This account is disabled. Re-enable it first, then reset the password."
- No link is issued and no `user.reset_issued` row is written.

### IN-B01: Credential handlers returned 500 instead of 401

**Commit:** `d22333b`

- `requireUserPrincipal` throws `AccountError(401, 'SIGN_IN_REQUIRED')`.
- `settingsAction` forwards 401 and 403 AccountErrors.
- Tested with the handlers mounted without the policy.

### IN-B02: `/api/mcp` parsed the body before the bearer check

**Commit:** `4526d1a`

- A `POST /api/mcp` bearer guard runs before `installBodyParsers` and stores the principal; the handler reads it.
- An anonymous malformed body now gets 401, where before the JSON parser answered 400.
- A session cookie alone is still not an MCP credential.
- `server/mcpServer.ts` did not need to change.

### IN-B04: SEC-04 leak-test gaps

**Commit:** `ccbc346`

- The idempotency probe sends a valid batch with an `Idempotency-Key` and the canary in the body, and asserts that a completed idempotency row exists.
- The filter precedence is simplified.
- New variant sweep over every protected GET route (case, `//` and trailing slash), anonymous and editor, plus case variants of the reveal route.

## Skipped Issues

None.

## Notes for the other fixers

- **Client fixer:**
  - Add `'INVALID_TOKEN_NAME' | 'SESSION_USER_CHANGED'` to `AuthErrorCode` in `src/types/auth.ts`.
  - Send `X-Studio-User: <user id>` on studio requests and treat a 401 `SESSION_USER_CHANGED` as "another account signed in".
  - The e2e assertion for the disable flow can now expect the exact `ACCOUNT_DISABLED` copy.
  - The token name maximum is 60.
- **Fixer S2:** none of S2's files were touched. `server/testSupport/authHarness.ts` was not edited.

---

_Fixed: 2026-12-17T18:43:11Z_
_Fixer: Claude (gsd-code-fixer, S1)_
_Iteration: 1_
