---
phase: quick-261220-jdm
plan: 01
subsystem: deploy
tags: [deploy, systemd, release-directories, rollback, cutover]
key-files:
  created:
    - scripts/deploy-lib.sh
    - scripts/deploy.sh
    - scripts/deploy-selftest.sh
    - scripts/deploy-cutover.sh
    - deploy/systemd/mustangmation.service
  modified:
    - deploy/systemd/mustangmation-backup.service
    - package.json
    - HANDOFF.md
decisions:
  - "Release dirs built from git archive; current switched with ln -sfn + mv -T; ProtectSystem=strict left commented (claude CLI writes ~/.claude)"
  - "Cutover reads .apikeys/.env with a strict parser (never source); denylist excludes ZERNIO_API_KEY; .apikeys wins on duplicate keys"
metrics:
  completed: 2026-12-20
---

# Quick 261220-jdm: Separate production deploy from the dev checkout

Production can now run from immutable `/srv/mustangmation/releases/<sha>` behind an atomic `current` symlink, with secrets only from `/etc/mustangmation/*.env` and data in `/var/lib/mustangmation`. Tooling is written and tested. **Cutover applied 2026-12-20 17:48 EST** (see "Cutover record" below).

## Commits (branch chore/separate-prod-deploy, base fb4c832)

- fbfbb46 feat(deploy): release-directory deploy script with rollback and selftest
- 8c5b0c3 feat(deploy): one-time cutover script and release-layout systemd unit
- 62129f4 docs(deploy): release-directory deploy, rollback and cutover runbook

## Verification

- `npm run lint` clean; `npm test` 1141 pass / 0 fail; `npm run test:deploy` 40 pass / 0 fail; `bash -n` clean on all four scripts; `npx vite build` to a scratch outDir OK (worktree has no dist/).
- Real scratch e2e (DEPLOY_ROOT under scratchpad, real `npm ci` + `vite build`): build #1 about 10 s total (npm cache warm), release sizes 343 MB (c645f06) and 400 MB (fb4c832). Switch, `--rollback`, reuse ("already current"), and prune (DEPLOY_KEEP=1 keeps current + previous) behaved correctly. No peer-dep problem, so no `--legacy-peer-deps`.
- Release contents: no `.env`, `.apikeys` or `data/`; `dist/index.html` present; files read-only; 8 migration files; `dotenv.config()` with no `.env` exits 0; `node --import tsx` works from the release.
- `deploy.sh --dry-run` against `/srv/mustangmation` printed the steps and created nothing; selftest has a tripwire `sudo` on PATH that was never called.
- Scratch trees deleted after the run.

## Data-path check (code only; no DB connection)

- `studio.artifact_versions.filename` (and `render_artifacts`) is constrained to `^[A-Za-z0-9._-]{1,140}$`, so it cannot hold a directory. Files resolve through `resolveConfinedPath(getDataDir() ...)` (`storage.ts`: `getRendersRootDir`, `getTopicRenderDir`, `resolveArtifactFilePath`), where `getDataDir` = `DATA_DIR` or `<cwd>/data`. The DB therefore stores filenames relative to DATA_DIR, not absolute paths.
- Not fully provable from code: the jsonb `value` columns (`topics`, `runs`, `render_artifacts`, `workspace_sections`, ...) could hold an absolute path inside a document. Read-only check for the orchestrator (run via the claude_dev/app role, not by me):

```sql
select 'topics' t, count(*) from studio.topics where value::text like '%/home/smudoshi/%'
union all select 'runs', count(*) from studio.runs where value::text like '%/home/smudoshi/%'
union all select 'render_artifacts', count(*) from studio.render_artifacts where value::text like '%/home/smudoshi/%'
union all select 'workspace_sections', count(*) from studio.workspace_sections where value::text like '%/home/smudoshi/%'
union all select 'artifact_versions', count(*) from studio.artifact_versions where filename like '%/%';
```

All zeros means the move is safe.

## Runtime write locations

DATA_DIR (renders, backups, workspace, admin-settings files, scene clips), `os.tmpdir()` (reference uploads in `pipelineRoutes`, `headlessAudio`/renderer work dirs, backup restore; covered by PrivateTmp), and `/home/smudoshi/.claude` via the `claude` CLI (`server/claudeCli.ts`). That last one is why `ProtectSystem=strict` is commented in the unit. The release dir is never written at runtime.

## Dry-run of deploy-cutover.sh (secrets redacted by construction; key names only)

Run with fixture secrets (dummy values, same key names as production per CONTEXT) in the scratchpad via `SECRETS_DIR`, because I was told not to read the real `.apikeys`/`.env`. Everything else was real: the installed unit, free space and the size of `data/production` (stat metadata only).

