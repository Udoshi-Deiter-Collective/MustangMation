---
phase: 03-identity-secrets-access-control
reviewed: 2026-12-17T00:00:00Z
depth: deep
files_reviewed: 35
files_reviewed_list:
  - .env.example
  - .github/workflows/ci.yml
  - deploy/systemd/mustangmation-backup.service
  - deploy/systemd/mustangmation-backup.timer
  - docker-compose.yml
  - mcp-stdio.ts
  - package.json
  - scripts/backup.ts
  - scripts/db-provision-rehearsal.ts
  - scripts/e2e-db.ts
  - server.ts
  - server/adminAuth.test.ts
  - server/adminAuth.ts
  - server/adminSettings.ts
  - server/adminSettingsStore.ts
  - server/backup/backupArchive.ts
  - server/backup/backupRestore.test.ts
  - server/backup/pgTools.ts
  - server/correlation.test.ts
  - server/headlessRenderer.integration.ts
  - server/idempotency.ts
  - server/mcpServer.test.ts
  - server/mcpServer.ts
  - server/productionBoot.test.ts
  - server/registerRoutes.ts
  - server/requestContext.ts
  - server/requestLimits.test.ts
  - server/routePolicyCoverage.test.ts
  - server/sec04Leak.test.ts
  - server/serverResilience.test.ts
  - server/sessionRestart.test.ts
  - server/testSupport/authHarness.ts
  - server/testSupport/fakeOidcProvider.ts
  - server/testSupport/studioProcess.ts
  - server/workspaceRoutes.ts
findings:
  critical: 1
  warning: 6
  info: 7
  total: 14
status: issues_found
---

# Phase 3: Code Review Report (Group B: server wiring, admin settings, MCP, backup/restore, deploy/CI)

**Reviewed:** 2026-12-17
**Depth:** deep (followed calls into server/auth/routePolicy.ts, sessionMiddleware.ts, context.ts, mcpAuth.ts, mcpTokens.ts, sessions.ts, startupGuards.ts, devSeed.ts, storage.ts, requestLimits.ts)
**Files Reviewed:** 35
**Status:** issues_found

## Summary

Most of the Group B work holds up. Credential save and remove write their audit row in the same transaction as the credential change. Reveal records its audit row before it returns the value, has its own limiter, and consumes the SSO re-auth marker once. The production boot refusals (no key, key file on the data volume, `STUDIO_ADMIN_*` set, dev-seeded account active, no usable admin) work and have process-level tests. MCP bearer resolution hashes the personal token before lookup and compares the legacy token on digests. `pg_dump`/`pg_restore` are spawned with `execFile`, `shell: false` and libpq environment variables, so no password appears in argv. Restore refuses a non-empty data directory and a `studio` schema that already has tables. Idempotency scoping by account id is correct.

**One blocking defect:** the new central authorization gate does not match the way Express routes requests. Express 4 matches routes case-insensitively, but `enforceRoutePolicy` checks the path with a case-sensitive `startsWith('/api/')` and case-sensitive regexes. Changing the case of any letter in the path skips the policy, and the handler still runs. I reproduced this on the real `installApi` stack against a scratch database:

| Request | As | Result |
|---|---|---|
| `GET /API/workspace/export` | anonymous | **200**, full workspace export |
| `GET /API/admin/settings` | anonymous | **200** |
| `POST /API/workspace/import`, `PUT /API/admin/settings`, `POST /API/pipeline/script` | anonymous | reached the handler (validation 400, not 401) |
| `GET /api/Workspace/export` | editor | **200** |
| `POST /api/ADMIN/keys/gemini/reveal` with the editor's own password | editor | **200 `{"value":"SECRETVALUE-123456"}`** |
| `POST /api/Admin/invites` with `role: "admin"` | editor | **201**, admin invite created (privilege escalation) |

The old code mounted `requireSession` with `app.use([...prefixes])`. Mount matching is also case-insensitive, so the old code did not have this hole: Phase 3 introduced it. No existing test probes mixed-case paths, which is why the route-policy matrix and SEC-04 suites pass.

The remaining warnings are about backup/restore robustness (symlinks on restore, silently empty data backups, partial restores), the stdio MCP Service identity, which never retires, startup key validation, and network exposure of the dev-seeded admin.

## Critical Issues

