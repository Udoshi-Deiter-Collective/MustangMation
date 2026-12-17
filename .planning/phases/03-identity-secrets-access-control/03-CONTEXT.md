# Phase 3: Identity, Secrets & Access Control - Context

**Gathered:** 2026-12-17
**Status:** Ready for planning

<domain>
## Phase Boundary

Replace the single environment-configured `admin/admin` login with invited, named accounts. In scope:

- Admin and editor roles, enforced on the server for every route and MCP tool.
- Sessions that survive restarts, expire, and can be revoked.
- An append-only audit trail for credential saves, removals and reveals.
- An operator CLI for the first admin and for lockout recovery.
- Optional Authentik OIDC sign-in, linked to invited accounts only.
- Per-user MCP tokens.
- `STUDIO_SETTINGS_KEY` held outside the data volume in production, with an operator rotation CLI.
- A documented backup and restore procedure (database + data directory, key kept separately), tested end to end.
- Tests proving that no path returns a credential value or another user's private data.

Requirements: AUTH-01..07, SEC-01..04.

Not in scope:
- TOTP / two-factor for local accounts (Authentik provides MFA for anyone who needs it).
- Per-user spend caps (cost controls belong with later phases).
- Email sending (invites are copyable links).
- The kylo-ren production rollout of this phase. The user chose "ship to main only": the runbook is written and the rollout is scheduled separately, so executors do not touch production.
</domain>

<decisions>
## Implementation Decisions

### Sign-in method
- **D-01:** **Local named accounts are the baseline.** Every deployment works with local accounts alone; recovery and tests depend on them.
- **D-02:** **Authentik OIDC is built in this phase as an additive, optional sign-in.** It is enabled only when the `OIDC_*` variables are set; otherwise the button does not appear and the routes are absent or refuse.
  - Follow the user's existing additive-OIDC pattern from MediCosts and COPE: authorization code + PKCE, server-side callback, state/nonce checks.
  - When OIDC is off, nothing about local sign-in changes.
- **D-03:** **SSO never creates access by itself.** A first Authentik sign-in must match an already invited account by **verified email** (`email_verified` true). No match → refused, with a clear message to ask an admin for an invite. Once linked, store the OIDC subject (`sub`) and match on it afterwards; email changes in Authentik do not re-link silently.
- **D-04:** **Retire the Apache Basic Auth gate after the rollout.**
  - Once named accounts and the default-login refusal are live, production no longer depends on `STUDIO_DEV_PROXY_AUTH`.
  - The server refuses default credentials outside local development, gate or no gate (AUTH-02). The dev-gate escape hatch that today allows `admin/admin` behind a proxy is removed for production.
  - The Apache change itself is part of the separately scheduled rollout (runbook step), not this phase's execution.

### Accounts & onboarding
- **D-05:** **The first admin is created by an operator CLI on the host**, e.g. `npm run user:create -- --admin <email> --name "<display name>"`. It prints a one-time setup link.
  - In production the server refuses to start while no active admin exists **and** no default login is configured. It names the CLI command in the refusal.
  - Outside local development, `STUDIO_ADMIN_USERNAME`/`STUDIO_ADMIN_PASSWORD` no longer grant access. Local development may keep a seeded dev admin for convenience, clearly labelled.
- **D-06:** **The same CLI is the AUTH-07 recovery path.** For example, `user:reset <email>` issues a fresh one-time setup link, re-enables the account if needed and revokes its sessions; `user:create --admin` covers "no admins left". Document it in HANDOFF.
  - The CLI connects with the owner or another privileged URL, passed inline the same way as `db:migrate`.
  - Its actions are written to the audit trail, with actor "operator CLI".
- **D-07:** **Admins onboard people with a one-time invite link.**
  - The admin enters name, email and role; the studio shows a link to copy and send. Default expiry is 72 h, configurable.
  - The invitee sets their own password, so the admin never knows it. An invited account can instead be activated by its first matching Authentik sign-in (D-03).
  - No email sending.
  - Admins can re-issue or revoke a pending invite. Password reset for an existing user uses the same one-time-link mechanism.
- **D-08:** **Password policy is length-first (NIST SP 800-63B style).**
  - Minimum 12 characters, no composition rules, no forced expiry.
  - Reject the most common passwords (a bundled list) and passwords containing the email local part.
  - Hash with a modern memory-hard KDF; the researcher picks argon2id vs scrypt, preferring Node built-ins if adequate.
  - Users can change their own password (current password required).
