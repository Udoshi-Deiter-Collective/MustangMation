---
phase: 03
slug: identity-secrets-access-control
status: verified
threats_total: 122
threats_closed: 122
threats_open: 0
asvs_level: 1
created: 2026-12-17
---

# Phase 3 — Security (Identity, Secrets & Access Control)

> Per-phase security contract: threat register, accepted risks, and audit trail.
> Verified against branch feature/phase-03-identity-access @ da865d6. `npm test` re-run during audit: 629/629 pass (scratch DBs only).

---

## Trust Boundaries

| Boundary | Description | Data Crossing |
|----------|-------------|---------------|
| Browser to API | Cookie-session (HttpOnly, SameSite=Strict) with X-Studio-Request + Origin CSRF check | credentials, one-time link tokens, session cookie |
| MCP client to /api/mcp and mcp-stdio | Bearer personal tokens (hashed) or legacy shared token (Service identity) | tool calls, editorial content |
| Studio to Authentik (OIDC) | Authorization code + PKCE S256, ID token via JWKS | identity claims, client secret |
| Studio to PostgreSQL | Runtime role (no DDL, audit append-only) vs owner/migrator | all persisted state, encrypted provider credentials |
| Operator CLI / backup | Owner-URL CLI (user:*, settings:rotate-key, backup:*) | setup links, keys, DB dumps |
| Host filesystem | DATA_DIR, external STUDIO_SETTINGS_KEY, backup dir | key material, archives |

---

## Threat Register

