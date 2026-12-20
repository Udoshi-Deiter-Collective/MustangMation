---
phase: quick-261220-jdm
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - scripts/deploy-lib.sh
  - scripts/deploy.sh
  - scripts/deploy-selftest.sh
  - scripts/deploy-cutover.sh
  - deploy/systemd/mustangmation.service
  - deploy/systemd/mustangmation-backup.service
  - package.json
  - HANDOFF.md
autonomous: true
requirements: [QUICK-261220-jdm]

must_haves:
  truths:
    - "`scripts/deploy.sh <ref>` builds an immutable, read-only release from `git archive` (never from the dev worktree, never including .env/.apikeys/dist/data) under $DEPLOY_ROOT/releases/<full-sha> and atomically switches $DEPLOY_ROOT/current to it"
    - "A failed health check after a deploy switches `current` back to the previous release and exits non-zero"
    - "`deploy.sh --rollback` switches to the release recorded in $DEPLOY_ROOT/previous; `--dry-run` changes nothing and calls no sudo; prune keeps the newest DEPLOY_KEEP (default 5) plus current and previous and never deletes outside $DEPLOY_ROOT/releases"
    - "`deploy-cutover.sh` without --apply prints the plan, runs read-only checks only, never calls sudo and never prints a secret value"
    - "The committed unit runs from /srv/mustangmation/current with EnvironmentFile=/etc/mustangmation/app.env and DATA_DIR=/var/lib/mustangmation"
    - "The server starts without any .env file present (dotenv no-ops) and artifact paths are resolved relative to DATA_DIR"
  artifacts:
    - path: "scripts/deploy.sh"
      provides: "build/migrate/switch/restart/health/rollback/prune deploy tool"
      contains: "set -euo pipefail"
    - path: "scripts/deploy-lib.sh"
      provides: "shared functions (log, run-or-print, release_complete, switch_current, health_check, safe_remove_release)"
    - path: "scripts/deploy-selftest.sh"
      provides: "build-free end-to-end test of switch/reuse/ancestor/rollback/auto-rollback/prune against a temp DEPLOY_ROOT"
    - path: "scripts/deploy-cutover.sh"
      provides: "one-time cutover, dry-run by default, --apply re-runnable"
    - path: "deploy/systemd/mustangmation.service"
      provides: "production unit for release-dir layout"
      contains: "WorkingDirectory=/srv/mustangmation/current"
  key_links:
    - from: "scripts/deploy.sh"
      to: "$DEPLOY_ROOT/current"
      via: "ln -sfn to temp name then mv -T"
      pattern: "mv -T"
    - from: "scripts/deploy-cutover.sh"
      to: "scripts/deploy.sh"
      via: "--build-only invocation for the first release"
      pattern: "--build-only"
    - from: "deploy/systemd/mustangmation.service"
      to: "/etc/mustangmation/app.env"
      via: "EnvironmentFile="
      pattern: "EnvironmentFile=/etc/mustangmation/app.env"
---

