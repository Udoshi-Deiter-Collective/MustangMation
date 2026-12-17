---
phase: 03-identity-secrets-access-control
reviewed: 2026-12-17T18:01:39Z
depth: deep
files_reviewed: 50
files_reviewed_list:
  - deploy/postgres/provision.sql
  - scripts/settings-rotate-key.ts
  - scripts/user-admin.ts
  - server/auth/accountRoutes.test.ts
  - server/auth/accountRoutes.ts
  - server/auth/adminUserRoutes.test.ts
  - server/auth/adminUserRoutes.ts
  - server/auth/audit.test.ts
  - server/auth/audit.ts
  - server/auth/authRoutes.test.ts
  - server/auth/authRoutes.ts
  - server/auth/clientKey.ts
  - server/auth/context.test.ts
  - server/auth/context.ts
  - server/auth/devSeed.ts
  - server/auth/email.ts
  - server/auth/errors.ts
  - server/auth/loginLimiter.test.ts
  - server/auth/loginLimiter.ts
  - server/auth/mcpAuth.test.ts
  - server/auth/mcpAuth.ts
  - server/auth/mcpTokens.test.ts
  - server/auth/mcpTokens.ts
  - server/auth/oidc.test.ts
  - server/auth/oidc.ts
  - server/auth/oidcRoutes.ts
  - server/auth/oneTimeLinks.test.ts
  - server/auth/oneTimeLinks.ts
  - server/auth/passwords.test.ts
  - server/auth/passwords.ts
  - server/auth/routePolicy.test.ts
  - server/auth/routePolicy.ts
  - server/auth/sessionMiddleware.ts
  - server/auth/sessions.test.ts
  - server/auth/sessions.ts
  - server/auth/startupGuards.test.ts
  - server/auth/startupGuards.ts
  - server/auth/tokens.test.ts
  - server/auth/tokens.ts
  - server/auth/users.test.ts
  - server/auth/users.ts
  - server/db/auditAppendOnly.test.ts
  - server/db/locks.ts
  - server/db/migrate.test.ts
  - server/db/migrate.ts
  - server/db/migrations/0003_identity_access.sql
  - server/db/workspaceImport.ts
  - server/operatorCli.test.ts
  - server/operatorCli.ts
  - server/settingsKey.test.ts
findings:
  critical: 1
  warning: 6
  info: 10
  total: 17
status: issues_found
---

# Phase 3 (Group A): Code Review Report

**Reviewed:** 2026-12-17T18:01:39Z
**Depth:** deep
**Files Reviewed:** 50
**Status:** issues_found

## Summary

Group A covers the authentication and authorization core (`server/auth/*`), the 0003 identity migration and its grant hardening, the operator CLIs (`user:*`, `settings:rotate-key`) and their tests. Cross-file tracing included `server/registerRoutes.ts`, `server.ts`, `server/adminAuth.ts` (`sameOriginMutation`, reveal), `server/workspaceRoutes.ts` and `server/requestLimits.ts`.

Most of the security design holds up:
- Session tokens are 256-bit and stored only as SHA-256 digests. Sign-in rotates the session (fixation defence), and the cookie is HttpOnly + SameSite=Strict. Secure is enforced for remote origins.
- Session, role and status are re-resolved from PostgreSQL on every request, so disable, demote and revoke take effect on the next request.
- One-time links are consumed under `SELECT … FOR UPDATE` inside the accepting transaction, so they cannot be used twice.
- OIDC uses PKCE S256, a hashed single-use state with a Lax state cookie, nonce, jose-verified iss/aud/exp/alg, `email_verified === true` and `sub` binding. Re-auth uses `prompt=login`/`max_age=0`, checks `auth_time` against the start of the handshake, and binds to the handshake's session row. There is no open redirect.
- Changes guarded by the last-admin rule are serialized by an advisory lock plus a row lock.
- Audit rows commit inside the mutating transaction (fail closed). Best-effort audit writes never run inside an open transaction. Detail keys that look like secrets are rejected.
- All SQL uses postgres.js tagged templates or validated input, and no injection was found.