| Threat ID | Category | Component | Disposition | Mitigation / Evidence | Status |
|-----------|----------|-----------|-------------|-----------------------|--------|
| T-03-01-01 | Tampering | studio.audit_events | mitigate | server/db/migrate.ts:106 restrictAuditAppendOnly (called :163 each run); 0004_audit_no_truncate.sql statement trigger; deploy/postgres/provision.sql:87; auditAppendOnly.test.ts | closed |
| T-03-01-02 | Repudiation | audit trail | mitigate | auditAppendOnly.test.ts + db-provision-rehearsal.ts (CI/rehearsal) | closed |
| T-03-01-03 | Elevation of privilege | default privileges re-granting DML on new tables | mitigate | server/db/migrate.ts:163 runs restriction after pending migrations in same run; migrate.test.ts | closed |
| T-03-01-04 | Information disclosure | sessions/links/tokens tables | mitigate | 0003_identity_access.sql:29,45,60 token_hash ~ ^[a-f0-9]{64}$ checks; no plaintext column | closed |
| T-03-01-05 | Spoofing | duplicate accounts by email case | mitigate | 0003_identity_access.sql:5 email = lower(email), :22 users_email_key, :23 users_oidc_key (issuer,subject) | closed |
| T-03-01-06 | Denial of service | rehearsal touching real databases on beastmode | mitigate | scripts/db-provision-rehearsal.ts:23,73-75 regex-validated mustangmation_test_*/mm_rehearse_* names; server/db/testDb.ts TEST_DB_NAME_RE guard | closed |
| T-03-02-01 | Information disclosure | idempotency replay across users | mitigate | server/idempotency.ts:69-71,150,283 scope keyed by idempotencyOwner() (userId); 0002_idempotency_owner.sql; idempotency.test.ts | closed |
| T-03-02-02 | Repudiation | request logs | mitigate | server/requestContext.ts:9,42,92 userId+user on log lines; no email field | closed |
| T-03-02-03 | Tampering | npm supply chain (jose) | accept | ACCEPT: jose zero-dependency, lockfile-pinned (package-lock.json), npm ci in CI | closed |
| T-03-02-04 | Information disclosure | secrets in VITE_* | mitigate | .env.example:68 server-only OIDC vars; no VITE_ auth vars in src/ (grep) | closed |
| T-03-02-05 | Elevation of privilege | role semantics drift | mitigate | server/auth/context.ts:23 roleAllows single truth table; routePolicy.test.ts | closed |
| T-03-03-01 | Information disclosure | password storage | mitigate | server/auth/passwords.ts:17 LN=17 (N=2^17), r=8,p=1, 16-byte salt; passwords.test.ts | closed |
| T-03-03-02 | Information disclosure | account enumeration via timing | mitigate | server/auth/passwords.ts:114-119 dummy derivation; authRoutes.ts:111 | closed |
| T-03-03-03 | Denial of service | huge password input to KDF | mitigate | passwords.ts:15 PASSWORD_MAX_LENGTH=256, :51 check, :107 ln<=20 bound | closed |
| T-03-03-04 | Spoofing | weak passwords | mitigate | passwords.ts:13 MIN 12, common list server/auth/common-passwords.txt, local-part check; passwords.test.ts | closed |
| T-03-03-05 | Spoofing | token guessing | mitigate | server/auth/tokens.ts:7-11 randomBytes(32); hashToken SHA-256; safeEqualHex :19 | closed |
| T-03-03-06 | Tampering | downloaded password list | mitigate | server/auth/common-passwords.txt is plain data loaded as a Set (passwords.ts:33), never executed | closed |
| T-03-04-01 | Elevation of privilege | last-admin removal race | mitigate | server/auth/users.ts:128 pg_advisory_xact_lock(USERS_LOCK) in tx; db/concurrency.test.ts, users.test.ts | closed |
| T-03-04-02 | Spoofing | invite/reset link replay | mitigate | server/auth/oneTimeLinks.ts:63 select ... for update, used_at, revokePendingLinks :26; oneTimeLinks.test.ts | closed |
| T-03-04-03 | Information disclosure | link tokens at rest | mitigate | oneTimeLinks.ts token_hash only (0003:52 unique hash); plaintext returned once (:34) | closed |
| T-03-04-04 | Information disclosure | secret values in audit | mitigate | server/auth/audit.ts:44-69 SECRET_KEY_RE denylist + 200-char cap; audit.test.ts | closed |
| T-03-04-05 | Tampering | SQL injection via search/filter | mitigate | users.ts:241-252 escaped ilike with bound params; postgres.js tagged templates | closed |
| T-03-04-06 | Repudiation | lost audit on failure | mitigate | audit.ts:61 recordAudit throws (fail closed); :83 best-effort variant logs | closed |
| T-03-04-07 | Denial of service | disabled user keeps tokens | mitigate | users.ts:171-175 disable revokes sessions, mcp_tokens, links in one tx | closed |
| T-03-05-01 | Spoofing | session theft from DB dump/backup | mitigate | sessions SHA-256 digest (0003:29); tokens.ts:7; backupArchive.ts:12 excludes studio.sessions | closed |
| T-03-05-02 | Spoofing | session fixation | mitigate | sessions.ts createSession mints randomBytes token; authRoutes sign-in revokes presented session; authRoutes.test.ts | closed |
| T-03-05-03 | Tampering / Info disclosure | cookie theft via JS/CSRF | mitigate | sessions.ts:254 httpOnly, sameSite strict, secure via STUDIO_SECURE_COOKIES | closed |
| T-03-05-04 | Elevation of privilege | stale role/disabled user | mitigate | sessions.ts resolve reads users role/status each request (no cache); sessionRestart.test.ts | closed |
| T-03-05-05 | Information disclosure | IDOR on session/token ids | mitigate | sessions.ts user_id-constrained revoke/list; sessions.test.ts | closed |
| T-03-05-06 | Denial of service | write amplification on every request | mitigate | sessions.ts:12 SESSION_TOUCH_MS = 5 min throttle | closed |
| T-03-05-07 | Spoofing | MCP token brute force | mitigate | mcpTokens.ts:103 safeEqualHex on hash lookup; inactive owner/token -> null; mcpTokens.test.ts | closed |
| T-03-06-01 | Information disclosure | one-time token in browser history/screenshots | mitigate | src/components/OneTimeLinkPage.tsx:63, StudioLogin.tsx:89, App.tsx:121 history.replaceState; token in POST body | closed |
| T-03-06-02 | Information disclosure | account enumeration via UI copy | mitigate | authRoutes.ts generic 401; authClient.test.ts copy tests | closed |
| T-03-06-03 | Tampering | injected `?sso=` / `email=` values | mitigate | src/utils/authApi.ts parseSsoResult whitelist; authClient.test.ts | closed |
| T-03-06-04 | Spoofing | open redirect via returnTo | mitigate | src/utils/authApi.ts:39 same-origin only (no //); server parseReturnTo oidcRoutes.ts:139 | closed |
| T-03-06-05 | Elevation of privilege | hidden UI trusted as authorization | accept | ACCEPT: UI hiding cosmetic; server ROUTE_POLICY authoritative (routePolicy.ts, routePolicyCoverage.test.ts) | closed |
| T-03-06-06 | Information disclosure | secrets in bundle | mitigate | no VITE_* anywhere in src/ or .env.example secrets; e2e/sec04-assets.spec.ts bundle canary | closed |
| T-03-07-01 | Spoofing | brute force / credential stuffing | mitigate | authRoutes.ts:33 createLoginLimiter perClient 8 / perAccount 20, 429+Retry-After; clientKey.ts /64 grouping; loginLimiter.test.ts | closed |
| T-03-07-02 | Information disclosure | account enumeration | mitigate | authRoutes.ts:111 identical failure + dummy verifyPassword; authRoutes.test.ts | closed |
| T-03-07-03 | Spoofing | session fixation | mitigate | authRoutes.ts sign-in mints new session, revokes presented one (action auth.sign_in :119) | closed |
| T-03-07-04 | Tampering | CSRF on login/logout/accept | mitigate | registerRoutes.ts:74 sameOriginMutation on /api (bearer /api/mcp exempt); sessions.ts:254 SameSite=Strict | closed |
| T-03-07-05 | Spoofing | invite/reset link replay | mitigate | oneTimeLinks.ts:63 FOR UPDATE inside tx; link-failure limiter; authRoutes.test.ts | closed |
| T-03-07-06 | Elevation of privilege | revoked/disabled/demoted user keeps access | mitigate | sessions.ts per-request DB resolve; requireRole fresh role; authRoutes/adminUserRoutes tests | closed |
| T-03-07-07 | Information disclosure | password/email typos in logs or audit | mitigate | logger/requestContext never log bodies; authRoutes tests grep logs | closed |
| T-03-07-08 | Denial of service | DB outage locks out health checks | mitigate | authRoutes/sessionMiddleware defer storage errors; serverResilience.test.ts | closed |
| T-03-07-09 | Denial of service | huge password bodies | mitigate | authRoutes.ts:32 MAX_LOGIN_PASSWORD=1024; passwords.ts:51 max 256 | closed |
| T-03-08-01 | Information disclosure / Tampering | IDOR on sessions/tokens | mitigate | accountRoutes.ts user_id-constrained revoke/list; accountRoutes.test.ts | closed |
| T-03-08-02 | Elevation of privilege | editor calling admin user routes | mitigate | routePolicy.ts admin entries; routePolicyCoverage.test.ts; adminUserRoutes.test.ts | closed |
| T-03-08-03 | Elevation of privilege | last admin removed / self-disable | mitigate | users.ts:128 advisory lock LAST_ADMIN guard; SELF_ACTION; adminUserRoutes.test.ts | closed |
| T-03-08-04 | Spoofing | password change by session thief | mitigate | accountRoutes.ts:15 WRONG_PASSWORD_LIMIT=8; revokes other sessions on change (:99); accountRoutes.test.ts | closed |
| T-03-08-05 | Spoofing | link URL built from attacker Host header | mitigate | adminUserRoutes.ts:29-33 STUDIO_ORIGIN preferred; Host check in server.ts; HANDOFF.md | closed |
| T-03-08-06 | Information disclosure | link/token secrets in logs or audit | mitigate | secrets only in no-store response; audit.ts:44 validator rejects token keys | closed |
| T-03-08-07 | Repudiation | admin action without audit | mitigate | adminUserRoutes.ts recordAudit inside same tx; failure-rollback test | closed |
| T-03-09-01 | Spoofing | login CSRF / state injection | mitigate | oidcRoutes.ts:161 state cookie vs query via safeEqualStr; handshake keyed by hashToken(state) :142 | closed |
| T-03-09-02 | Spoofing | code interception / replay | mitigate | oidc.ts:93 code_challenge (S256); oidcRoutes.ts:172 delete ... where state_hash returning (single use, expires_at); oidc.test.ts | closed |
| T-03-09-03 | Spoofing | ID-token forgery/replay | mitigate | oidc.ts:~129-141 jwtVerify issuer, audience, maxTokenAge 15m, nonce check, azp check | closed |
| T-03-09-04 | Elevation of privilege | SSO self-provisioning / account takeover by unverified email | mitigate | oidcRoutes.ts:201 email_unverified refusal; oidc.ts:151 email_verified === true; not_invited (:30); bind iss+sub (users_oidc_key) | closed |
| T-03-09-05 | Spoofing | stale SSO session used for reveal | mitigate | oidc.ts:97-98 prompt=login max_age=0; :141-142 auth_time >= minAuthTimeSec; adminAuth.ts:312 consumeReauth single-use | closed |
| T-03-09-06 | Tampering | open redirect via returnTo | mitigate | oidcRoutes.ts:139 parseReturnTo allowlist; redirects to same-origin / only | closed |
| T-03-09-07 | Information disclosure | secrets in logs/audit | mitigate | client secret only in Authorization header; oidc.test.ts log/audit greps | closed |
| T-03-09-08 | Denial of service | slow/unavailable IdP | mitigate | oidc.ts:8,67,71 10 s timeouts; oidcRoutes.ts:119,129 redirect ?sso=failed | closed |
| T-03-10-01 | Information disclosure | key on the data volume / in backups | mitigate | adminSettings.ts:76-94 production requires env key, refuses key file on volume; adminSettings tests | closed |
| T-03-10-02 | Tampering | partial rotation (some credentials on old key) | mitigate | scripts/settings-rotate-key.ts single tx; :116-179 safeToDeleteNewKey only when DB proven old-key | closed |
| T-03-10-03 | Denial of service | lost new key after commit | mitigate | settings-rotate-key.ts:101 openSync wx 0600, written before commit (:152) | closed |
| T-03-10-04 | Information disclosure | key in stdout/logs/audit | mitigate | settings-rotate-key.ts:7 settingsKeyFingerprint only; tests assert no key hex | closed |
| T-03-10-05 | Tampering | concurrent writes during rotation | mitigate | settings-rotate-key.ts:131 pg_stat_activity check, --allow-running override; row locks | closed |
| T-03-10-06 | Repudiation | unaudited credential change | mitigate | adminSettingsStore.ts:129-142 onCommit hook inside tx | closed |
| T-03-10-07 | Tampering | shell injection via paths | mitigate | no child_process/shell in scripts/settings-rotate-key.ts; fs APIs only | closed |
| T-03-11-01 | Spoofing | default credentials in production | mitigate | startupGuards.ts:13-14 refuses STUDIO_ADMIN_*; productionBoot.test.ts; startupGuards.test.ts | closed |
| T-03-11-02 | Denial of service | locked out with no admin | mitigate | scripts/user-admin.ts user:reset --promote-admin; productionBoot.test.ts AUTH-07 | closed |
| T-03-11-03 | Repudiation | unaudited recovery | mitigate | server/operatorCli.ts:13 OPERATOR actor, method cli, audit in same tx | closed |
| T-03-11-04 | Information disclosure | setup link exposure | accept | ACCEPT: setup link printed once to operator terminal (D-05); single-use, expiring, hash-stored | closed |
| T-03-11-05 | Tampering | shell injection via CLI args | mitigate | scripts/user-admin.ts:2,38 parseArgs; no shell; parameterized SQL | closed |
| T-03-11-06 | Spoofing | partial OIDC config silently disabling checks | mitigate | oidc.ts:5,20 OidcEnvState partial -> startup refuses (startupGuards.ts) | closed |
| T-03-12-01 | Elevation of privilege | editor → admin routes | mitigate | routePolicy.ts ROUTE_POLICY, unlisted /api/admin default admin; routePolicyCoverage.test.ts | closed |
| T-03-12-02 | Elevation of privilege | MCP token scope | mitigate | mcpServer.ts:427 MCP_TOOL_ROLES; mcpAuth.ts service principal editor only; mcpAuth.test.ts | closed |
| T-03-12-03 | Spoofing | MCP bearer timing attack | mitigate | mcpTokens.ts:103 safeEqualHex; mcpAuth.ts:1,17 timingSafeEqual on digests | closed |
| T-03-12-04 | Elevation of privilege | revoked token still usable over stdio | mitigate | mcpServer.ts:702-708 resolveIdentity per call; mcpStdio.test.ts | closed |
| T-03-12-05 | Repudiation | unattributed MCP actions | mitigate | mcpServer.ts:739 mcp.tool_called audit with user context | closed |
| T-03-12-06 | Information disclosure | tool arguments/secrets in audit | mitigate | mcpServer.ts:736 audit tool name and outcome only (arguments never audited) | closed |
| T-03-12-07 | Denial of service | MCP bearer brute force | accept | ACCEPT: 256-bit tokens; rate limiting MCP out of scope | closed |
| T-03-13-01 | Information disclosure | MCP secret persistence in the browser | mitigate | MCP secret in component state only (e2e/account-tokens.spec.ts); no storage/URL | closed |
| T-03-13-02 | Repudiation / DoS | accidental dismissal losing a secret | mitigate | modal inert on Esc/scrim while secret shown; e2e/account-tokens.spec.ts | closed |
| T-03-13-03 | Elevation of privilege | editor using hidden admin controls | accept | ACCEPT: UI hiding cosmetic; server policy enforces | closed |
| T-03-13-04 | Tampering | duplicate token creation on retry | mitigate | createToken sends idempotency key (src api client); idempotency.ts owner scope | closed |
| T-03-13-05 | Information disclosure | session list privacy | mitigate | no IP/location in session list UI per UI-SPEC | closed |
| T-03-14-01 | Information disclosure | one-time links in the browser | mitigate | one-time links held in modal state only; cleared on close | closed |
| T-03-14-02 | Elevation of privilege | editor-mode Admin calling admin endpoints | mitigate | admin client skips /api/admin in editor mode; server policy authoritative; e2e/roles.spec.ts | closed |
| T-03-14-03 | Spoofing | forged `?reauth=ok` | mitigate | UI sends {reauth:true} only; adminAuth.ts:312 server consumeReauth marker | closed |
| T-03-14-04 | Information disclosure | audit rendering | mitigate | audit rows value-free by construction (audit.ts:44-69); rendered as text | closed |
| T-03-14-05 | Tampering | accidental destructive actions | mitigate | alertdialogs with Cancel focus; last-admin/self guards mirror server 409s | closed |
| T-03-15-01 | Elevation of privilege | unlisted or mis-ordered routes | mitigate | registerRoutes.ts installApi order; routePolicyCoverage.test.ts two-way coverage | closed |
| T-03-15-02 | Tampering | CSRF on cookie-authenticated mutations | mitigate | registerRoutes.ts:74 sameOriginMutation; SameSite=Strict | closed |
| T-03-15-03 | Information disclosure | credential values leaking via audit/logs/responses | mitigate | sec04Leak.test.ts; audit carries id/label only; reveal audit before value (adminAuth.ts) | closed |
| T-03-15-04 | Spoofing | reveal by session thief | mitigate | adminAuth.ts:300-335 password re-entry rate limited (revealLimiter) or single-use reauth | closed |
| T-03-15-05 | Repudiation | unaudited import/credential change | mitigate | audit inside tx for credential save/remove/import; reveal fail-closed | closed |
| T-03-15-06 | Spoofing | default credentials / dev gate in production | mitigate | startupGuards.ts boot refusals; STUDIO_DEV_PROXY_AUTH only referenced in tests (dev gate escape deleted) | closed |
| T-03-15-07 | Denial of service | expired session rows growing forever | mitigate | server.ts:104 hourly purgeEndedSessions | closed |
| T-03-15-08 | Denial of service | auth DB outage takes health down | mitigate | authenticate defers storage errors; serverResilience.test.ts | closed |
| T-03-16-01 | Spoofing / Repudiation | cross-user outbox replay | mitigate | src/utils/namespacedStorage.ts per-user namespace; adopt-by-admin only; tests | closed |
| T-03-16-02 | Information disclosure | another user's unsent drafts visible | mitigate | namespaced keys isolated; viewState.ts:13 | closed |
| T-03-16-03 | Elevation of privilege | hidden controls only cosmetic | accept | ACCEPT: server policy authoritative; UI hides dead controls | closed |
| T-03-16-04 | Tampering | crafted `?reauth=ok` | mitigate | App.tsx / authApi allowlist of reauth values; server marker required | closed |
| T-03-17-01 | Information disclosure | settings key inside backups | mitigate | backupArchive.ts:13 EXCLUDED_DATA_PATHS admin-settings.key, .admin-key-*; manifest HMAC fingerprint only; backupRestore.test.ts | closed |
| T-03-17-02 | Information disclosure | session/OIDC bearer material in backups | mitigate | backupArchive.ts:12 EXCLUDED_TABLE_DATA sessions, oidc_handshakes, idempotency_keys | closed |
| T-03-17-03 | Information disclosure | DB password on argv / in errors | mitigate | pgTools.ts:63 PGPASSWORD env, :79 redact, execFile no shell; spawn-recording test seam | closed |
| T-03-17-04 | Tampering | modified archive restored | mitigate | backupArchive.ts:240,254 sha256 verified before DB/FS writes; backupRestore.test.ts tamper tests | closed |
| T-03-17-05 | Tampering | restore over live data | mitigate | backupArchive.ts:316 empty-dir requirement; :361 --single-transaction --exit-on-error | closed |
| T-03-17-06 | Elevation of privilege | restored tables lose append-only/bookkeeping restrictions | mitigate | backupArchive.ts:370 runMigrations after restore; test proves audit UPDATE fails for app role | closed |
| T-03-17-07 | Tampering | symlink escape from DATA_DIR during copy | mitigate | backupArchive.ts:191-195 lstat filter skips symlinks; :66-74 restore rejects symlink/hardlink entries | closed |
| T-03-17-08 | Denial of service | version-skewed pg_dump | mitigate | pgTools.ts:105 assertPgToolVersion (backupArchive.ts:166,325); CI pins client 17 | closed |
| T-03-18-01 | Information disclosure | e2e passwords/keys in CI output | mitigate | e2e/support/studio.ts + scripts/e2e-db.ts random per-run values; traces only on failure | closed |
| T-03-18-02 | Tampering | e2e touching non-test databases | mitigate | scripts/e2e-db.ts:9 mustangmation_e2e_* guard; e2e/global-teardown.ts drops DB | closed |
| T-03-18-03 | Information disclosure | SEC-04 regressions | mitigate | e2e/sec04-assets.spec.ts:30-47 canary over bundle and API responses | closed |
| T-03-18-04 | Elevation of privilege | role regressions | mitigate | e2e/roles.spec.ts editor UI + direct API denials | closed |
| T-03-19-01 | Tampering | tests touching production data on this host | mitigate | server/db/testDb.ts TEST_DB_NAME_RE guard; temp data dirs | closed |
| T-03-19-02 | Information disclosure | credential leakage regressions | mitigate | server/sec04Leak.test.ts canary sweep (responses, logs, audit, idempotency, MCP, export, backups) | closed |
| T-03-19-03 | Denial of service | lockout regressions | mitigate | server/productionBoot.test.ts lockout recovery via user:reset --promote-admin | closed |
| T-03-20-01 | Information disclosure | secrets in shell history / ps | mitigate | HANDOFF.md:373+ runbook: root-only files, EnvironmentFile drop-ins, no argv passwords (:292-296) | closed |
| T-03-20-02 | Tampering | accidental production change during this phase | mitigate | git diff shows repo-only edits; HANDOFF.md:375 documentation only (D-24) | closed |
| T-03-20-03 | Elevation of privilege | backup unit over-privileged | mitigate | deploy/systemd/mustangmation-backup.service:27-30 NoNewPrivileges, ProtectSystem=full, PrivateTmp, ReadWritePaths | closed |
| T-03-20-04 | Denial of service | lockout during rollout | mitigate | HANDOFF.md:299 rollback + CLI recovery; admin creation ordered before restart | closed |

*Status: open · closed*
*Disposition: mitigate (implementation required) · accept (documented risk) · transfer (third-party)*
*Transfer dispositions: none. Threats with no unit test cited were verified by code inspection.*

---

## Accepted Risks Log

| Risk ID | Threat Ref | Rationale | Accepted By | Date |
|---------|------------|-----------|-------------|------|
| AR-03-01 | T-03-02-03 | jose is zero-dependency, widely used, lockfile pinned, `npm ci` enforces the lock (03-02-PLAN) | Phase plan / operator | 2026-12-17 |
| AR-03-02 | T-03-06-05, T-03-13-03, T-03-16-03 | UI hiding is cosmetic; the server ROUTE_POLICY with coverage test is the authority (03-06/13/16-PLAN) | Phase plan | 2026-12-17 |
| AR-03-03 | T-03-11-04 | Setup link printed once to the operator's terminal (D-05); single-use, expiring, hash-stored | Phase plan (D-05) | 2026-12-17 |
| AR-03-04 | T-03-12-07 | MCP bearer brute force: 256-bit tokens, existing request limits apply; MCP rate limiting out of scope (03-12-PLAN) | Phase plan | 2026-12-17 |
| AR-03-05 | (design) | OIDC links already-active password accounts by verified email; IdP email-verification policy is the trust boundary (IN-A03, D-03; 03-REVIEW-FIX-S1.md:26) | Review decision | 2026-12-17 |
| AR-03-06 | (design) | Editors publish/spend without caps and the legacy shared MCP token maps to an editor-only Service identity until retired (D-13/D-15/D-16 in CONTEXT) | CONTEXT | 2026-12-17 |
| AR-03-07 | (scope) | No production rollout this phase (D-24); kylo-ren production still on pre-phase auth until the HANDOFF.md runbook is executed | CONTEXT D-24 | 2026-12-17 |

---

## Unregistered Flags

None (no `## Threat Flags` sections in any SUMMARY.md).

## Notes

- Human-only verification remains (03-VERIFICATION.md): live Authentik round trip, two-tab revoke check, kylo-ren rollout/restore drill. These are runtime confirmations, not missing mitigations.
- Informational: IN-C06 (audit date filter local time), IN-C09 (session lifetimes not shown in /api/account).

---

## Security Audit Trail

| Audit Date | Threats Total | Closed | Open | Run By |
|------------|---------------|--------|------|--------|
| 2026-12-17 (Security Audit 2026-12-17) | 122 | 122 | 0 | gsd-security-auditor |

---

## Sign-Off

- [x] All threats have a disposition (mitigate / accept / transfer)
- [x] Accepted risks documented in Accepted Risks Log
- [x] `threats_open: 0` confirmed
- [x] `status: verified` set in frontmatter

**Approval:** verified 2026-12-17