### CR-B01: The central route policy is bypassed by changing the case of the path, giving anonymous access to the whole API and letting editors reveal credentials and invite admins

**File:** `server/auth/routePolicy.ts:116-153`, wired in `server/registerRoutes.ts:34-35`
**Issue:** `enforceRoutePolicy` is now the only authorization check for every `/api` route. No handler calls `requireRole` itself; `grep requireRole server` finds only the policy wiring. The policy does three case-sensitive things:
- it skips anything that does not `startsWith('/api/')` (`routePolicy.ts:139`);
- it matches entries with case-sensitive regexes (`routePolicy.ts:116`);
- it applies the default-admin rule only when the path `startsWith('/api/admin/')` (`routePolicy.ts:148`).

Express 4 runs with `case sensitive routing` off, so `/API/...` and `/api/ADMIN/...` still reach the lowercase handlers, and `app.use('/api', authenticate)` still mounts. The result:
1. `/API/...` skips the policy entirely. Anonymous callers can export the workspace, run imports (data-wipe surface), make paid pipeline and publish calls, and change admin settings. For mutations, `sameOriginMutation` only needs `X-Studio-Request: 1` and a matching or absent `Origin`, which a non-browser client can send.
2. `/api/ADMIN/...` and `/api/Workspace/export` find no policy entry, so they fall back to `editor`. Any editor can reveal any stored credential by re-entering their own password (SEC-04), save or replace credentials, and create admin invites. That is a full admin takeover.

`server/requestLimits.ts:19-24` already documents this exact Express behaviour and normalizes for it. The policy needs the same treatment.
**Fix:** Close it in two places (defence in depth), and add a regression test.
```ts
// server.ts, createApp(): before the FIRST app.use (the router captures this when it is created)
const app = express();
app.set('case sensitive routing', true);
app.disable('x-powered-by');
```
```ts
// server/auth/routePolicy.ts: classify on the same normalized form Express matches
import { normalizeRoutePath } from '../requestLimits'; // or move normalizeRoutePath to a shared util
...
return { method: entry.method, access: entry.access, re: new RegExp(`^${source}/?$`, 'i'), literal };
...
return (req, res, next) => {
  const p = normalizeRoutePath(req.path);          // lowercases, strips trailing slash
  if (req.method === 'OPTIONS' || (p !== '/api' && !p.startsWith('/api/'))) { next(); return; }
  const access = policyFor(req.method, p);
  if (access === 'public') { next(); return; }
  if (access === 'admin' || (access === undefined && (p === '/api/admin' || p.startsWith('/api/admin/')))) { admin(req, res, next); return; }
  editor(req, res, next);
};
```
Add to `server/routePolicyCoverage.test.ts` "real stack" test:
```ts
for (const [method, url] of [['GET', '/API/workspace/export'], ['GET', '/api/Workspace/export'],
  ['POST', '/api/ADMIN/keys/gemini/reveal'], ['POST', '/Api/admin/invites'], ['GET', '/API/admin/settings']] as const) {
  assert.equal((await send(method, url)).status, 401, `anon ${method} ${url}`);
  assert.equal((await send(method, url, editor)).status, 403, `editor ${method} ${url}`);
}
```

## Warnings

### WR-B01: Restore copies symlinks from the backup into DATA_DIR without checking them, and DATA_DIR confinement is only lexical

**File:** `server/backup/backupArchive.ts:64-71, 167-177, 224-225`
**Issue:** `walkFiles` lists only regular files and directories (`entry.isFile()` / `entry.isDirectory()`). As a result, `verifyBackupManifest`'s "Unlisted file in backup" check never sees symlinks, and it does not descend into symlinked directories. `restoreBackup` then runs `fs.cpSync(dataSrc, dataDir, { recursive: true })`, which recreates symlinks as they are. I verified that `data/evil -> /etc/hostname` in a backup directory is restored as a live symlink.

`resolveConfinedPath` (`server/storage.ts:33-40`) checks paths with `path.resolve` only, not `realpath`. A restored `renders -> /` link would therefore let the media download and `DELETE /api/media/artifacts` routes read or delete files outside DATA_DIR. Exploiting this needs write access to the backup storage, but a restore should not trust it. The create side already refuses symlinks, so a symlink in a backup always means tampering.
**Fix:** Reject any entry that is not a regular file or directory during verification, and copy only the files listed in the manifest:
```ts
function walkFiles(root: string, dir = root, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(root, full, out);
    else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
    else throw new Error(`Unsupported entry in backup (symlink or special file): ${path.relative(root, full)}`);
  }
  return out.sort();
}
// restore: copy manifest.files one by one with resolveConfinedPath(dataDir, ...rel.split('/')) and fs.copyFileSync,
// instead of cpSync of the whole tree.
```

