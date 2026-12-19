---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 10
subsystem: install-proof
tags: [docker, fresh-clone, playwright, bind-mount, ffmpeg]
requires: [06-08]
provides:
  - scripts/fresh-clone/run.sh and inner.sh (isolated second-machine run)
  - Playwright external-target mode (E2E_BASE_URL)
  - Passing fresh-clone run record (EPIS-03, EPIS-04)
affects: [06-15]
key-files:
  created:
    - scripts/fresh-clone/run.sh
    - scripts/fresh-clone/inner.sh
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-FRESH-CLONE-RUN.md
  modified:
    - playwright.config.ts
    - e2e/global-teardown.ts
    - server/fileQa.ts
    - server/headlessAudio.integration.ts
    - DEVELOPMENT_CHECKLIST.md
key-decisions:
  - "ebur128 framelog uses the numeric -8 (AV_LOG_QUIET) because FFmpeg 5.1 in the Docker image rejects the name quiet"
duration: ~1h (4 runs of 4-5 min each)
completed: 2026-12-19
---

# Phase 6 Plan 10: Fresh-clone second-machine proof Summary

A privileged ubuntu:24.04 container with its own Docker daemon cloned a git bundle of the branch, followed only the README and compose steps, passed the Playwright acceptance spec against the bundled-PostgreSQL stack, and passed the UID 1000 / UID 1001 / wrong-owner bind-mount check (run 4 of 5, `FRESH CLONE RESULT: PASS`).

## Tasks

| Task | Commit |
| --- | --- |
| 1 Playwright external mode, run.sh, inner.sh | b4d28e8 |
| (harness) failure evidence capture and ffmpeg diagnostic | aff7f92, f14347a |
| 2 product fix found by the run | 517f439 |
| 2 run record and checklist ticks | d2e0a57 |

## Deviations from Plan

**1. [Rule 1 - Bug] Loudness QA failed on every render in the Docker image**
- **Found during:** Task 2, runs 1-3
- **Issue:** `ebur128=...:framelog=quiet` is rejected by Debian bookworm FFmpeg 5.1 ("Unable to parse option value quiet"), so the master always failed file QA ("loudness not measured"). Phase 5 research assumption A4 (bookworm FFmpeg supports the option) was wrong; the host FFmpeg 8 hid it.
- **Fix:** `framelog=-8` in `server/fileQa.ts` and `server/headlessAudio.integration.ts`; fileQa unit tests (17) and the headlessAudio/fileQa integration tests (19) pass on host FFmpeg 8, and run 4 passes on 5.1.
- **Commit:** 517f439

**2. [Rule 3 - Harness] Failure evidence capture** added to inner.sh (runs 2 and 3) to find the cause above.

Doc gaps: none. Every DOC step worked as written, so no README/HANDOFF edits were needed (the checklist was updated).

## Verification

- `npm run lint`: pass. `npm test`: 1165 pass, 0 fail. `npx playwright test --list`: 39 tests in both modes; external mode refuses port 3100 (verified).
- `npm run build` not run (no frontend code touched).
- Fresh-clone run: acceptance 1 passed; bind-mount `PASS uid=1000`, `PASS uid=1001`, `PASS negative`.

## Host isolation

Container list, volume list and the :3100 listener (PID 10513) were identical before and after; no `mm-freshclone-*` container remains and the temp dirs were removed. Not captured: the production checkout's git status (the sandbox forbids git against it; no script touches it). Side effect: the `ubuntu:24.04` image was pulled into the host image cache.

## Known items

- The inner.sh DOC markers are 6; the harness steps are marked HARNESS. inner.sh also tolerates the compose `container_name` entries because they live in the inner daemon.
- DEVELOPMENT_CHECKLIST line 208 (second-machine fresh clone) is annotated but left unticked until the GitHub-clone proof in 06-15.
- STATE.md and ROADMAP.md were not updated, per the orchestrator's instruction.

## Self-Check: PASSED

Files exist (scripts/fresh-clone/*.sh, 06-FRESH-CLONE-RUN.md); commits b4d28e8, aff7f92, f14347a, 517f439, d2e0a57 are in `git log`.