<objective>
Separate production from the dev checkout. Production runs from immutable release directories under
/srv/mustangmation/releases/<sha> behind an atomic `current` symlink, secrets come only from /etc/mustangmation/*.env,
and data lives in /var/lib/mustangmation. This plan WRITES AND TESTS the tooling (deploy.sh, deploy-cutover.sh,
committed unit files, docs). The cutover itself (`--apply`) is run later by the orchestrator after user approval.

Purpose: a feature-branch `vite build` in the dev checkout went live on 2026-12-20 because prod serves that tree's dist/.
Output: scripts/deploy-lib.sh, scripts/deploy.sh, scripts/deploy-selftest.sh, scripts/deploy-cutover.sh,
deploy/systemd/mustangmation.service, updated mustangmation-backup.service, HANDOFF.md deploy section.
</objective>

<hard_rules>
These override anything else in this plan. Violating one is a failed task, not a judgement call.
- NEVER run `sudo` (or `sudo -A`) yourself. NEVER create/modify/delete anything under /etc, /srv, /var/lib,
  /etc/systemd. NEVER stop/start/restart `mustangmation.service` or run `systemctl` with a state-changing verb.
- NEVER run `vite build`, `npm run build`, `npm ci` or `npm install` inside the dev checkout
  (/home/smudoshi/Github/UDC/Mustangmation). Its dist/ and node_modules/ are what production serves until cutover.
  All builds happen only inside a scratch DEPLOY_ROOT under /tmp/claude-1000/s/505129885659/scratchpad/.
- NEVER run `deploy-cutover.sh --apply`, `deploy.sh` without `--dry-run` against the default DEPLOY_ROOT, or
  `deploy.sh --migrate` outside `--dry-run`.
- NEVER print, log, cat or echo the contents of `.apikeys`, `.env`, `/root/*.pw` or any secret value. Key NAMES only.
- NEVER connect to the production database. Describe any needed read-only query in the SUMMARY instead.
- `npm run lint` and `npm test` (tsc / tsx --test, no build) ARE allowed in the dev checkout.
- Run `git branch --show-current` before every commit; commit on the current branch (feature/zernio-publishing).
</hard_rules>

<execution_context>
@$HOME/.claude/get-shit-done/workflows/execute-plan.md
@$HOME/.claude/get-shit-done/templates/summary.md
</execution_context>

<context>
@.planning/STATE.md
@./CLAUDE.md
@.planning/quick/261220-jdm-separate-production-deploy-from-dev-chec/261220-jdm-CONTEXT.md
@deploy/systemd/mustangmation-backup.service
@HANDOFF.md  (read only: section 7 "Storage operations", "Settings key", "Backup and restore", "Phase 3 rollout runbook", "Phase 4 additions", "Phase 5 rollout")

<facts>
Gathered read-only by the planner on 2026-12-20. Use these; do not re-derive with privileged commands.

Installed unit /etc/systemd/system/mustangmation.service (world-readable) — reproduce its hardening exactly:
```
[Unit]
Description=Mustangmation Studio (Express) — www.mustangmation.com backend
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=smudoshi
Group=smudoshi
WorkingDirectory=/home/smudoshi/Github/UDC/Mustangmation
EnvironmentFile=/home/smudoshi/Github/UDC/Mustangmation/.apikeys
Environment=NODE_ENV=production
Environment=PORT=3100
Environment=STUDIO_BIND_HOST=127.0.0.1
Environment=DATA_DIR=/home/smudoshi/Github/UDC/Mustangmation/data/production
ExecStart=/usr/bin/node --import tsx server.ts
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
UMask=0077
[Install]
WantedBy=multi-user.target
```
- Drop-in dir /etc/systemd/system/mustangmation.service.d/ (20-database.conf, 30-settings-key.conf) is NOT readable
  without sudo; /etc/mustangmation is root 0700. Dry-run must report these as "verified at --apply".
- /usr/bin/node exists (node v22.22.1). /srv/mustangmation and /var/lib/mustangmation do not exist yet.
- flock, curl, rsync, git 2.53 available. No shellcheck: use `bash -n`.
- origin/main = c645f06 (merge of PR #16). HEAD (166bf22, feature/zernio-publishing) is NOT an ancestor of origin/main.
- Git-ignored (so absent from `git archive`): .apikeys, .env, data/, dist/, node_modules/. Everything the runtime needs
  (background/, public/, src/, server/, vite.config.ts, package-lock.json) is tracked.
- node_modules is ~317 MB per release; tsx is a devDependency and is needed at runtime (`node --import tsx`), so the
  release install must include dev deps (`npm ci --include=dev`, with NODE_ENV unset for the install).
- Migrations live in server/db/migrations/*.sql (latest on this branch: 0008_claims_approval_stage.sql).
  `npm run db:migrate` (scripts/db-migrate.ts) reads DATABASE_MIGRATION_URL. Owner URL format used in HANDOFF:
  `postgres://mustangmation_owner:<pw from /root/mm_owner.pw>@localhost:5432/mustangmation`.
- Server startup requires DATABASE_URL (StartupRefusal in server.ts), so a release cannot be booted in scratch.
  `/api/health` returns 200 only when the DB answers (503 otherwise).
- server.ts serves `path.resolve(__dirname, 'dist')` in production, so `dist/` must be inside each release.
- server.ts and scripts/db-migrate.ts `import 'dotenv/config'`; server/loadEnvQuiet.ts calls `dotenv.config({quiet:true})`.
- server/adminSettings.ts refuses to start in production if DATA_DIR/admin-settings.key exists.
- Writes outside DATA_DIR seen in a grep: os.tmpdir() (pipelineRoutes reference uploads, headlessAudio,
  backup restore) — covered by PrivateTmp; server/claudeCli.ts spawns the `claude` CLI, which writes to
  /home/smudoshi/.claude. ProtectSystem=strict would make /home read-only and break the claude-cli provider.
- Precedence today: systemd loads .apikeys first, then dotenv loads .env WITHOUT overriding, so for a key present in
  both (MCP_API_TOKEN) the .apikeys value is the live one.
</facts>
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: deploy-lib.sh + deploy.sh + build-free selftest, then one real scratch build end-to-end</name>
  <files>scripts/deploy-lib.sh, scripts/deploy.sh, scripts/deploy-selftest.sh, package.json</files>
  <behavior>
    deploy-selftest.sh (uses fake "complete" releases so no npm/vite runs; runs in seconds):
    - deploy origin/main sha with --no-fetch --no-restart -> current -> releases/<sha>, previous file absent/empty
    - deploy origin/main~1 (first-parent) -> current switches, previous = origin/main sha
    - re-deploy an existing complete release -> reused (log says "reusing"), no build attempted
    - deploy HEAD (not on main) without --allow-non-main -> exit non-zero, current unchanged; with flag -> accepted
    - ref starting with "-" or resolving to nothing -> exit non-zero
    - --rollback -> current = recorded previous, previous = the release we left
    - --rollback with no previous file -> exit non-zero, nothing changed
    - auto-rollback: DEPLOY_HEALTH_URL=http://127.0.0.1:1/api/health DEPLOY_HEALTH_TIMEOUT=3 -> exit non-zero and
      current is back on the prior release
    - health success: tiny `node -e` http server on a free port answering 200 on /api/health -> deploy exits 0
    - prune: with 7 fake complete releases (distinct marker mtimes) and DEPLOY_KEEP=2 -> newest 2 + current + previous
      remain, the rest removed (they are chmod a-w, prune must still remove them); a sibling directory outside
      releases/ and a non-sha-named dir inside releases/ are untouched
    - stale releases/.tmp-<sha>-<pid> dir is removed on the next locked run
    - --dry-run on the temp root: exit 0, directory tree byte-identical before/after (compare `find -printf` listing)
  </behavior>
  <action>
**Write the selftest first** (scripts/deploy-selftest.sh, bash, `set -euo pipefail`): creates a temp root with
`mktemp -d` (honor TMPDIR), builds fake complete releases for real commit shas (dir `releases/<sha>` with
`dist/index.html`, `server/db/migrations/` copied as file names only via `git ls-tree`, marker file — see below),
runs every behavior above via `DEPLOY_ROOT=<tmp> scripts/deploy.sh ...`, prints PASS/FAIL per case, exits non-zero on
any FAIL, and cleans up with `chmod -R u+w` + `rm -rf` of ONLY its own mktemp dir (trap EXIT). Add
`"test:deploy": "bash scripts/deploy-selftest.sh"` to package.json scripts. Do NOT add it to `npm test` (CI checkouts
may be shallow and lack origin/main). Confirm the selftest fails before deploy.sh exists (RED), then implement.

**scripts/deploy-lib.sh** (sourced, no side effects at source time) — functions used by deploy.sh and
deploy-cutover.sh (Claude's discretion on exact names/log format; suggested):
- `log` / `warn` / `die` (to stderr, prefixed `[deploy]`, timestamped).
- `run` — if DRY_RUN=1 print `DRY-RUN: <argv quoted with printf %q>` and return 0; else execute "$@" directly. Never
  `eval`, never `bash -c "$var"`, never build command strings: always argv arrays (CLAUDE.md "no shell interpolation").
- `validate_root` — DEPLOY_ROOT (default /srv/mustangmation) must be absolute, not `/`, no `..` segment, no newline;
  `RELEASES="$DEPLOY_ROOT/releases"`.
- `release_complete <sha>` — true iff `$RELEASES/<sha>/.mm-release-complete` exists and its first line equals sha and
  `$RELEASES/<sha>/dist/index.html` exists.
- `switch_current <sha>` — `ln -sfn "$RELEASES/<sha>" "$DEPLOY_ROOT/.current.tmp.$$"` then
  `mv -T "$DEPLOY_ROOT/.current.tmp.$$" "$DEPLOY_ROOT/current"` (atomic rename; per CONTEXT Layout).
- `current_sha` — `readlink "$DEPLOY_ROOT/current"`, basename, must match `^[0-9a-f]{40}$` else empty.
- `write_previous <sha>` — atomic (write `.previous.tmp.$$`, `mv -T` to `$DEPLOY_ROOT/previous`).
- `health_check` — `curl -fsS --max-time 3 "$DEPLOY_HEALTH_URL"` retried every 2 s until DEPLOY_HEALTH_TIMEOUT
  (default 60) seconds; DEPLOY_HEALTH_URL default `http://127.0.0.1:3100/api/health`. Do not print the response body
  (it is not secret, but keep logs short): log status only.
- `safe_remove_release <path>` — refuse unless `dirname` is exactly `$RELEASES` and basename matches
  `^[0-9a-f]{40}$` or `^\.tmp-[0-9a-f]{40}-[0-9]+$`; then `chmod -R u+w -- "$path"` and `rm -rf -- "$path"`.
  This is the ONLY deletion primitive in either script (CONTEXT: never deletes outside releases/).
- `restart_service` — `run sudo -A systemctl restart mustangmation` (skipped with log line when NO_RESTART=1).

**scripts/deploy.sh** (bash, `set -euo pipefail`, `IFS=$'\n\t'`, `umask 022` for release files; executable bit set
and committed). `REPO_DIR` = parent of the script's directory resolved with `cd -P`; must be a git work tree (fail
clearly if run from a release). Usage:
`deploy.sh [<ref>] [--migrate] [--allow-non-main] [--no-fetch] [--no-restart] [--dry-run] [--build-only]`
and `deploy.sh --rollback [--no-restart] [--dry-run]`. Env: DEPLOY_ROOT, DEPLOY_KEEP (5), DEPLOY_HEALTH_URL,
DEPLOY_HEALTH_TIMEOUT (60). Steps (per CONTEXT "scripts/deploy.sh"):
0. Unless --dry-run: require `$DEPLOY_ROOT` to exist (else die "run scripts/deploy-cutover.sh first"), `mkdir -p
   $RELEASES`, take `flock -n` on `$DEPLOY_ROOT/.deploy.lock` (fd 9). In --dry-run: no lock, no mkdir, no fetch, no
   sudo; resolve against existing refs and print every step through `run`.
1. Unless --no-fetch/--dry-run: `git -C "$REPO_DIR" fetch --quiet origin`. Default ref `origin/main`. Reject a ref
   beginning with `-`. `sha=$(git -C "$REPO_DIR" rev-parse --verify --quiet "${ref}^{commit}")`; must be 40-hex.
   Unless --allow-non-main: `git merge-base --is-ancestor "$sha" "$(git rev-parse origin/main)"` else die.
2. If `release_complete "$sha"` → log "reusing release". Else build into `$RELEASES/.tmp-$sha-$$` (trap removes it via
   safe_remove_release on failure): `git -C "$REPO_DIR" archive --format=tar "$sha" | tar -x -C "$tmp"`;
   in "$tmp": `env -u NODE_ENV npm ci --include=dev --no-audit --no-fund` then `npx --no-install vite build`;
   write marker `.mm-release-complete` (line 1 sha, line 2 UTC build time); `chmod -R a-w "$tmp"`;
   `mv -T "$tmp" "$RELEASES/$sha"`. Do not add --legacy-peer-deps unless `npm ci` actually fails on peer deps in the
   scratch build (then note why in the SUMMARY). The release never contains .env/.apikeys because it comes from
   `git archive` (CONTEXT "Secrets loading"). If --build-only: stop here (exit 0) — used by deploy-cutover.sh.
3. Migrations: compare `server/db/migrations/*.sql` basenames in the current release vs the new one. Without
   --migrate: if new ones exist, `warn` listing them and telling the operator to re-run with --migrate. With --migrate:
   `pw=$(sudo -A cat /root/mm_owner.pw)` captured into a local variable (never echoed, never written to disk, `set +x`
   guaranteed; in --dry-run print "would read owner password via sudo -A (value not shown)" and do NOT call sudo),
   then run, with cwd = the new release, `env DATABASE_MIGRATION_URL="postgres://mustangmation_owner:${pw}@localhost:5432/mustangmation" npm run db:migrate`,
   `unset pw` afterwards. Migration runs BEFORE switch; die on failure without switching.
4. `prev=$(current_sha)`; if prev == sha → log "already current", run prune, exit 0 (no restart). Otherwise `switch_current "$sha"`, then `write_previous "$prev"` (only
   if prev non-empty), `restart_service`.
5. Health: run `health_check` unless NO_RESTART=1 and DEPLOY_HEALTH_URL was not explicitly set (so scratch runs skip
   it, and the selftest can force it). On failure: if prev non-empty → `switch_current "$prev"`, restore previous file
   to its old value, `restart_service`, `health_check` again (log result), exit 1. If no prev → exit 1 with message.
6. Prune (also in --rollback): remove stale `.tmp-*` dirs (we hold the lock), then list complete releases sorted by
   marker mtime newest-first; keep the newest DEPLOY_KEEP plus current and previous; remove the rest with
   safe_remove_release. In --dry-run print what would be removed.
`--rollback`: read `$DEPLOY_ROOT/previous` (40-hex, release_complete) else die; `switch_current prev`,
`write_previous <old current>`, restart, health (on failure: log loudly and exit 1, do NOT ping-pong again), prune.

After the selftest passes, do ONE real end-to-end run (the only place npm ci / vite build may run):
```
S=/tmp/claude-1000/s/505129885659/scratchpad/deploy-e2e; mkdir -p "$S/root"
DEPLOY_ROOT="$S/root" scripts/deploy.sh origin/main --no-fetch --no-restart          # real build #1
DEPLOY_ROOT="$S/root" scripts/deploy.sh 'origin/main~1' --no-fetch --no-restart      # real build #2, switch
DEPLOY_ROOT="$S/root" scripts/deploy.sh --rollback --no-restart                       # back to build #1
DEPLOY_ROOT="$S/root" scripts/deploy.sh origin/main --no-fetch --no-restart          # reuse, "already current"
DEPLOY_ROOT="$S/root" DEPLOY_KEEP=1 scripts/deploy.sh origin/main --no-fetch --no-restart  # prune keeps cur+prev
DEPLOY_ROOT=/srv/mustangmation scripts/deploy.sh --dry-run --no-fetch                # default root, prints only
```
Check in the real release: no `.env`, `.apikeys`, `data/` present; `dist/index.html` present; `test -w` fails on
release files; `server/db/migrations` present; `node -e "require('dotenv').config(); console.log('dotenv ok')"` run
with cwd = the release exits 0 (no .env → no throw; covers CONTEXT "verify dotenv does not fail when .env is absent").
Confirm the dev checkout's `dist/` mtime and `git status` are unchanged afterwards. Then delete the scratch tree
(`chmod -R u+w "$S" && rm -rf "$S"`, scratchpad only).
  </action>
  <verify>
    <automated>cd /home/smudoshi/Github/UDC/Mustangmation && bash -n scripts/deploy-lib.sh && bash -n scripts/deploy.sh && bash -n scripts/deploy-selftest.sh && npm run test:deploy && DEPLOY_ROOT=/srv/mustangmation scripts/deploy.sh --dry-run --no-fetch && test ! -e /srv/mustangmation</automated>
  </verify>
  <done>Selftest prints PASS for every behavior and exits 0; the real scratch run built two read-only releases with no
secret files, switched, rolled back, reused and pruned correctly; dry-run against /srv/mustangmation created nothing
and invoked no sudo; dev checkout dist/ untouched. Commit: `feat(deploy): release-directory deploy script with rollback and selftest`.</done>
</task>

<task type="auto">
  <name>Task 2: deploy-cutover.sh (dry-run default, re-runnable --apply) and committed unit files</name>
  <files>scripts/deploy-cutover.sh, deploy/systemd/mustangmation.service, deploy/systemd/mustangmation-backup.service</files>
  <action>
**deploy/systemd/mustangmation.service** (per CONTEXT "Committed unit files"): same [Unit]/[Install] and hardening as
the installed unit in <facts> (User/Group=smudoshi, Type=simple, NODE_ENV=production, PORT=3100,
STUDIO_BIND_HOST=127.0.0.1, ExecStart=/usr/bin/node --import tsx server.ts, Restart=on-failure, RestartSec=5,
NoNewPrivileges, PrivateTmp, UMask=0077) with `WorkingDirectory=/srv/mustangmation/current`,
`EnvironmentFile=/etc/mustangmation/app.env`, `Environment=DATA_DIR=/var/lib/mustangmation`. No `.apikeys`
EnvironmentFile. Comments: drop-ins 20-database.conf (DATABASE_URL) and 30-settings-key.conf (STUDIO_SETTINGS_KEY,
STUDIO_TRUST_PROXY) stay as installed; secrets never in `Environment=` (visible via `systemctl show`); deploy with
scripts/deploy.sh, never build in the dev checkout. ProtectSystem: leave
`#ProtectSystem=strict` and `#ReadWritePaths=/var/lib/mustangmation` COMMENTED with the reason: the claude-cli provider
(server/claudeCli.ts) writes /home/smudoshi/.claude, which strict would make read-only; revisit with the dedicated
service user follow-up. (CONTEXT: add strict only if confirmed the app writes nowhere else — it does not hold.)

**deploy/systemd/mustangmation-backup.service**: minimal edits — comments and the commented defaults point at the new
layout: `#User=smudoshi`, `#WorkingDirectory=/srv/mustangmation/current`, DATA_DIR example
`/var/lib/mustangmation` (replace the `/home/.../data/production` example). Keep the rest as is. Do not install it.

**scripts/deploy-cutover.sh** (bash, `set -euo pipefail`, sources deploy-lib.sh, executable). Flags: `--apply`,
`--ref <ref>` (default origin/main). Without `--apply` it is DRY_RUN=1: prints a numbered plan of steps 1–6 and runs
read-only checks only, using NO sudo and reading only world-readable paths:
- origin/main sha (no fetch in dry-run) and whether `$DEPLOY_ROOT/releases/<sha>` is complete.
- /usr/bin/node exists; installed unit's current WorkingDirectory / DATA_DIR / EnvironmentFile lines (grep the
  world-readable /etc/systemd/system/mustangmation.service); whether it already points at the new layout.
- `.apikeys` and `.env` exist; key NAMES that would go into app.env, key names excluded and why. Parse with a strict
  line parser (`^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$`, skip blanks/`#`), never `source`.
  Selection (CONTEXT "Layout"): all `.apikeys` keys except denylist {ZERNIO_API_KEY, STUDIO_ADMIN_USERNAME,
  STUDIO_ADMIN_PASSWORD, DATABASE_URL, DATABASE_MIGRATION_URL, STUDIO_SETTINGS_KEY, DATA_DIR, PORT, NODE_ENV,
  STUDIO_BIND_HOST}; from `.env` only {STUDIO_ORIGIN, STUDIO_SECURE_COOKIES, STUDIO_DEV_GATE_PASSWORD,
  STUDIO_DEV_PROXY_AUTH, MCP_API_TOKEN}. Duplicate key: `.apikeys` wins (matches today's systemd-then-dotenv
  precedence, see <facts>). STUDIO_TRUST_PROXY excluded (set by drop-in 30). Warn on any non-allow-listed `.env` key.
- data/production: file count and total bytes (`find -type f -printf '%s\n'`), and a loud WARNING if
  `data/production/admin-settings.key` exists (the server refuses to start with it in DATA_DIR).
- Free space on the filesystems holding /srv and /var/lib (`df -P`) vs ~400 MB release + data size.
- /etc/mustangmation and the drop-in directory: report "not readable without sudo; verified at --apply".

With `--apply` (each step first checks whether it is already done and logs "skip: already done"):
1. `sudo -A install -d -m 0755 -o smudoshi -g smudoshi /srv/mustangmation /srv/mustangmation/releases`;
   `sudo -A install -d -m 0700 -o smudoshi -g smudoshi /var/lib/mustangmation`.
2. `DEPLOY_ROOT=/srv/mustangmation "$REPO_DIR/scripts/deploy.sh" "$ref" --build-only` (no switch, no restart).
3. If /etc/mustangmation/app.env absent (`sudo -A test -e`): `sudo -A install -m 0600 -o root -g root /dev/null
   /etc/mustangmation/app.env.new`; pipe the selected raw `KEY=value` lines (export prefix stripped) into
   `sudo -A tee /etc/mustangmation/app.env.new >/dev/null`; `sudo -A mv -f -T` it to app.env. No temp file on disk, no
   value ever printed; afterwards log only the key names written (read back names via `sudo -A cut -d= -f1`).
   If it exists: do not overwrite; log the key names present.
4. Skip if the installed unit already has `DATA_DIR=/var/lib/mustangmation`. Else: refuse if /var/lib/mustangmation
   contains any file not present in data/production (protects data written after a cutover). `sudo -A systemctl stop
   mustangmation`; `rsync -a data/production/ /var/lib/mustangmation/` (no --delete, no sudo — target owned by
   smudoshi); verify file count and total bytes equal and `rsync -a -n --checksum --itemize-changes` prints nothing.
   On mismatch: `sudo -A systemctl start mustangmation` (old unit, old data) and exit 1. Never delete data/production.
5. Skip if `cmp` shows the installed unit equals deploy/systemd/mustangmation.service. Else back up
   `sudo -A cp -a /etc/systemd/system/mustangmation.service /etc/mustangmation/mustangmation.service.bak-<UTC stamp>`,
   then `sudo -A install -m 0644 -o root -g root "$REPO_DIR/deploy/systemd/mustangmation.service"
   /etc/systemd/system/mustangmation.service`. Drop-ins untouched. `sudo -A systemctl daemon-reload`.
6. `switch_current <sha>`, `sudo -A systemctl start mustangmation`, `health_check`. On failure: restore the backed-up
   unit over /etc/systemd/system/mustangmation.service, daemon-reload, start (old unit → dev checkout + old data),
   report and exit 1. On success write `$DEPLOY_ROOT/.cutover-complete` (sha + UTC time) and print next steps
   (browser spot-check; data/production and .apikeys left in place for manual retirement later).
  </action>
  <verify>
    <automated>cd /home/smudoshi/Github/UDC/Mustangmation && bash -n scripts/deploy-cutover.sh && scripts/deploy-cutover.sh > /tmp/claude-1000/s/505129885659/scratchpad/cutover-dry.txt 2>&1; echo "exit=$?"; grep -c 'DRY-RUN\|plan' /tmp/claude-1000/s/505129885659/scratchpad/cutover-dry.txt && ! grep -Eq '(_KEY|_SECRET|_TOKEN|PASSWORD)=[^[:space:]]' /tmp/claude-1000/s/505129885659/scratchpad/cutover-dry.txt && test ! -e /srv/mustangmation && test ! -e /var/lib/mustangmation && grep -q 'WorkingDirectory=/srv/mustangmation/current' deploy/systemd/mustangmation.service && grep -q 'EnvironmentFile=/etc/mustangmation/app.env' deploy/systemd/mustangmation.service && grep -q 'DATA_DIR=/var/lib/mustangmation' deploy/systemd/mustangmation.service && ! grep -q apikeys deploy/systemd/mustangmation.service</automated>
  </verify>
  <done>Default run prints the 6-step plan, key names only (ZERNIO_API_KEY listed as excluded), data size/count,
admin-settings.key check, and exits 0 with nothing created and no sudo invoked (also confirm by reading the script:
every sudo call sits behind the --apply branch). Unit files committed. `systemd-analyze verify
deploy/systemd/mustangmation.service` may be run read-only for syntax; path-not-found warnings are expected and fine.
Commit: `feat(deploy): one-time cutover script and release-layout systemd unit`.</done>
</task>

<task type="auto">
  <name>Task 3: data-path and secret-loading verification, HANDOFF deploy docs, final gates</name>
  <files>HANDOFF.md</files>
  <action>
**Data-path check (CONTEXT "Data-path check"; read code only, no DB connection):** confirm artifact paths are stored
relative to DATA_DIR. Inspect server/storage.ts (getDataDir, getRendersRootDir, resolveArtifactFilePath,
listTopicArtifacts), server/sceneClips.ts, server/mediaUpload.ts, server/headlessRenderer.ts,
server/pipelineRoutes.ts (artifact URLs), server/provenance/*, and the column definitions of studio.artifact_versions /
any path-like column in server/db/migrations/*.sql. Record for each: what is persisted (filename / relative path /
URL / absolute path). If anything could hold an absolute `/home/smudoshi/...` path, write the exact read-only SQL the
orchestrator should run (e.g. `select count(*) from studio.<table> where <col> like '/home/%'` and a `::text like
'%/home/smudoshi/%'` scan of any jsonb workspace document column) into the SUMMARY, not into code. Also record in the
SUMMARY the complete list of runtime write locations (DATA_DIR, os.tmpdir under PrivateTmp, ~/.claude via claude CLI)
justifying the commented-out ProtectSystem=strict.

**HANDOFF.md** — minimal targeted edits, do not rewrite other sections:
- Add a subsection in section 7 after "Phase 5 rollout": "Production deploy (release directories)" covering: layout
  (/srv/mustangmation/releases/<sha> read-only, `current` symlink, `previous` file, /var/lib/mustangmation DATA_DIR,
  /etc/mustangmation/{app.env,database.env,settings.env}); `scripts/deploy.sh` usage with every flag and env var
  (DEPLOY_ROOT, DEPLOY_KEEP, DEPLOY_HEALTH_URL, DEPLOY_HEALTH_TIMEOUT); `--migrate` reads /root/mm_owner.pw via
  sudo -A and migrations are forward-only (a rollback after `--migrate` runs older code against the newer schema —
  additive migrations keep that safe, check before rolling back past a migration); `--rollback`; `--dry-run`;
  `npm run test:deploy`; the one-time cutover (`scripts/deploy-cutover.sh` dry-run, then `--apply`), what it leaves in
  place (data/production, .apikeys, .env in the dev checkout) and how to revert (backup unit in /etc/mustangmation);
  the rule "never build, `npm ci` or restart production from the dev checkout; the dev checkout is for development
  only after cutover". Note ZERNIO_API_KEY is intentionally not in app.env yet (adding it flips the default transport).
- Update the "Phase 4 additions" deploy-path sentence and Phase 5 "Restart" step with a one-line pointer to the new
  subsection (old procedure applies only before cutover).
- Update the "Daily timer" bullet's DATA_DIR / WorkingDirectory examples to /var/lib/mustangmation and
  /srv/mustangmation/current.
README.md documents only local/Docker runs, not the systemd deploy, so leave it untouched (CONTEXT: README only if it
documents deploy).

**Final gates** (dev checkout, no build): `npm run lint`, `npm test`, `npm run test:deploy`, `bash -n` on all four
scripts, `git status` shows only the planned files changed (plus .planning), dev checkout `dist/` unchanged.
Commit: `docs(deploy): release-directory deploy, rollback and cutover runbook`.
  </action>
  <verify>
    <automated>cd /home/smudoshi/Github/UDC/Mustangmation && npm run lint && npm test && npm run test:deploy && grep -q 'scripts/deploy.sh' HANDOFF.md && grep -q 'deploy-cutover.sh' HANDOFF.md && grep -q '/var/lib/mustangmation' HANDOFF.md && for f in scripts/deploy-lib.sh scripts/deploy.sh scripts/deploy-selftest.sh scripts/deploy-cutover.sh; do bash -n "$f" || exit 1; done</automated>
  </verify>
  <done>SUMMARY states whether any persisted path is absolute (with the read-only SQL for the orchestrator if needed)
and lists runtime write locations; HANDOFF documents layout, deploy/rollback/dry-run/migrate usage, cutover and the
"never build from the dev checkout" rule; lint, unit tests and deploy selftest green.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| operator CLI args → deploy.sh | ref, flags and DEPLOY_* env reach git, tar, rm and sudo calls |
| dev checkout secrets → /etc/mustangmation/app.env | .apikeys/.env values cross into a root-only file |
| /root/mm_owner.pw → db:migrate child | owner DB password crosses from root to a smudoshi process |
| release dir → running service | code served in production |

## STRIDE Threat Register

| Threat ID | Category | Component | Disposition | Mitigation Plan |
|-----------|----------|-----------|-------------|-----------------|
| T-jdm-01 | Tampering | deploy.sh ref / DEPLOY_ROOT handling | mitigate | refs starting with `-` rejected; sha must be 40-hex from `rev-parse --verify`; argv arrays only, no eval/`bash -c`; DEPLOY_ROOT absolute, not `/`, no `..` |
| T-jdm-02 | Tampering/DoS | prune and failure cleanup | mitigate | single `safe_remove_release` primitive: dirname must equal $DEPLOY_ROOT/releases and basename sha or .tmp-sha-pid pattern; current+previous always kept |
| T-jdm-03 | Info disclosure | app.env assembly | mitigate | strict line parser (never `source`), values piped to `sudo -A tee` into a pre-created 0600 root file, never printed or written to a temp file; dry-run/logs show key names only; verify greps dry-run output for `KEY=value` patterns |
| T-jdm-04 | Info disclosure | --migrate owner password | mitigate | read via `sudo -A cat` into a local variable, passed only through the child's environment, `unset` after, never echoed, `set -x` never enabled; dry-run never calls sudo |
| T-jdm-05 | Tampering | unbuilt/feature code reaching prod | mitigate | releases built only from `git archive <sha>` (no worktree files), ancestor-of-origin/main check unless --allow-non-main, release chmod a-w, completion marker checked before switch |
| T-jdm-06 | DoS | failed deploy / cutover | mitigate | health check with automatic switch-back and restart; cutover restores backed-up unit and restarts old service; flock prevents concurrent deploys |
| T-jdm-07 | Tampering | data move | mitigate | rsync without --delete, count+bytes+checksum dry-run verification, original data/production never deleted, refusal when target has files absent from source |
| T-jdm-08 | Elevation | service sandbox | accept | ProtectSystem=strict left commented because the claude CLI writes ~/.claude; dedicated service user is a tracked follow-up (CONTEXT) |
</threat_model>

<verification>
- `bash -n` clean on scripts/deploy-lib.sh, deploy.sh, deploy-selftest.sh, deploy-cutover.sh
- `npm run test:deploy` all PASS; real scratch run (build, switch, second deploy, --rollback, reuse, prune) completed
  in /tmp/claude-1000/s/505129885659/scratchpad and cleaned up
- `deploy.sh --dry-run` against /srv/mustangmation and `deploy-cutover.sh` (default) exit 0, create nothing, call no sudo,
  print no secret values
- `npm run lint` and `npm test` green; dev checkout dist/ and node_modules untouched; no file under /etc, /srv, /var/lib
  created or changed; service never restarted
</verification>

<success_criteria>
- Decision coverage: Layout (Task 1/2), Secrets loading (Task 1 git-archive + dotenv check, Task 2 unit), deploy.sh
  steps 1–6 + --rollback + --dry-run + DEPLOY_ROOT (Task 1), cutover steps 1–6 dry-run default + re-runnable (Task 2),
  committed unit + backup unit update + ProtectSystem decision (Task 2), Data-path check (Task 3), Docs (Task 3)
- Orchestrator can run `scripts/deploy-cutover.sh --apply` after user approval with no further code changes
</success_criteria>

<output>
After completion, create `.planning/quick/261220-jdm-separate-production-deploy-from-dev-chec/261220-jdm-SUMMARY.md`
including: data-path findings (+ read-only SQL if any), runtime write locations, scratch e2e transcript summary
(release sizes, build time), dry-run outputs of both scripts (key names only), and the exact `--apply` command for the
orchestrator.
</output>
</content>
</invoke>
