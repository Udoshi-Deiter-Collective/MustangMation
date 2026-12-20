# Quick Task 261220-jdm: Separate production deploy from the dev checkout - Context

**Gathered:** 2026-12-20
**Status:** Ready for planning

<domain>
## Task Boundary

Production (`mustangmation.service`, kylo-ren, :3100 behind Apache) runs from the dev checkout
`/home/smudoshi/Github/UDC/Mustangmation`: it serves that tree's `dist/`, reads its `.apikeys` and `.env`, and keeps
DATA_DIR at `data/production` inside it. A feature-branch `vite build` went live on 2026-12-20. This task builds the
tooling so production runs from immutable release directories, secrets come only from `/etc/mustangmation/`, and data
lives outside any checkout.

The executor WRITES AND TESTS the tooling only. It must not run sudo, touch `/etc`, `/srv`, `/var/lib`, the systemd
units, or restart/stop the service. The cutover (`--apply`) is run later by the orchestrator after explicit user
approval.

</domain>

<decisions>
## Implementation Decisions

### Layout
- `/srv/mustangmation/releases/<full-sha>/` — app files for one commit, made read-only (`chmod -R a-w`) after build.
- `/srv/mustangmation/current` → symlink to the active release, switched atomically (`ln -sfn` to a temp name, then
  `mv -T`).
- `/var/lib/mustangmation/` — DATA_DIR (renders, backups, workspace files). Mode 700, owner smudoshi.
- `/etc/mustangmation/app.env` — NEW root-only (600) env file: the provider keys now in `.apikeys` plus the production
  studio settings now in the repo `.env` (STUDIO_ORIGIN, STUDIO_SECURE_COOKIES, STUDIO_DEV_GATE_PASSWORD,
  STUDIO_DEV_PROXY_AUTH, MCP_API_TOKEN). EXCLUDE ZERNIO_API_KEY (no Zernio accounts connected yet; adding it would flip
  the default transport). Existing `database.env` and `settings.env` stay as they are.