**One critical bypass breaks the central authorization table.** `enforceRoutePolicy` compares the path case-sensitively, but Express 4 routes case-insensitively. As a result, `GET /API/workspace/export`, `POST /API/workspace/import`, `PUT /API/admin/settings`, `/API/publish/*` and `/API/pipeline/*` reach their handlers with no principal at all. I confirmed this with a minimal Express app that uses the real `enforceRoutePolicy`.

The warnings cover:
- an invite link that stays redeemable after SSO activation (confirmed against a scratch database),
- a per-account limiter that tells an attacker which accounts exist and lets them lock accounts out,
- session purging that ignores the configured idle lifetime,
- a deadlock in the recovery advice when a dev-seeded admin is active in production,
- a key-rotation failure path that can permanently strand the stored credentials,
- an append-only test that cannot detect missing UPDATE/DELETE revocation.

## Critical Issues

### CR-A01: Route policy is case-sensitive while Express routing is not — unauthenticated access to editor and admin routes

**File:** `server/auth/routePolicy.ts:123-130`, `server/auth/routePolicy.ts:138`, `server/auth/routePolicy.ts:147`
**Issue:** `enforceRoutePolicy` is mounted at the root (`server/registerRoutes.ts:35`) and gates on `req.path.startsWith('/api/')`. It then matches the case-sensitive regexes from `COMPILED`. Express 4 does not enable `case sensitive routing`, so `app.get('/api/workspace/export')` also matches `/API/workspace/export`. `server/requestLimits.ts:19-24` already accounts for this behaviour, but the policy does not:

- `/API/...` (any casing of the prefix) fails `startsWith('/api/')`, so the middleware calls `next()` and applies **no authentication at all**. `app.use('/api', …)` mounts are case-insensitive, so `authenticate` and `sameOriginMutation` still run. `sameOriginMutation` is not authentication: a non-browser client passes it by sending `X-Studio-Request: 1` and no `Origin`.
- `/api/Admin/...` or `/api/Workspace/export` matches no entry, so `policyFor` returns `undefined`. It does not start with the lower-case `/api/admin/`, so it falls to **editor**, which lets editors into admin-only routes (D-14).

Verified with the real `enforceRoutePolicy` and Express 4.22.3: `GET /api/workspace/export` → 401, `GET /API/workspace/export` → 200 (handler reached), `GET /Api/Workspace/Export` → 200, `PUT /API/admin/settings` → 200.

Most handlers do not re-check the principal. The export handler (`server/workspaceRoutes.ts:190-205`), the import handler, `PUT /api/admin/settings`, `/api/publish/*` and `/api/pipeline/*` are all reachable anonymously. That means a full workspace download, replacement of the whole workspace, publishing-configuration writes, platform publishing and paid provider calls. Credential save and reveal survive only because they call `requireUserPrincipal`. The coverage test (`routePolicy.test.ts`) never exercises a case variant, so it passes.
**Fix:** Normalize the path the same way Express does before classifying, and make the `/api` gate case-insensitive:
```ts
import { normalizeRoutePath } from '../requestLimits';

export function policyFor(method: string, rawPath: string): RouteAccess | undefined {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  const path = normalizeRoutePath(rawPath);           // lower-case, trailing slash stripped
  for (const c of COMPILED) if (c.method === m && c.re.test(path)) return c.access;
  return undefined;
}

return (req, res, next) => {
  const path = normalizeRoutePath(req.path);
  if (!(path === '/api' || path.startsWith('/api/')) || req.method === 'OPTIONS') return next();
  const access = policyFor(req.method, path);
  if (access === 'public') return next();
  if (access === 'admin' || (access === undefined && (path === '/api/admin' || path.startsWith('/api/admin/')))) return admin(req, res, next);
  return editor(req, res, next);
};
```
Compile the policy regexes with the `i` flag, or lower-case the entries, because `:param` values such as topic codes may be mixed case. Alternatively, call `app.set('case sensitive routing', true)` in `server.ts` and in `installApi` so Express and the policy agree, and keep the normalization as defence in depth. Add regression cases to `routePolicy.test.ts` and to the coverage test: `/API/workspace/export`, `/api/Admin/settings` and `/Api/Publish/all` must all return 401 (anonymous) or 403 (editor).