### WR-B02: The backup silently contains no data files when DATA_DIR is a symlink or is missing, and the systemd environment does not set DATA_DIR

**File:** `server/backup/backupArchive.ts:115-123`; `deploy/systemd/mustangmation-backup.service:12`; `scripts/backup.ts:67`
**Issue:**
1. `cpSync` also calls `filter` on the root `src`. If `DATA_DIR` is itself a symlink (common for relocated volumes), `lstatSync(dataDir).isSymbolicLink()` is true and nothing is copied. I verified this: the output directory is not even created. The run still writes a manifest with `files: []` and reports success.
2. When `dataDir` does not exist, the `if (fs.existsSync(dataDir))` branch skips the copy with no warning.
3. The documented `/etc/mustangmation/backup.env` holds only `DATABASE_MIGRATION_URL` and `STUDIO_SETTINGS_KEY` (HANDOFF rollout step 6). `getDataDir()` therefore falls back to `<WorkingDirectory>/data` unless `.env` happens to set `DATA_DIR`. A wrong guess produces the silent empty backup above.
4. `isExcludedName` takes `path.relative(dataReal, path.resolve(src))`. When `DATA_DIR` sits under a symlinked ancestor, `rel` starts with `..`, and the top-level `backups/` exclusion stops matching. The key exclusion still works because it matches on basename.

D-23 requires the backup to include renders, uploads and scene clips, so a silent empty data section defeats SEC-03.
**Fix:** Resolve the source before copying, fail when the data directory is missing, and pass DATA_DIR explicitly:
```ts
if (!fs.existsSync(dataDir)) throw new Error(`DATA_DIR ${dataDir} does not exist. Set DATA_DIR to the studio's data directory.`);
fs.cpSync(dataReal, dataOut, { recursive: true, filter: (src) =>
  !isExcludedName(dataReal, src) && (src === dataReal || !fs.lstatSync(src).isSymbolicLink()) });
