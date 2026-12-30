---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: in-progress
stopped_at: Studio workflow live at cfc85a0. No social publishing test authorized.
last_updated: "2026-12-27T11:30:30.000Z"
last_activity: 2026-12-27 -- Deployed workflow, verified live provider jobs and confirmed Remotion
progress:
  total_phases: 8
  completed_phases: 5
  total_plans: 102
  completed_plans: 96
  percent: 94
---

# Project State

## Project Reference

See: [.planning/PROJECT.md](./PROJECT.md) (updated 2026-12-25)

**Core value:** An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work.
**Current focus:** Human testing of the one-button Generate video (`docs/TESTING_GUIDE.md`), then Phase 6 checkpoints `06-12` to `06-17`

## Current Position

Phase: 6
Plan: 06-12 (checkpoint)
Status: Production runs `cfc85a0` from the local release/studio-workflow branch as of 2026-12-27 11:30 UTC. Migration 0014 applied. The running service confirmed Remotion. The provider trials and release checks are recorded in [the live run](./phases/06.1-one-action-video-narration-first-timing-remotion-preview-and/06.1-LIVE-RUN.md). See [the workflow checklist](../docs/STUDIO_WORKFLOW.md). Data lives in `/var/lib/mustangmation` and secrets in `/etc/mustangmation/*.env`. Deploy with `scripts/deploy.sh [--migrate]`. Phase 06.1 (one-button Generate video, Remotion preview and render) merged in PRs #45–#47: 15 of 22 plans are complete; 12, 13, 14, 18, 20, 21 and 22 shipped in reduced or different form or are partial (notes in ROADMAP.md). Phase 6 checkpoints `06-12` to `06-17` need the operator.
Last activity: 2026-12-26 — Reconciled STATE.md and ROADMAP.md with `main`

Progress: Phases 1–5 complete and deployed; Phase 6 is `11/17`; inserted Phase 06.1 is deployed with the gaps above. Live publishing verification, direct-adapter analytics and the compiled runtime image remain open.

## Visual Snapshot (2026-12-25)

Captured from an isolated, credential-free build (`1440×900`, Emberline light theme) with Topic 013 rendered headlessly through all 11 measured file checks:
- [Login](../docs/screenshots/01-login.png) · [Studio Home](../docs/screenshots/02-studio-home.png)
- [Stage 1 — The List](../docs/screenshots/03-stage1-the-list.png) · [Stage 2 — Script Writer](../docs/screenshots/04-stage2-script-writer.png) · [Stage 3 — Animator](../docs/screenshots/05-stage3-animator.png) · [Stage 4 — Video Producer](../docs/screenshots/06-stage4-video-producer.png) · [Stage 5 — Publisher & Monitor](../docs/screenshots/07-stage5-publisher-monitor.png)
- [Video Catalogue](../docs/screenshots/08-video-catalogue.png) · [Schedule & Calendar](../docs/screenshots/09-schedule-calendar.png) · [Analytics](../docs/screenshots/10-analytics.png) · [Admin](../docs/screenshots/11-admin.png)

## Performance Metrics

**Velocity:**

- Total plans completed: 111 / 124 planned (Phases 1–6 and 06.1)
- Database migrations in the repository: 13 (`0001_initial.sql` through `0013_presenter_image.sql`)

**By Phase:**

| Phase | Plans | Total | Status |
|-------|-------|-------|--------|
| 1. Observability, Acceptance Harness & Housekeeping | 8 | 8 | Complete (2026-12-17) |
| 2. Transactional Storage | 15 | 15 | Complete (2026-12-17) |
| 3. Identity, Secrets & Access Control | 20 | 20 | Complete (2026-12-17) |
| 4. Durable Jobs & Artifact Provenance | 22 | 22 | Complete (2026-12-18) |
| 5. Editorial Integrity & Measured File QA | 20 | 20 | Complete (2026-12-19) |
| 6. Shared Beta Exit — Live Episodes & Accessibility | 11 | 17 | In Progress (06-12..06-17 checkpoints pending) |
| 06.1 One-Action Video | 15 | 22 | Deployed; scope gaps in ROADMAP.md |