## Warnings

### WR-A01: Invite link stays redeemable after the account is activated by SSO, so the link holder can take over the account

**File:** `server/auth/oneTimeLinks.ts:80-88`, `server/auth/users.ts:201-209`, `server/auth/oidcRoutes.ts:184`
**Issue:** `linkOidcIdentity` moves an invited account to `active` (D-07) but leaves its pending invite link in place. `consumeLink` and `inspectLink` reject only `disabled` users and never check that an `invite` link still targets an `invited` account. Whoever still holds the copied invite URL can therefore, for the rest of its 72 h TTL, set a password on the now-active SSO account. The accept handler (`authRoutes.ts:221-235`) then revokes the owner's sessions and signs the link holder in. Invite URLs travel through chat and email by design. Confirmed against a scratch database: invite issued → `linkOidcIdentity` → status `active` → `inspectLink` = `valid` → `consumeLink` succeeds. The same gap leaves an admin-issued reset link usable after the user changes their own password (`accountRoutes.ts:98-111` does not revoke pending links).
**Fix:** Revoke pending links whenever the account's credentials change, and bind link purpose to account state:
```ts
// users.ts linkOidcIdentity — same statement batch / transaction
await sql`update studio.one_time_links set revoked_at = now()
          where user_id = ${userId} and used_at is null and revoked_at is null`;

// oneTimeLinks.ts consumeLink / inspectLink
if (link.purpose === 'invite' && user.status !== 'invited') throw new AccountError(404, 'LINK_INVALID', ACCOUNT_MESSAGES.LINK_INVALID);
```
Also call `revokePendingLinks(tx, user.id)` in the `/api/account/password` transaction. Add an OIDC test asserting that the invite link reports `invalid` after the first SSO sign-in.

### WR-A02: Per-account sign-in limiter reveals which accounts exist and lets anyone lock them out

**File:** `server/auth/authRoutes.ts:100-101`, `server/auth/loginLimiter.ts:279-283`
**Issue:** The account counter is kept only for emails that exist, and it is checked before the KDF. After 20 failures against an email, spread across three clients to stay under the per-client limit of 8, a real account answers `429 RATE_LIMITED` with `Retry-After`. An unknown email keeps answering `401 INVALID_CREDENTIALS` forever. That difference reveals which accounts exist, and the fast 429 is also a timing signal. The same counter blocks the legitimate owner even with the correct password, so a known admin email can be locked out on a schedule.
**Fix:** Return the generic 401, with the KDF still run, when only the account counter trips; reserve 429 for the per-client limit. Also keep a counter for unknown emails, keyed by `hashToken(normalizedEmail)` so it is bounded, so both cases behave alike:
```ts
const accountKey = user?.id ?? `unknown:${hashToken(email ?? '')}`;
const verdict = loginLimiter.check(clientKey, accountKey);
if (verdict.blocked && verdict.scope === 'client') throw rateLimited(verdict);
if (verdict.blocked /* account scope */) { await verifyPassword(password, null); throw invalidCredentials(); }
```
Consider letting a correct password through a per-account block when it comes from a client with no recent failures, so a remote attacker cannot lock out the owner.

### WR-A03: `purgeEndedSessions` deletes live sessions when `SESSION_IDLE_DAYS` exceeds 30