- Service user stays `smudoshi` (the claude-cli provider depends on that user's Claude login); a dedicated user is a
  follow-up, not this task. `/srv/mustangmation` owned by smudoshi so deploys need sudo only for `systemctl`.

### Secrets loading
- The release must never read a `.env` or `.apikeys`: releases are built from `git archive` (no untracked files), and
  the service gets everything from systemd EnvironmentFile lines. Verify `server/loadEnvQuiet.ts` / dotenv do not fail
  when `.env` is absent.

### scripts/deploy.sh (committed, bash, `set -euo pipefail`)
- `deploy.sh [<ref>]` (default `origin/main` after `git fetch`), run from the dev checkout as smudoshi:
  1. Resolve ref → full sha. Refuse if the commit is not an ancestor of `origin/main` unless `--allow-non-main`.
  2. If `releases/<sha>` exists and is complete (marker file), reuse; else `git archive <sha> | tar -x` into a temp dir
     under releases/, `npm ci` there, `npx vite build` there, write marker, rename into place.
  3. If the release has migrations newer than the DB (`--migrate` flag), run `npm run db:migrate` with
     `DATABASE_MIGRATION_URL` built from `/root/mm_owner.pw` via `sudo -A cat` (never echoed, never written to disk).
     Without `--migrate`, just warn when new migration files exist vs. the current release.
  4. Record previous target, switch `current`, `sudo -A systemctl restart mustangmation`.
  5. Health check `http://127.0.0.1:3100/api/health` (retry up to ~60 s). On failure switch back to the previous release,
     restart, and exit non-zero.
  6. Prune: keep the newest 5 releases plus whatever `current` and the previous point to.
- `deploy.sh --rollback` switches `current` to the previous release (recorded in `/srv/mustangmation/previous`) and
  restarts + health-checks.
- `--dry-run` prints every step without changing anything.
- Never deletes anything outside `/srv/mustangmation/releases`.

### scripts/deploy-cutover.sh (committed, one-time migration, dry-run by default)
- Without `--apply`: print the plan and run read-only checks only. With `--apply` it does, in order:
  1. Create `/srv/mustangmation/{releases}` and `/var/lib/mustangmation` (sudo for creation, chown smudoshi).
  2. Build the first release for the commit the service runs today (current `main`) via `deploy.sh` internals,
     WITHOUT switching or restarting yet.
  3. Write `/etc/mustangmation/app.env` (sudo, 600 root) from `.apikeys` + the listed `.env` keys, excluding
     ZERNIO_API_KEY. Values never echoed.
  4. Stop the service, `rsync -a` `data/production/` → `/var/lib/mustangmation/`, verify file count and total bytes
     match (and `rsync -n --checksum` shows no diff). Original directory left in place (no deletion).
  5. Install the new unit (copy of `deploy/systemd/mustangmation.service`) and remove the old `EnvironmentFile=` for
     `.apikeys` (it is in the main unit, replaced wholesale); keep drop-ins 20-database.conf and 30-settings-key.conf.
     Back up the old unit to `/etc/mustangmation/mustangmation.service.bak-<timestamp>` first.
  6. `daemon-reload`, point `current` at the release, start, health-check. On failure: restore the old unit, start the
     old service from the dev checkout, report.
- Must be re-runnable: each step checks whether it is already done.

### Committed unit files
- `deploy/systemd/mustangmation.service`: same hardening as today (NoNewPrivileges, PrivateTmp, UMask=0077,
  Restart=on-failure), `WorkingDirectory=/srv/mustangmation/current`, `EnvironmentFile=/etc/mustangmation/app.env`,
  `Environment=DATA_DIR=/var/lib/mustangmation`, NODE_ENV=production, PORT=3100, STUDIO_BIND_HOST=127.0.0.1,
  ExecStart `/usr/bin/node --import tsx server.ts`. Add `ReadWritePaths=/var/lib/mustangmation` +
  `ProtectSystem=strict` ONLY if the executor confirms the app writes nowhere else (tmp is PrivateTmp; renders under
  DATA_DIR). If unsure, leave a commented line and note it.
- Update `deploy/systemd/mustangmation-backup.service` comments/defaults to the new paths
  (`WorkingDirectory=/srv/mustangmation/current`, `DATA_DIR=/var/lib/mustangmation`). Do not install it.

### Data-path check
- Before relying on the move, confirm the DB stores artifact paths relative to DATA_DIR, not absolute
  `/home/smudoshi/...` paths: grep the code (`resolveArtifactFilePath`, `resolveConfinedPath`, storage.ts) and, if a
  read-only DB query is needed, describe it in the SUMMARY for the orchestrator to run (do not connect to the prod DB).

### Docs
- HANDOFF.md deploy section: new layout, `scripts/deploy.sh` usage, rollback, cutover, "never build or restart from the
  dev checkout". Note in README if it documents deploy.

### Claude's Discretion
- Script structure (shared functions file vs. inline), exact log format, health-check timing.

</decisions>

<specifics>
## Specific Ideas

- Facts observed 2026-12-20 (read-only): unit at /etc/systemd/system/mustangmation.service (User=smudoshi,
  WorkingDirectory=dev checkout, EnvironmentFile=.apikeys, NODE_ENV=production, PORT=3100, STUDIO_BIND_HOST=127.0.0.1,
  DATA_DIR=<checkout>/data/production); drop-ins 20-database.conf (EnvironmentFile=/etc/mustangmation/database.env) and
  30-settings-key.conf (EnvironmentFile=/etc/mustangmation/settings.env, STUDIO_TRUST_PROXY=1).
  data/production = 32 MB (backups/, renders/, workspace.migrated-*.json). Backup timer is NOT installed.
  `.apikeys` keys: GEMINI_API_KEY OPENAI_API_KEY ELEVENLABS_API_KEY DEEPGRAM_API_KEY RUNWAYML_API_SECRET MCP_API_TOKEN.
  `.env` keys: STUDIO_ORIGIN STUDIO_TRUST_PROXY STUDIO_SECURE_COOKIES STUDIO_DEV_GATE_PASSWORD STUDIO_DEV_PROXY_AUTH
  MCP_API_TOKEN ZERNIO_API_KEY. `/api/health` exists (server/registerRoutes.ts). No shellcheck installed: verify
  scripts with `bash -n` and the `--dry-run` paths.
- Sudo is `sudo -A` (NOPASSWD sudoers on this host).
- Tests: add a small node/tsx test or bats-free shell test only if cheap; at minimum exercise `deploy.sh --dry-run`
  against a temp `DEPLOY_ROOT` override (make the root configurable via env, default `/srv/mustangmation`) so the
  build/switch/prune logic can be run end-to-end in a scratch directory with `--no-restart`.

</specifics>

<canonical_refs>
## Canonical References

- HANDOFF.md (deploy / settings key / backups sections)
- deploy/systemd/mustangmation-backup.service, deploy/postgres/provision.sql
- ~/.claude/memory/project_mustangmation_deploy.md (host facts; read-only reference)

</canonical_refs>
</content>
</invoke>