- **D-09:** **Email address is the sign-in identifier**, case-insensitively unique. Each account has a **display name**, shown in the UI, the request logs (replacing today's single "admin" session user) and the audit trail.
- **D-10:** **Accounts are disabled, never deleted** (no hard delete in the UI).
  - Disabling revokes all of the account's sessions and MCP tokens, effective on the next request (AUTH-04), and blocks sign-in.
  - Audit entries and authored records keep resolving to the person. Accounts can be re-enabled.
  - The last active admin cannot be disabled or demoted.
- **D-11:** **No TOTP / 2FA in Phase 3** (deferred).

### Editor vs admin powers
- **D-12:** **Two roles: `admin` and `editor`.** Enforcement is on the server for every route and MCP tool, by an explicit allow-list per route; default deny for anything unlisted under `/api/admin`. The UI hides what a role cannot do, but the server is the authority (AUTH-05).
- **D-13:** **Editors can do all production work**:
  - topics, scripts, storyboards and critic, TTS, renders, uploads, scene clips
  - publishing packages, and **publishing to platforms** (`/api/publish/*`)
  - editing pillars, the ban list, A/B hypotheses, the monetization profile and playbook rules (the user chose to keep editorial policy editable by editors)

  The playbook's human-approval and YouTube unlisted-first claim-check rules apply to everyone and are unchanged.
- **D-14:** **Admin-only:**
  - all of `/api/admin/*`: credentials (save, remove, reveal), provider/model routing, publishing configuration (accounts, tokens, page IDs), connectivity checks
  - user and invite management, and the audit-trail view
  - **workspace Import** (Phase 2 D-carryover)
  - **workspace Export.** The user chose admin-only, against the recommendation, so editors cannot download the full workspace.
  - **deleting render artifacts** (`DELETE /api/media/artifacts/:topicCode`)
- **D-15:** **Paid provider calls and renders are open to all editors with no caps in Phase 3.** Every paid call, render and publish is attributed to the acting user in logs; the existing idempotency already prevents duplicate charges.
- **D-16:** **MCP uses per-user personal tokens.**
  - Users create, name and revoke their own tokens in the studio. A token is shown once and stored hashed (constant-time comparison, per HANDOFF §6).
  - A token acts as its owner with the owner's role. Disabling the owner revokes their tokens.
  - MCP actions are attributed to the user in logs and the audit trail.
  - **Transition:** the shared `MCP_API_TOKEN` keeps working, mapped to a named built-in `service` identity with **editor** rights, until the operator retires it. A deprecation warning is logged at start while it is set.
  - Retiring it is a rollout runbook step.
- **D-17:** **Per-user view state.**
  - Phase 2's per-browser `activeTopicId`/`activeStage` becomes a per-user preference now that accounts exist (Phase 2 D-15 carry-over).
  - localStorage may still act as an instant cache.

### Sessions, key & backup operations
- **D-18:** **Sessions live in PostgreSQL** (token stored hashed, as today) and survive restarts (AUTH-03).
  - Defaults: **30-day idle and 90-day absolute lifetime** (user's choice), both configurable by environment variables.
  - Multiple devices are allowed; each device is its own session. Users can see and sign out their own sessions; admins can revoke all of a user's sessions (AUTH-04), effective on the next request.
  - Idle-expiry bookkeeping must not write to the database on every request (throttle last-seen updates).
- **D-19:** **Step-up authentication stays limited to credential reveal, as today.**
  - Reveal requires re-entering the password. For an SSO-only admin, the equivalent is a forced Authentik re-authentication (`max_age` / `prompt=login`), within the reveal flow.
  - No other admin action requires recent auth (the user's choice, against the recommendation).
- **D-20:** **Audit trail (AUTH-06) is append-only in PostgreSQL.**
  - It records credential save, remove and reveal with user, time, credential name and correlation ID, **never the value**.
  - Also audited: sign-in successes and failures, user/role/invite changes, session and token revocations, Import, key rotation and CLI recovery actions.
  - "Append-only" is enforced by permissions: the runtime role gets INSERT and SELECT only, no UPDATE or DELETE. This is verified in the provisioning rehearsal like Phase 2's least-privilege checks.
  - Admins view it in the studio.
- **D-21:** **Production `STUDIO_SETTINGS_KEY` lives in a root-only env file under `/etc/mustangmation/`.** It is loaded through the same EnvironmentFile drop-in pattern as `DATABASE_URL` (Phase 2 cutover).
  - In production (`NODE_ENV=production`), the server refuses to start without an externally supplied key, and does not fall back to `DATA_DIR/admin-settings.key` (SEC-01).
  - Local development keeps the key-file fallback.
  - Today production stores no encrypted credentials (all come from `.apikeys`), so the rollout is low-risk. Document how to move any credentials saved under a file key.
- **D-22:** **Key rotation is an operator CLI**, e.g. `npm run settings:rotate-key`.
  - It re-encrypts every stored credential in one transaction. If any credential fails to decrypt, it writes nothing.
  - It prints the steps to install the new key and restart. It is audited.
  - There is no Admin UI rotation, so the web process never needs write access to the key location.
- **D-23:** **One backup/restore tool (SEC-03).**
  - `backup:create` writes a `pg_dump` of the studio database plus the needed `DATA_DIR` content (renders, uploads, scene clips). The settings key is **never** in the same archive; the documentation says where it is kept.
  - `backup:restore` rebuilds into a clean database and an empty data directory.
  - An automated test or rehearsal restores into a scratch database and an empty directory, then proves the workspace matches and the credentials decrypt with the separately supplied key.
  - The runbook adds a daily timer, which closes the STATE.md "daily pg_dump" to-do.
- **D-24:** **Production rollout is not part of this phase.** The phase ships to `main` with a written kylo-ren rollout runbook:
  1. Create the first admin with the CLI.
  2. Install the key env file.
  3. Deploy and migrate.
  4. Remove the Basic Auth gate and `STUDIO_DEV_PROXY_AUTH`.
  5. Issue personal MCP tokens and retire `MCP_API_TOKEN`.
  6. Verify.

  The rollout is scheduled separately by the user.

### Claude's Discretion
- KDF choice and parameters, session token format, cookie name and versioning, and the shape of the sessions, accounts, tokens and audit tables. Follow the Phase 2 migration and least-privilege patterns.
- OIDC library choice (prefer a maintained, small library; match the user's other apps if practical) and exact env variable names.
- Sign-in rate limiting carries over (per client address + per account), keyed by account ID instead of the single configured username.
- UI layout for user management, invites, personal MCP tokens and the audit view, following DESIGN.md (Emberline) and the existing AdminPanel patterns. A UI-SPEC may be produced if the planner wants it.
- How the Phase 1 log "user" field moves from the configured username to account ID + display name.
- Whether the built-in `service` MCP identity is a real account row or a reserved identity.
</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Scope and requirements
- `.planning/ROADMAP.md` §"Phase 3: Identity, Secrets & Access Control": goal and 5 success criteria
- `.planning/REQUIREMENTS.md`: AUTH-01..07, SEC-01..04; "Out of Scope" (no public self-serve sign-up)
- `.planning/PROJECT.md`: constraints (security invariants, npm only, gates must stay green, no duplicate paid calls)
- `BETA_READINESS.md`: P0 "Named accounts and roles" row
- `DEVELOPMENT_CHECKLIST.md`: lines ~234–235 (named accounts, remove admin/admin, persisted sessions, audit, key outside volume, rotation and backup/restore)

### Security rules that must hold
- `HANDOFF.md` §6 "Security Invariants": no shell interpolation, confined file I/O, secrets server-side only (never `VITE_*`), encrypted tokens at rest, constant-time MCP auth
- `HANDOFF.md` §7 "Storage operations": provisioning, least-privilege role, root-only env file drop-in pattern, migrate-as-owner command; the rollout runbook (D-24) extends this section
- `deploy/postgres/provision.sql` and `scripts/db-provision-rehearsal.ts`: grant model to extend (audit table INSERT/SELECT only)

### Prior phase decisions
- `.planning/phases/02-transactional-storage/02-CONTEXT.md`: D-02 (least privilege), D-09 (MCP follows the same rules), D-15 (per-browser view state → per-user in Phase 3), Import admin-only carry-over
- `.planning/phases/01-observability-acceptance-harness-housekeeping/01-CONTEXT.md`: log fields (user in request lines), correlation IDs, JSON error shape

### Architecture
- `APPLICATION_ARCHITECTURE.md`: storage tables (`studio.admin_settings`, `studio.admin_credentials`), "Express process memory" row (sessions, failure counters) that this phase replaces, request limits for `/api/auth/*` and `/api/admin/*`
- `DESIGN.md` (Emberline): UI for the sign-in, user management, tokens and audit views
</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `server/adminAuth.ts`:
  - `requireSession`, `sameOriginMutation` (keep this CSRF guard), `attempt()` rate limiter with `limiterClientKey` (IPv6 /64 grouping), and `sessionUser()`, which is the seam for named users
  - the hashed-token session lookup pattern (`sessionId` stores a sha256 of the cookie token)
- `server/adminSettings.ts`: AES-256-GCM credential encryption; `masterKey()` is where the SEC-01 production refusal and rotation hook in; `getCredential` and the environment fallback
- `server/adminSettingsStore.ts`: PG-backed settings and credentials snapshot with a refresh loop; rotation must update it atomically
- `server/db/*`:
  - forward-only migrations (`server/db/migrations/000N_*.sql`) and `migrate.ts` (`assertSchemaCurrent`)
  - `pool.ts`, `errors.ts` (StartupRefusal), `locks.ts`, `testDb.ts` (real PG scratch DBs for tests)
- `server/idempotency.ts` / `idempotencySpend.ts`: unchanged, but they need the acting user for attribution
- `server.ts` `createApp()`:
  - the startup guard (non-local origin, HTTPS, secure cookies, default password + dev gate), which gains the AUTH-02/SEC-01 refusals
  - the MCP bearer check (`server.ts:~33`, constant-time), which becomes a per-user token lookup
- `src/components/StudioLogin.tsx` (sign-in UI, `usesDefaultLogin` banner) and `src/components/AdminPanel.tsx` / `AdminCredentialRow.tsx` (reveal flow)
- `scripts/db-migrate.ts`, `scripts/db-import.ts`, `scripts/db-provision-rehearsal.ts`: the pattern for new operator CLIs (`user:*`, `settings:rotate-key`, `backup:*`)

### Established Patterns
- Errors carry `statusCode` and editor-readable messages; JSON `{error, correlationId}`; raw provider or DB text never reaches clients
- All data access goes through PostgreSQL in the `studio` schema, with real-PG `node:test` suites and Playwright e2e against scratch databases
- Runtime role has DML only; DDL only via migrations run as owner
- Paid and irreversible routes take idempotency keys; mutations need `X-Studio-Request: 1` and same origin

### Integration Points
- Every route in `server.ts`, `server/workspaceRoutes.ts`, `server/pipelineRoutes.ts`, the media routes and `/api/publish/*` needs a role decision (D-13/D-14)
- `/api/mcp` and `mcp-stdio.ts`: MCP tools must enforce the same role checks as REST (D-16, SEC-04)
- `GET /api/workspace/export` and `POST /api/workspace/import`: admin-only (D-14)
- `DELETE /api/media/artifacts/:topicCode`: admin-only (D-14)
- Logger `user` field and the audit writer (D-09, D-20)
- `.env.example` and `docker-compose.yml`: new variables (session lifetimes, OIDC_*, invite TTL); remove the `STUDIO_ADMIN_*` production meaning
</code_context>

<specifics>
## Specific Ideas

- Today's production state: default `admin/admin` behind the Apache Basic Auth gate (`STUDIO_DEV_PROXY_AUTH=true`), no `STUDIO_SETTINGS_KEY`, no stored encrypted credentials (keys come from `.apikeys`), one shared `MCP_API_TOKEN`. The rollout runbook (D-24) must move from exactly this state.
- Authentik is the user's SSO for other Acumenus apps (additive OIDC in MediCosts/COPE). Mirror that pattern rather than inventing a new one.
- The user is deliberate about non-destructive operations: disable rather than delete (D-10), and no hard deletes in the UI.
- Invite and reset links are copy-and-send (no SMTP).
</specifics>

<deferred>
## Deferred Ideas

- TOTP / two-factor for local accounts. Revisit if non-SSO admins need it.
- Per-user spend caps and budgets on paid provider calls. Belongs with cost or monitoring work.
- Studio-sent invite and reset emails (SMTP).
- Step-up re-authentication for admin actions beyond credential reveal (user declined for now).
- Auto-provisioning accounts from Authentik groups (user chose invite-match only).
- Read-only "viewer" role. Not requested; only admin and editor now.

### Reviewed Todos (not folded)
- STATE.md "browser spot-check on production after the cutover": a user action, unrelated to this phase's code.
- STATE.md "daily pg_dump": **covered** by D-23 (backup tool + daily timer in the runbook).
</deferred>

---

*Phase: 03-identity-secrets-access-control*
*Context gathered: 2026-12-17*