**File:** `server/auth/sessions.ts:233-241`, `server.ts:104`
**Issue:** The hourly purge runs with the default `olderThanDays = 30` and deletes any session with `last_seen_at < now() - 30 days`, whether or not it is revoked. `sessionLifetimes()` accepts `SESSION_IDLE_DAYS` up to 365 (D-18: "configurable by environment variables"). A deployment that sets 60 days still signs users out after 30 idle days. The row is deleted rather than revoked, so the next request sees `unknown` rather than `expired`, and the audit loses the session.
**Fix:** Only purge rows that are already ended, using the configured lifetimes:
```ts
export async function purgeEndedSessions(sql: Db, retainDays = 30): Promise<number> {
  const { idleMs, absoluteMs } = sessionLifetimes();
  return (await sql`
    delete from studio.sessions s
    where (s.revoked_at < now() - make_interval(days => ${retainDays})
        or (s.revoked_at is null and (s.last_seen_at < now() - make_interval(secs => ${idleMs / 1000} + ${retainDays} * 86400)
                                   or s.created_at   < now() - make_interval(secs => ${absoluteMs / 1000} + ${retainDays} * 86400))))
      and not exists (select 1 from studio.oidc_handshakes h where h.session_id = s.id)
    returning s.id`).length;
}
```
Add a test with `SESSION_IDLE_DAYS=60` and a session last seen 40 days ago; it must survive the purge.

### WR-A04: Production refusal for an active dev-seeded admin recommends a command that is guaranteed to fail

**File:** `server/auth/startupGuards.ts:82-88`, `server/operatorCli.ts:94-109`, `server/auth/users.ts:134-137`
**Issue:** When a dev-seeded admin is active, production refuses to start and tells the operator to run `npm run user:disable -- <email>`. If that dev admin is the only active admin, which is the normal state of a database first served in development or restored from a dev backup, `operatorDisableUser` → `disableUser` → `assertNotLastAdmin` throws `LAST_ADMIN`. The operator cannot activate a replacement admin either: `user:create --admin` produces an *invited* admin, which does not count as active, and the server that would accept the invite refuses to start. The documented recovery path deadlocks.
**Fix:** Let the operator path bypass the last-admin guard when a usable replacement exists. One option is an operator-only `allowLastAdmin` flag that accepts an invited admin with a live link (the `hasUsableAdmin` semantics). Another is a refusal message that gives the working sequence:
```ts
// operatorDisableUser
const res = await disableUser(sql, user.id, { operator: true, onCommit: … });
// disableUser: if (opts.operator) require hasUsableAdminExcluding(tx, target.id) instead of countActiveAdmins > 1
```
Then update the `startupGuards` message to say "create the real admin first (`user:create --admin …`), then `user:disable` the dev account", and add an operatorCli test for exactly this sequence.

### WR-A05: Key rotation deletes the only copy of the new key on ambiguous failures and never fsyncs it

**File:** `scripts/settings-rotate-key.ts:118-119`, `scripts/settings-rotate-key.ts:136-137`
**Issue:** The new key file is written with `writeFileSync` (no `fsync` of the file or its directory), despite the comment that it "must be durable before the database commits". In the `catch`, any error after `keyFileWritten = true` removes the file. A connection loss or timeout while `COMMIT` is in flight leaves the client unsure whether the transaction committed. If it did commit, every stored credential is now encrypted under a key the script has just deleted. That is permanent data loss (D-22), and it violates the "never destroy data" rule.
**Fix:** fsync before the database step, and on error delete the file only when you can prove the database still uses the old key:
```ts
const fd = fs.openSync(outPath, 'wx', 0o600);
fs.writeSync(fd, `STUDIO_SETTINGS_KEY=${newKey.toString('hex')}\n`); fs.fsyncSync(fd); fs.closeSync(fd);
const dirFd = fs.openSync(path.dirname(outPath), 'r'); fs.fsyncSync(dirFd); fs.closeSync(dirFd);
…
} catch (err) {
  let stillOld = false;
  try { stillOld = await allCredentialsDecryptWith(freshSql, oldKey); } catch { /* unknown */ }
  if (keyFileWritten && outPath && stillOld) fs.rmSync(outPath, { force: true });
  else if (keyFileWritten) console.error(`Kept ${outPath}: the database may already use the new key. Verify before deleting it.`);
}
```
`settingsKey.test.ts` "rolls back and removes the new key file" stays valid for the pre-commit decrypt-failure case.

### WR-A06: Append-only test cannot detect a missing UPDATE/DELETE revocation

