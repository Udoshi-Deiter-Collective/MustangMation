---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 08
subsystem: deployment
tags: [docker, bind-mount, uid, startup-guard, systemd, runbook]
requires: [06-04]
provides:
  - assertDataDirWritable startup refusal
  - configurable container UID/GID
  - scripts/bind-mount-check.sh (isolated Docker only)
  - systemd ordering drop-in (repo only)
affects: [06-10, 06-15]
key-files:
  created:
    - server/dataDirCheck.ts
    - server/dataDirCheck.test.ts
    - scripts/bind-mount-check.sh
    - deploy/systemd/mustangmation.service.d/40-postgresql-order.conf
  modified: [server.ts, Dockerfile, docker-compose.yml, .env.example, HANDOFF.md, README.md, DEVELOPMENT_CHECKLIST.md]
decisions:
  - Probe-file write test (not stat/access) so read-only mounts and ACLs are caught
  - node --import tsx replaces npx everywhere in the image and compose
metrics:
  tasks: 3
  completed: 2026-12-19
requirements: [EPIS-04, EPIS-03]
---

# Phase 6 Plan 08: Bind-mount UID support and runbook corrections Summary

The studio now refuses to start with a one-line message when DATA_DIR (or an existing renders/backups/workspaces subdirectory) is not writable, compose runs under `MUSTANGMATION_UID:GID`, and the runbook records Phase 5 as deployed and the reviewed systemd ordering drop-in.

## Commits
- 97e1d21: startup data-directory check, 5 unit tests, wired into server.ts after `assertNoProviderEndpointOverride()` and before `getSql()`
- a218e5b: Dockerfile/compose/.env.example UID support, `scripts/bind-mount-check.sh`
- 46858c6: HANDOFF (Phase 5 deployed, systemd ordering, bind-mount section), README, checklist, drop-in file

## Verification
- `npm run lint`, `npm run build` pass; `npm test`: 1165 pass, 0 fail (a first run during concurrent Docker work showed 72 failures; not reproducible on a clean rerun, treated as load flakiness of scratch-DB tests).
- Real server start against a 0500 DATA_DIR: single refusal line, no stack trace, non-zero exit.
- Host smoke: image built, run `--user 1001:1001` against a uid 1000 temp dir printed "not writable by this process (uid 1001, gid 1001); it is owned by uid 1000", exit 1. Image removed, temp dir removed. No `mustangmation-*` containers existed before or after; no compose stack was started.
- `docker compose config` renders `user: 1000:1000` and `HOME: /tmp`; the script refuses without `MM_ISOLATED_DOCKER=1`.
- The full UID 1000/1001 runtime proof and negative compose leg were NOT run here (isolated daemon only); they are for 06-10. The script depends on 06-10 adding external-target mode to e2e/acceptance.spec.ts. shellcheck is not installed; only `bash -n` was run.

## Deviations
**[Rule 1 - Bug] Image unreadable for non-1000 UIDs.** The host smoke failed with EACCES on `/app/package.json`: COPY preserves build-context modes (umask 0007 gives 660), so any UID other than node could not read the app. Added `RUN find /app -path /app/data -prune -o -exec chmod a+rX {} +` before `USER node`. Commit a218e5b.

## Not done by design
- Drop-in not installed under /etc; no systemctl was run. Checklist lines 35/239 left unticked for 06-10.
- STATE.md and ROADMAP.md untouched.

## Self-Check: PASSED