```
installed unit: WorkingDirectory=/home/smudoshi/Github/UDC/Mustangmation
                EnvironmentFile=.../Mustangmation/.apikeys
                Environment=DATA_DIR=.../Mustangmation/data/production
app.env would contain 10 key(s): GEMINI_API_KEY OPENAI_API_KEY ELEVENLABS_API_KEY DEEPGRAM_API_KEY
  RUNWAYML_API_SECRET MCP_API_TOKEN(.apikeys wins over .env) STUDIO_ORIGIN STUDIO_SECURE_COOKIES
  STUDIO_DEV_GATE_PASSWORD STUDIO_DEV_PROXY_AUTH
EXCLUDED ZERNIO_API_KEY (.apikeys and .env), STUDIO_TRUST_PROXY (.env; set by drop-in 30)
WARN: .env key SOMETHING_ELSE not on the allow-list (fixture-only key)
data source: 27 files, 36430630 bytes (no admin-settings.key warning)
free space: 1584197 MB on /srv and /var/lib (need about 434 MB)
/etc/mustangmation and drop-ins: root-only, verified at --apply
DRY-RUN complete: nothing created, no sudo used.
```

Full text: `/tmp/claude-1000/s/505129885659/scratchpad/jdm-cutover-dry.txt`. Zero occurrences of the dummy values in the output.

## Deviations from plan

- The plan said "commit on feature/zernio-publishing" and "HEAD not on main"; the worktree is `chore/separate-prod-deploy` at main (fb4c832), so `origin/main` equals HEAD and the "HEAD is off-main" selftest case uses a dangling `git commit-tree` commit instead.
- Added `DEV_CHECKOUT`, `SECRETS_DIR`, `DATA_SRC`, `DATA_DEST`, `UNIT_PATH` env overrides to the cutover script (defaults match the plan) so it can be tested without touching the real checkout.
- Cutover `--apply` refuses (before stopping anything) if `data/production/admin-settings.key` exists; the plan only called for a dry-run warning.
- Step 6 uses `systemctl restart` rather than `start` so a re-run with an already-running service picks up the new unit.

## Known limitations / operator decisions before `--apply`

1. The default `--ref` is `origin/main` (fb4c832 after fetch). The service today serves whatever the dev checkout's `dist/` holds (a feature-branch build went live on 2026-12-20); decide that origin/main is the intended first release, or pass `--ref`.
2. Run the data-path SQL above (expect all zeros) and run the real dry-run yourself (`scripts/deploy-cutover.sh` with no env overrides); I did not read the real `.apikeys`/`.env`, so key-name parity and `.env` value-quoting warnings are unverified. `.env` values are copied raw into `app.env` (systemd quote rules, not dotenv's); the script warns on whitespace in `.env` values.
3. `--apply` needs `/etc/mustangmation/database.env` and `settings.env` plus the two drop-ins to exist (not checkable without sudo). The cutover script does not validate them.
4. If `admin-settings.key` exists in `data/production`, resolve it first (the server refuses to start with it).
5. Rolling back from the cutover serves the dev checkout and old data again; writes made after cutover are not in the old data.
6. Downtime: service is stopped during the data copy (about 36 MB) and restarted.
7. ProtectSystem=strict and a dedicated service user remain follow-ups.
8. `deploy.sh` run from the real checkout builds and `npm ci`s only inside `/srv/mustangmation/releases/.tmp-*`, never in the checkout.

Command for the orchestrator after approval: `cd <repo checkout containing these scripts> && scripts/deploy-cutover.sh --apply` (merge this branch first, or run from the worktree with `DEV_CHECKOUT=/home/smudoshi/Github/UDC/Mustangmation`).

## Known Stubs

None.

## Self-Check: PASSED

Files and commits verified present (fbfbb46, 8c5b0c3, 62129f4).

## Cutover record (2026-12-20)

The operator approved the cutover, and the orchestrator ran `DEV_CHECKOUT=/home/smudoshi/Github/UDC/Mustangmation scripts/deploy-cutover.sh --apply` from main `29b09a5`, which is PR #18 merged on top of `0a63167`. CI was green on `0a63167`.

**Checks before applying:**
- The dry-run with no overrides listed 10 `app.env` key names and excluded `ZERNIO_API_KEY` and `STUDIO_TRUST_PROXY`.
- The data-path SQL returned zero for all five checks, and a whole-row scan of every `studio` table found no `Github/UDC/Mustangmation` path.
- `database.env`, `settings.env` and both drop-ins were confirmed present with `sudo -A ls`.
- No new migrations: the database was already at 0008.

**Result:**
- Release `29b09a5…` was built in about 6 s.
- `app.env` was written with 10 keys.
- 27 files (36,430,630 bytes) were copied and verified by checksum.
- The old unit is saved as `/etc/mustangmation/mustangmation.service.bak-20261220T224811Z`.
- The health check passed 2 s after the restart, so downtime was about 3 s.

**Verified after the cutover:**
- The process cwd is the release dir, with `DATA_DIR=/var/lib/mustangmation` and no `ZERNIO_*` in its environment.
- `/` serves `index-CcmWYfQa.js` from the release.
- The public `/` and `/api/health` both return 200, and job recovery was clean.

**Issue found:** step 4 printed `comm: input is not in sorted order`. `sort` and `comm` were using different collation under a UTF-8 locale, so the check for leftover files could misfire on a re-run. It was harmless here because the destination was empty. Fixed on `fix/deploy-comm-collation` by forcing `LC_ALL=C` on both sides, in `deploy-cutover.sh` and in the migration diff in `deploy.sh`.

**Left in place for manual retirement** once the new layout has run cleanly: `data/production`, `.apikeys` and `.env` in the dev checkout.