**File:** `server/db/auditAppendOnly.test.ts:33-34`
**Issue:** The test checks that UPDATE and DELETE fail with SQLSTATE `42501`. The 0003 trigger (`0003_identity_access.sql:101-107`) raises the same `42501` for any role that holds the privilege, so both assertions pass even if `restrictAuditAppendOnly` were removed or broken. Only the TRUNCATE assertion actually tests the grants. D-20 says append-only is "enforced by permissions", so the permission half has no real test.
**Fix:** Assert the privileges directly, or check the error message:
```ts
const [p] = await db.sql<{ u: boolean; d: boolean; t: boolean; i: boolean; s: boolean }[]>`
  select has_table_privilege(${role}, 'studio.audit_events', 'UPDATE')   as u,
         has_table_privilege(${role}, 'studio.audit_events', 'DELETE')   as d,
         has_table_privilege(${role}, 'studio.audit_events', 'TRUNCATE') as t,
         has_table_privilege(${role}, 'studio.audit_events', 'INSERT')   as i,
         has_table_privilege(${role}, 'studio.audit_events', 'SELECT')   as s`;
assert.deepEqual(p, { u: false, d: false, t: false, i: true, s: true });
// and/or: assert.rejects(..., (e) => e.code === '42501' && /permission denied/.test(e.message))
```

## Info

### IN-A01: Audit trigger does not cover TRUNCATE

**File:** `server/db/migrations/0003_identity_access.sql:106-107`
**Issue:** The defence-in-depth trigger is `before update or delete … for each row`; row triggers do not fire on TRUNCATE, so the owner/migration role can still `truncate studio.audit_events` with no error. Migrations are forward-only, so fix it in a new migration rather than by editing 0003.
**Fix:** In a 0004 migration: `create trigger audit_events_no_truncate before truncate on studio.audit_events for each statement execute function studio.audit_events_append_only();`

### IN-A02: Audit/user filters return 500 instead of 400 on some malformed input

**File:** `server/auth/audit.ts:103-105`, `server/auth/audit.ts:151-152`, `server/auth/users.ts:63`, `server/auth/accountRoutes.ts:13`
**Issue:**
- `AUDIT_ACTION_GROUPS[filter.group]` reads inherited properties, so `group=constructor` or `group=__proto__` returns a truthy non-group object, and `q(undefined)` then throws.
- `DATE_RE` accepts `2026-13-45`, which fails the `::date` cast.
- `CURSOR_RE` accepts 19-digit values above the bigint maximum.
- The loose `UUID_RE = /^[0-9a-f-]{36}$/` lets 36 hyphens reach a `uuid` comparison (22P02).

All of these give a generic 500. The routes are admin-only, so the impact is low.
**Fix:** Use `Object.hasOwn(AUDIT_ACTION_GROUPS, filter.group)`, validate the date with `Date.parse` plus a round-trip check, cap the cursor with `BigInt(x) <= 9223372036854775807n`, and use the strict UUID regex already in `sessions.ts:38`.

### IN-A03: OIDC links already-active password accounts by email; the IdP's email-verification policy becomes the trust boundary

**File:** `server/auth/oidcRoutes.ts:178-186`, `server/auth/oidc.ts:145`
**Issue:**
- The first SSO sign-in links any non-disabled account, including active admins with passwords, when `email_verified` is true and the NFKC-folded email matches. D-03 allows this, but in Authentik `email_verified` comes from a property mapping that some versions hard-code to true.
- If users can edit their own email in Authentik, any Authentik user can claim a studio admin account.
- NFKC folding of the IdP email (for example fullwidth characters) widens the set of emails that match.
**Fix:** Document in the HANDOFF rollout runbook that the Authentik application must use a verified-email mapping, with self-service email change off. Consider limiting auto-linking to `status = 'invited'` accounts, and require an explicit admin "link SSO" action for already-active accounts.

### IN-A04: Unauthenticated resource amplification on sign-in paths

**File:** `server/auth/oidcRoutes.ts:117-120`, `server/auth/passwords.ts:16-21`
**Issue:**
- `GET /api/auth/oidc/start?purpose=signin` inserts a handshake row per request with no limiter; rows live 10 min.
- Each scrypt derivation (N=2^17, r=8) uses about 128 MiB on the 4-thread libuv pool, which is shared with fs and dns. Rotating /64s bypasses the per-client sign-in limit, so these requests can stall file I/O server-wide.
**Fix:** Apply the per-client `linkLimiter`-style counter to `oidc/start`. Cap concurrent KDF runs, for example with a semaphore of 2, and answer 429 when the queue is full.