```
Add `DATA_DIR=` to the documented `backup.env` (or `Environment=DATA_DIR=...` in the unit). Consider warning when `files.length === 0`.

### WR-B03: A failed restore (wrong key, data copy error) leaves the target database populated, so the operator cannot simply re-run it

**File:** `server/backup/backupArchive.ts:204-236`
**Issue:** `pg_restore --single-transaction` commits, `runMigrations` runs, and the data tree is copied. Only after all that are credentials checked against the supplied key. With the wrong key (tested in `backupRestore.test.ts:191-197`, which then has to switch to `target2`), the command fails, but the database already contains every table. The next attempt is refused with "already has tables", and the target directory may already be partly filled. The runbook-level "restore refuses non-empty targets" guarantee turns a recoverable operator mistake into manual cleanup. The project's non-destructive rules make that cleanup risky.
**Fix:** Check the key before writing anything. Read the credential rows from the dump without touching the target:
```ts
const { stdout } = await runPgTool(restore, ['--data-only', '--table=admin_credentials', '--schema=studio', '-f', '-', dumpPath], { env: {} });
// parse the COPY block lines "credential_id\tciphertext\t..." and decryptCredential each one with settingsKey; throw before pg_restore -d
```
Copy the data tree before the database restore, or into a temporary sibling that is renamed into place at the end, so that a copy failure does not leave a populated database behind.

### WR-B04: Stdio MCP without STUDIO_MCP_TOKEN always acts as the Service editor, even after MCP_API_TOKEN is retired

**File:** `server/auth/mcpAuth.ts:58-60`; `mcp-stdio.ts:24,44-46`
**Issue:** `resolveStdioIdentity` returns `SERVICE_PRINCIPAL` whenever `STUDIO_MCP_TOKEN` is unset. Nothing checks whether the shared token is still configured, and nothing logs the deprecation warning. D-16 keeps the Service identity only "until the operator retires" `MCP_API_TOKEN`, and requires MCP actions to be attributed to a user. After rollout step 5, HTTP MCP is user-attributed only, but `npm run mcp` on the host still writes as an unattributed "Service" editor indefinitely. The stdio process already needs database credentials, so this is not a remote hole. It is an attribution and policy gap against a locked decision.
**Fix:** In production, require `STUDIO_MCP_TOKEN` for stdio. Everywhere else, allow Service only while the legacy token is configured, and warn:
```ts
export async function resolveStdioIdentity(): Promise<Principal> {
  const secret = process.env.STUDIO_MCP_TOKEN?.trim();
  if (!secret) {
    if (process.env.NODE_ENV === 'production' && !getCredential('mcp')) {
      throw new Error('STUDIO_MCP_TOKEN is required: the shared MCP token has been retired.');
    }
    return SERVICE_PRINCIPAL;
  }
  ...
}
```
Log the same deprecation warning at stdio start when Service is used.

### WR-B05: Production boot accepts a STUDIO_SETTINGS_KEY that cannot decrypt the stored credentials

**File:** `server/adminSettings.ts:80-94`; `server.ts:52-56`
**Issue:** `assertSettingsKeyForStartup` checks only that the key is present, is valid hex, and that no key file sits on the volume. If rollout step 2 installs a fresh key while credentials are still encrypted under the old file key (the case HANDOFF tells the operator to rotate for), the studio starts. Every provider or publish call then fails with "Stored credentials cannot be decrypted". If an `mcp` credential is stored, `getCredential('mcp')` at `server.ts:56` throws a plain `Error`, and boot dies on the generic "Failed to start" path instead of a named `StartupRefusal`.
**Fix:** In production, decrypt every stored ciphertext once at startup and refuse with a named fix:
```ts
for (const [id, ct] of Object.entries(readAdminSnapshot().credentials)) {
  try { decryptCredential(id, ct, masterKey(false)); }
  catch { throw new StartupRefusal(`Stored credential "${id}" does not decrypt with STUDIO_SETTINGS_KEY. Install the key in use when it was saved, or rotate with npm run settings:rotate-key.`); }
}
```

### WR-B06: Outside production, the dev-seeded `admin@localhost` / `admin` account is reachable from the network when STUDIO_BIND_HOST is not loopback

**File:** `server.ts:33-41, 55, 61-66, 112-113`
**Issue:** The only refusal is for a non-local `STUDIO_ORIGIN`. With `NODE_ENV` unset, `STUDIO_ORIGIN` unset and `STUDIO_BIND_HOST=0.0.0.0`, the server seeds the default dev admin (`seedDevAdmin`) and listens on every interface. The Host allow-list (`localhost|127.0.0.1|[::1]`) does not help, because any non-browser client can send `Host: localhost`. AUTH-02 says default credentials are refused outside local development, and a non-loopback bind is not local development. The old guard tied the default password to a loopback backend; that link was removed.
**Fix:** Refuse to start (or refuse to seed) when the bind host is not loopback outside production:
```ts
const loopback = ['127.0.0.1', '::1', 'localhost'].includes(bindHost);
if (process.env.NODE_ENV !== 'production' && !loopback && devLoginInfo().usesDefaultLogin) {
  throw new StartupRefusal('The local dev admin (admin@localhost / admin) is active and STUDIO_BIND_HOST is not loopback. Bind to 127.0.0.1 or set STUDIO_ADMIN_USERNAME/PASSWORD.');
}
```

## Info

### IN-B01: Credential handlers turn the 401 from `requireUserPrincipal` into a 500 "Could not access admin settings"

**File:** `server/adminAuth.ts:74-79, 259, 276-286`; `server/auth/context.ts:42-48`
**Issue:** `requireUserPrincipal` throws a plain `Error` with `statusCode: 401`, not an `AccountError`. `reveal`'s catch forwards only `AccountError`. `settingsAction` maps everything except 500/503 to a generic 500, so an unauthenticated caller gets a misleading 500 (observed during the CR-B01 reproduction). Once CR-B01 is fixed this path is only reachable defensively.
**Fix:** Throw `new AccountError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.')` from `requireUserPrincipal`, or forward `statusCode` 401/403 in `settingsAction`.

### IN-B02: `/api/mcp` buffers and parses up to the standard 10 MB JSON body before the bearer check