## Accumulated Context

### Decisions

- Storage: PostgreSQL 16+ (`studio` schema, 13 migrations); prod = host PG on `kylo-ren` with least-privilege runtime role
- Phase 6 is the shared-beta exit gate; Phases 7–8 (Milestone C) require explicitly authorized live accounts
- CI is the merge gate; branch protection out of scope (GitHub free plan)
- Publish gates simplified to two only (2026-12-24): approved storyboard before rendering, and a current master passing all 11 measured file checks before publishing; Stage 3/5 claims check (`Review` / `Skip claims`) is optional and non-blocking
- Whole-video one-pass generation supported across Runway, Higgsfield, fal.ai, Google Omni, and OpenArt (Stage 3 generates picture; Stage 4 adds voiceover, captions, and brand mark); per-scene clips and local 2.5D templates remain available
- Publishing transport: per-user Zernio credentials (`Account → Zernio`, migration `0010`, no shared-key fallback) alongside direct YouTube/TikTok/Meta adapters
- UI: Emberline is the only design system. AI Canvas Andromeda (MIT) widgets are vendored under `src/components/aicanvas/` and styled through the `--andromeda-*` → Emberline token bridge
- Production runs from immutable release dirs behind `/srv/mustangmation/current`, with `/etc/mustangmation/*.env` for secrets and `/var/lib/mustangmation` for data; deploy only with `scripts/deploy.sh` (cut over 2026-12-20; observed release `cfc85a0`)
- Work folders: create git worktrees inside `work_folder/` at project root (PR #41)

### Pending Todos

- Give the first testers `docs/TESTING_GUIDE.md`
- Decide which Phase 06.1 gaps to close: parity test (18), `canvas` code default (21), live-run record and a paid Presenter video (22)
- Run Phase 6 operator checkpoints: `06-12` (live import/export), `06-13` (provider failure drill live retries), `06-14` (Orca screen-reader pass), `06-15` (GitHub fresh-clone proof), `06-16` (two live production episodes), `06-17` (3–5 editor usability run)
- Optional: daily `pg_dump` of the `mustangmation` database (cluster backup is weekly; studio exports every 5 min)

### Blockers/Concerns

- Runway API credit balance is 0 (affects Runway clip/video generation tests)
- Paid generation: Google Omni made a real 30 s film (commit `0d78af5`); no record of a paid end-to-end run on fal.ai Presenter, Higgsfield or OpenArt
- Publishing platform credentials (direct adapters and Zernio) have not yet been live-published against authorized social accounts (Phase 7)
- Retire legacy `data/production`, `.apikeys` and `.env` in the dev checkout once the release layout has run cleanly for a while (left as rollback path)
- Zernio keys pasted in chat on 2026-12-20 and 2026-12-22: ensure the first is revoked and the second rotated (shared `ZERNIO_API_KEY` already removed from production)

### Quick Tasks & Feature Merges Completed

| # | Description | Date | Commit / PR | Directory |
|---|-------------|------|-------------|-----------|
| 261220-i8z | Integrate Zernio as a publishing transport | 2026-12-20 | `486d200` (PR #17) | [261220-i8z](./quick/261220-i8z-integrate-zernio-as-a-publishing-transpo/) |
| fast | Move Zernio settings into Admin → Studio & Automation | 2026-12-20 | `b555321` (PR #17) | — |
| 261220-emb | Emberline UX upgrades, Waves 0–4 | 2026-12-20 | `17412f2` (PR #17) | [261220-emb](./quick/261220-emb-emberline-ux-waves-0-4/) |
| 261220-jdm | Separate production deploy from dev checkout (cutover 2026-12-20) | 2026-12-20 | `29b09a5` (PR #18/#19) | [261220-jdm](./quick/261220-jdm-separate-production-deploy-from-dev-chec/) |
| PR #20–#26 | Calendar scheduling (0009), multi-format topic import/delete, Stage 1 pillar strip, split Video Catalogue & Analytics, external master thumbnails & monitor | 2026-12-21–22 | `27297af`..`7860d67` | — |
| 261222-nlk | Per-user Zernio credentials (migration 0010, deployed) | 2026-12-22 | `6d76dad` (PR #27) | [261222-nlk](./quick/261222-nlk-per-user-zernio-credentials/) |
| 261222-tel | Automatic Stage 5 telemetry from Zernio (deployed) | 2026-12-22 | `23dd58e` (PR #28) | [261222-tel](./quick/261222-tel-zernio-post-telemetry/) |
| 261222-slj | Skippable Stage 4A voiceover; restore uploaded masters (merged & deployed) | 2026-12-22 | `93ffc1c` (PR #29) | [261222-slj](./quick/261222-slj-skip-voiceover-restore-upload/) |
| 261222-vdl | Delete button on master versions in 4C; publish lock protection (merged & deployed) | 2026-12-22 | `b6b4f31` (PR #30) | [261222-vdl](./quick/261222-vdl-delete-master-versions/) |
| 261222-pub | Publish outcome clarity — what is live vs pending and how to finish (merged & deployed) | 2026-12-22 | `51c6f37` (PR #40) | [261222-pub](./quick/261222-pub-publish-outcome-clarity/) |
| 261223-vgn | Video generation from approved storyboard (Google Omni) & Visual Style Registry (0011, deployed) | 2026-12-23 | `36a36a7` (PR #31–#35) | [261223-vgn](./quick/261223-vgn-video-generation/) |
| PR #36–#37 | Stage 2 export manifest modal & Stage 2D video style selection | 2026-12-23 | `09c027d`, `925266d` | — |
| 261223-x9a | Whole-video one-pass mode in Stage 3 (migration 0012, merged & deployed; no paid call yet) | 2026-12-24 | `a36833a` (PR #38) | [261223-x9a](./quick/261223-x9a-generate-whole-video-in-one-pass/) |
| 261224-1vp | Whole videos from Higgsfield, fal.ai, Google Omni, OpenArt & Runway (merged & deployed; no paid call yet) | 2026-12-24 | `6b96357` (PR #38) | [261224-1vp](./quick/261224-1vp-more-video-providers/) |
| 261224-eoe | Remove claims gate (two gates only), Find sources, unified StageActionBar, publish-first Stage 5 (merged & deployed) | 2026-12-24 | `62a3e8b` (PR #39) | [261224-eoe](./quick/261224-eoe-remove-claims-gate-and-simplify-publish/) |
| 261224-rec | Reconcile Phase 6 plans 01–11 onto `main`; optional claims check (`Review` / `Skip claims`); deployed `d2a3711` | 2026-12-24 | `d2a3711` (PR #40) | [261224-eoe](./quick/261224-eoe-remove-claims-gate-and-simplify-publish/) |
| PR #41 | Keep git worktrees inside `work_folder/` and record 2026-12-24 deploy | 2026-12-24 | `fd8f886` (PR #41) | — |
| 261225-buq | Configure fal.ai video API, validate queue links, stop polling on permanent errors (local HTTP 200 verified) | 2026-12-25 | `4242275`, `fed78c7` | [261225-buq](./quick/261225-buq-configure-fal-video-api/) |
| 261225-bnh | Stage 2: Export manifest button back in the bottom action bar (merged & deployed `bee9fd0`) | 2026-12-25 | `42b8a7d` (PR #42) | [261225-bnh](./quick/261225-bnh-stage-2-export-manifest-button-back-in-t/) |
| 261225-ecw | Generalize the starter library, audience, prompts and sample episodes | 2026-12-25 | local | [261225-ecw-generalize-studio-topics-and-audience](./quick/261225-ecw-generalize-studio-topics-and-audience/) |
| 261230-psl | Pipeline pass: next step always bottom right (Write script, Export script, Generate video), picture chosen once in Stage 4, one name per action | 2026-12-30 | branch `fix/pipeline-streamline` | — |

## Session Continuity

Last session: 2026-12-26
Stopped at: Planning records reconciled after Phase 06.1; next = human testers, then checkpoint 06-12
Resume file: `.planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-12-PLAN.md`
