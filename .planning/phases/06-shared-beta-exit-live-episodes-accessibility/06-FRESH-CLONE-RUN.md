# Phase 6 fresh-clone second-machine run (06-10)

- **Date:** 2026-12-19
- **Source:** git bundle of branch commit `517f439` (identical objects to a GitHub clone of that commit; no push). The GitHub-clone proof is queued for 06-15.
- **Host:** Docker 29.2.0, Compose v5.0.2 (kylo-ren).
- **Second machine (inside the container):** ubuntu:24.04, Docker 29.1.3, Compose 2.40.3, Node v22.24.0 (tarball sha256 verified) for the test runner only. Image FFmpeg: 5.1.9 (Debian bookworm).
- **Duration of the passing run:** about 4.5 minutes (image build 59 s, acceptance 19 s, bind-mount check about 90 s).
- **Runs:** 4 of the maximum 5. Runs 1-3 failed on one product defect (below), run 4 passed. Result line: `FRESH CLONE RESULT: PASS`.

## Steps (passing run 4)

| Step | Marker (DOC/HARNESS) | Doc reference | Result |
| --- | --- | --- | --- |
| 1 Docker engine in a bare Ubuntu 24.04 | HARNESS | Docker is the prerequisite of the Docker path | PASS |
| 2 Clone from the bundle | HARNESS | n/a | PASS |
| 3a Copy `.env.example`, set `POSTGRES_PASSWORD` | DOC | README.md:20 "set `POSTGRES_PASSWORD` in `.env` (URL-safe characters; copy `.env.example` first)" | PASS |
| 3b Set `STUDIO_SETTINGS_KEY` | DOC | README.md:20 "also set `STUDIO_SETTINGS_KEY` (`openssl rand -hex 32`)" | PASS |
| 3c Create the first admin | DOC | docker-compose.yml:49 (command in the comment above `command`) | PASS: "One-time setup link" printed |
| 3d `docker compose up --build -d` | DOC | README.md:20 | PASS |
| 4 Health, invite acceptance, `compose ps` | HARNESS | n/a | PASS (postgres healthy, studio healthy) |
| 5 `e2e/acceptance.spec.ts` against `http://localhost:3000` (external mode) | HARNESS | n/a | PASS, 1 passed (19.3 s): Topic 013 master, eleven file checks, survives reload |
| 6 Bind-mount check | DOC | README.md:20 "To keep data in a host folder, set `MUSTANGMATION_DATA_MOUNT=./data` and ... `MUSTANGMATION_UID`/`MUSTANGMATION_GID`" | PASS |

## Doc gaps

| # | Run | Step | Symptom | Doc fix (file:line, commit) |
| --- | --- | --- | --- | --- |
| none | 1-4 | all | No undocumented step was needed; every DOC step worked as written. | n/a |

## Product defect found and fixed (not a doc gap)

| Run | Symptom | Cause | Fix |
| --- | --- | --- | --- |
| 1-3 | Acceptance: "Master failed file QA", log `file QA measurement failed check=loudness` | `ebur128=peak=true:framelog=quiet`: FFmpeg 5.1 in the Docker image rejects the named value `quiet` (Phase 5 research assumption A4 was wrong). Every render from the Compose image would have failed QA. | `framelog=-8` (the numeric AV_LOG_QUIET value) in `server/fileQa.ts` and `server/headlessAudio.integration.ts`, commit 517f439. Unit and integration tests pass on host FFmpeg 8. |

Runs 2 and 3 added failure evidence capture (studio logs, Playwright context, in-container ffmpeg diagnostic) to `inner.sh`.

## Bind mount (D-11), from bind-mount-check.log

- `PASS uid=1000`: files under the mount owned 1000:1000, render MP4 and scheduled backup JSON present, acceptance spec passed.
- `PASS uid=1001`: same with `MUSTANGMATION_UID/GID=1001` and a mount owned by 1001.
- `PASS negative`: a root-owned mount with UID 1001 made the studio exit with `refused to start: DATA_DIR /app/data is not writable by this process (uid 1001 ...`, no stack trace.

## Host isolation evidence

- Container before/after name lists: identical (41 entries, `diff` empty). No `mm-freshclone-*` container remains.
- Volume before/after lists: identical (70 entries, `diff` empty).
- Port 3100 listener before/after: identical (same PID 10513).
- The run container had no host Docker socket, no published ports and no host network; its Docker daemon and volumes lived in an anonymous volume removed by `--rm`.
- Not captured: the production checkout's `git status`, because the worktree sandbox forbids git commands against it. Nothing in the scripts touches that path (grep confirmed none of `/home/smudoshi`, `/etc/mustangmation`, `3100` in `run.sh`).
- Side effect: `ubuntu:24.04` was pulled into the host image cache (an image, not a container or volume).

Final GitHub-clone proof: pending 06-15 (after merge to main).