### IN-A05: A successful sign-in clears the per-client failure counter

**File:** `server/auth/authRoutes.ts:133`, `server/auth/loginLimiter.ts:313-315`
**Issue:** An attacker with any valid account can alternate 7 guesses against other accounts with one successful own sign-in. That resets the per-client counter indefinitely, leaving only the per-account cap of 20 per 15 minutes on password spraying.
**Fix:** Decrement rather than delete the counter, or only clear it when the success is for the same account that accumulated the failures.

### IN-A06: Wrong error code for an invalid MCP token name; token cap is check-then-insert

**File:** `server/auth/mcpTokens.ts:32`, `server/auth/mcpTokens.ts:34-38`, `server/auth/accountRoutes.ts:184`
**Issue:** A blank or too-long name returns `code: 'DUPLICATE_TOKEN_NAME'` with the "Give the token a name" message, so a client keyed on `code` shows the wrong guidance. Separately, the 20-token cap is a separate `count(*)` before the insert, so concurrent creates can exceed it.
**Fix:** Add a `TOKEN_NAME_REQUIRED` code. Enforce the cap inside the transaction after `select … for update` on the user row, or with `pg_advisory_xact_lock(hashtext(user_id))`.

### IN-A07: Operator CLI does not show which database it is about to change

**File:** `server/operatorCli.ts:15-19`, `server/operatorCli.ts:22`, `scripts/user-admin.ts:1`
**Issue:** `dotenv/config` loads `.env` from the current directory, and `openOperatorSql` silently falls back to the runtime `DATABASE_URL`. Run from the wrong checkout, `user:create --admin` or `user:reset --promote-admin` changes a different database without any sign. The link origin also defaults to `http://localhost:3000` when `STUDIO_ORIGIN` is only set in the systemd drop-in, so the printed link does not work for the invitee.
**Fix:** Before any mutating command, print `Target: <host>:<port>/<database> as <role>` (no password) and which variable supplied the URL. In production (`NODE_ENV=production`) or when `STUDIO_ORIGIN` is unset, require `--origin`.

### IN-A08: Audit rows carry an inaccurate method and omit the client address

**File:** `server/auth/authRoutes.ts:172`, `server/auth/oidcRoutes.ts:186-199`
**Issue:**
- Sign-out is always audited with `method: 'password'`, even for OIDC or link sessions.
- OIDC `user.oidc_linked` and `auth.sign_in` success and failure rows omit `clientAddress`, unlike every other sign-in row.
**Fix:** Pass `method: 'session'` for sign-out, or map from `sessions.method`. Add `clientAddress: limiterClientKey(req.ip)` to the OIDC audit calls.

### IN-A09: Recovery paths leave MCP tokens active

**File:** `server/auth/adminUserRoutes.ts:225-230`, `server/operatorCli.ts:78`, `server/auth/authRoutes.ts:224`
**Issue:** Admin reset, operator `user:reset` and reset-link acceptance revoke sessions but not personal MCP tokens. If the reset is a response to a suspected compromise, tokens the attacker minted keep working. D-06 asks only for session revocation, so this is a hardening gap rather than a deviation.
**Fix:** Add an optional "also revoke MCP tokens" flag (`revokeUserMcpTokens(tx, id, 'admin' | 'operator')`) to admin reset and `user:reset`, and default it to on for the operator recovery path.

### IN-A10: Admin `reset` on a disabled user returns a link that can never work

**File:** `server/auth/adminUserRoutes.ts:220-232`
**Issue:** `consumeLink` refuses disabled users, yet `/api/admin/users/:id/reset` issues and audits a reset link for them. The admin copies a dead link.
**Fix:** Return 409 with "Re-enable the account first" when `target.status === 'disabled'`, or re-enable it in the same transaction as the operator path does.

---

_Reviewed: 2026-12-17T18:01:39Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