**File:** `server/registerRoutes.ts:34-38, 81-82`
**Issue:** The comment says authentication runs before body parsing. `/api/mcp` is `public` in the policy and checks its bearer token inside the handler, after `installBodyParsers`, so any anonymous client can make the server parse large JSON bodies.
**Fix:** Mount a small `app.post('/api/mcp', bearerGuard)` that calls `resolveMcpBearer` and stores the principal before `installBodyParsers`, and have the handler read the stored principal.

### IN-B03: Test harness timers are never cleared, keeping test processes alive for up to 60 s

**File:** `server/testSupport/studioProcess.ts:89, 122`
**Issue:** `expectRefusal` races `proc.exit` against a `setTimeout(…, 60_000)` that is never cleared, and `stop()` does the same with 10 s. Each refusal test keeps the event loop alive until the timer fires, which adds dead time to `npm test` in CI.
**Fix:** Keep the handle and `clearTimeout` it after the race, or `.unref()` it.

### IN-B04: Gaps in the SEC-04 leak test

**File:** `server/sec04Leak.test.ts:124, 187`
**Issue:**
- Line 187 posts `{ note, operations: [] }` to `/api/workspace/batch` without an `Idempotency-Key`. The strict schema rejects that body, so no idempotency row carrying the canary is ever written, and the "idempotency table never holds the credential" check passes without exercising anything.
- The filter on line 124 mixes `&&`/`||` precedence. It works by accident.
- No probe uses mixed-case paths, which is how CR-B01 went unnoticed.

**Fix:** Send a valid batch body with an `Idempotency-Key` header (and the canary in a field value). Simplify the filter to `r.method === 'GET' && !r.optional`. Repeat the GET sweep with `url.toUpperCase()`-style variants for anonymous and editor callers.

### IN-B05: The backup unit has no retention, and it depends on `npm` being on systemd's default PATH

**File:** `deploy/systemd/mustangmation-backup.service:9-14`; `deploy/systemd/mustangmation-backup.timer`
**Issue:** Each daily run copies the whole DATA_DIR (MP4 masters) to the same host, and pruning is only described in HANDOFF, so the disk will fill unless the operator adds it. `ExecStart` runs `npm` through `/bin/sh` with systemd's default PATH, which fails if Node lives under nvm or `/opt`. `User=` and `WorkingDirectory=` are commented out, so a unit installed as shipped runs as root from `/`.
**Fix:** Ship a companion `ExecStartPost=` or a separate prune unit (for example `find /var/backups/mustangmation -mindepth 1 -maxdepth 1 -mtime +14 -exec rm -rf {} +`, after operator confirmation of the retention period). Use the absolute npm/node path from the main unit. Consider `ConditionPathExists=` checks so that a unit missing `User=` fails clearly.

### IN-B06: `pgEnvFromUrl` drops libpq parameters other than `sslmode`, and it rejects socket URLs

**File:** `server/backup/pgTools.ts:17-36`
**Issue:** A `DATABASE_MIGRATION_URL` such as `postgres://owner@/mustangmation?host=/var/run/postgresql` (Unix socket), or one carrying `sslrootcert`/`sslcert`/`options`, works for the `postgres` client but fails or connects differently for `pg_dump`/`pg_restore`.
**Fix:** Map `host` (query) → `PGHOST`, `sslrootcert` → `PGSSLROOTCERT`, `sslcert`/`sslkey` → `PGSSLCERT`/`PGSSLKEY`, `options` → `PGOPTIONS`. Allow an empty hostname when `?host=` is given.

### IN-B07: Restoring with a superuser URL leaves the runtime role without table grants

**File:** `server/backup/backupArchive.ts:212-221`
**Issue:** `--no-owner --no-privileges` makes the connecting role the owner of every restored table. Runtime DML comes from `ALTER DEFAULT PRIVILEGES FOR ROLE <owner>` (`deploy/postgres/provision.sql:66-67`). Those defaults apply only when the restore connects as the studio owner role. Restoring through a superuser URL (e.g. `claude_dev`) produces tables the runtime cannot read, and the studio fails at boot with permission errors.
**Fix:** After restore, compare `current_user` with the owner of the `studio` schema and warn (or refuse) if they differ. Alternatively, tell the operator to re-run `provision.sql` after the restore.

---

_Reviewed: 2026-12-17_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
