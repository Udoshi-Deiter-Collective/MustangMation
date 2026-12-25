---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: phase-complete
stopped_at: Everything reconciled on main; next is checkpoint 06-12
last_updated: "2026-12-22T22:40:00.000Z"
last_activity: 2026-12-24 -- Phase 6 plans 01-11 merged; optional claims check added (deployed, release d2a3711)
progress:
  total_phases: 8
  completed_phases: 5
  total_plans: 102
  completed_plans: 96
  percent: 94
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-12-16)

**Core value:** An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work.
**Current focus:** Phase 6 — Shared Beta Exit (plans 01-11 merged 2026-12-24; next is 06-12, the live import/export session, which needs the operator)

## Current Position

Phase: 6
Plan: 06-12 (checkpoint)
Status: Production runs from immutable release directories. `/srv/mustangmation/current` points at `29b09a5`, which is main with PR #17, PR #18 and the Antigravity navigation commit 0a63167. Data is in `/var/lib/mustangmation`, secrets in `/etc/mustangmation/app.env`. Future deploys use `scripts/deploy.sh [--migrate]`, run from any checkout; builds in the dev checkout no longer reach production. Phase 6 plans 01-11 are merged; 06-12 to 06-17 are live checkpoints that need the operator.
Last activity: 2026-12-24 - Reconciled every branch onto main: Phase 6 plans 01-11 (accessibility, startup checks), the optional claims check (Review / Skip claims). Deployed as release d2a3711; the PostgreSQL startup-order drop-in is installed.

Progress: 5/8 phases merged and deployed (Phase 5 at c645f06). Phase 6-8 UI groundwork landed early in 261220-emb (UI only; no Phase 6-8 requirement is closed by it).

## Performance Metrics

**Velocity:**

- Total plans completed: 85
- Average duration: -
- Total execution time: 0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| 1 | 8 | - | - |
| 2 | 15 | - | - |
| 3 | 20 | - | - |
| 4 | 22 | - | - |
| 5 | 20 | - | - |

## Accumulated Context

### Decisions

- Storage: PostgreSQL (Phase 2, D-01); prod = host PG on kylo-ren with least-privilege runtime role
- Phase 6 is the shared-beta exit gate; Phases 7-8 (Milestone C) require explicitly authorized live accounts
- CI is the merge gate; branch protection out of scope (free plan)
- Master assembly stays on local templates; cloud clips remain separate assets
- Publishing transport: Zernio is an alternative to the direct adapters; it becomes the default when ZERNIO_API_KEY is set, and a value saved in Admin overrides the default (261220-i8z)
- UI: Emberline is the only design system. AI Canvas Andromeda (MIT) widgets are vendored under src/components/aicanvas/ and styled through the --andromeda-* → Emberline token bridge. The Premium "AI Agent UI" patterns are ported natively, not bought (261220-emb)
- Production runs from immutable release dirs behind a `current` symlink, with /etc for secrets and /var/lib for data; deploy only with scripts/deploy.sh (261220-jdm, cut over 2026-12-20)

### Pending Todos

- Browser spot-check on production after the cutover: sign in, Admin credential statuses unchanged, a small edit in two browsers persists in both ([SU])
- Optional: daily `pg_dump` of the `mustangmation` database (cluster backup is weekly; studio exports every 5 min)

### Blockers/Concerns

- Agents still share the dev working tree; builds there no longer reach production, but branch switches still disrupt the other agent. On 2026-12-20 Antigravity also pushed 0a63167 straight to main, skipping the PR gate; CI passed afterwards
- Retire `data/production`, `.apikeys` and `.env` in the dev checkout once the release layout has run cleanly for a while (the cutover left them in place as the rollback path)
- Zernio keys were pasted in chat on 2026-12-20 and 2026-12-22: revoke the first and replace the second. Since 261222-nlk was deployed on 2026-12-22 the second is one user's own connection; the shared ZERNIO_API_KEY was removed from production

- Runway API credit balance is 0 (affects EPIS-05 adapter exercise for clips)
- Publishing platform credentials not yet live-tested (Phase 7)
- Account limiter can lock the real admin for 15 min; revisit with named accounts (Phase 3)

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 261220-i8z | Integrate Zernio as a publishing transport | 2026-12-20 | 486d200 | [261220-i8z-integrate-zernio-as-a-publishing-transpo](./quick/261220-i8z-integrate-zernio-as-a-publishing-transpo/) |
| fast | Move Zernio settings into Admin → Studio & Automation | 2026-12-20 | b555321 | — |
| 261220-emb | Emberline UX upgrades, Waves 0-4 (Antigravity agent, recorded after the fact) | 2026-12-20 | 17412f2 | [261220-emb-emberline-ux-waves-0-4](./quick/261220-emb-emberline-ux-waves-0-4/) |
| 261220-jdm | Separate production deploy from the dev checkout (cutover applied 2026-12-20 17:48 EST, release 29b09a5) | 2026-12-20 | 62129f4 | [261220-jdm-separate-production-deploy-from-dev-chec](./quick/261220-jdm-separate-production-deploy-from-dev-chec/) |
| 261222-nlk | Per-user Zernio credentials (deployed 2026-12-22, release 6d76dad) | 2026-12-22 | 5f74882 | [261222-nlk-per-user-zernio-credentials](./quick/261222-nlk-per-user-zernio-credentials/) |
| 261222-tel | Automatic Stage 5 telemetry from Zernio (deployed 2026-12-22, release 23dd58e) | 2026-12-22 | 6c5bfb0 | [261222-tel-zernio-post-telemetry](./quick/261222-tel-zernio-post-telemetry/) |
| 261222-slj | Skippable Stage 4A voiceover; restore uploaded masters a run lost (branch only, not deployed) | 2026-12-22 | see branch | [261222-slj-skip-voiceover-restore-upload](./quick/261222-slj-skip-voiceover-restore-upload/) |
| 261222-vdl | Delete button on each master version in 4C; Saved Disk Renders removed | 2026-12-22 | see branch | [261222-vdl-delete-master-versions](./quick/261222-vdl-delete-master-versions/) |
| 261222-pub | Publishing says what is live, what is not, and how to finish | 2026-12-22 | see branch | [261222-pub-publish-outcome-clarity](./quick/261222-pub-publish-outcome-clarity/) |
| 261223-vgn | Generate video from the approved storyboard with Google Omni; visual style registry (deployed 2026-12-23, PR #31) | 2026-12-23 | see branch | [261223-vgn-video-generation](./quick/261223-vgn-video-generation/) |
| 261223-x9a | Stage 3 makes the whole video in one model pass (branch only, not deployed; no live provider call yet) | 2026-12-24 | see branch | [261223-x9a-generate-whole-video-in-one-pass](./quick/261223-x9a-generate-whole-video-in-one-pass/) |
| 261224-1vp | Whole videos from Higgsfield, fal.ai, Google Omni and OpenArt as well as Runway (no live provider call yet) | 2026-12-24 | see branch | [261224-1vp-more-video-providers](./quick/261224-1vp-more-video-providers/) |
| 261224-eoe | Remove the claims gate and extra approvals; auto-publish confirmation; topics publish themselves; Find sources; one action bar on every stage; Stage 5 reordered | 2026-12-24 | see branch | [261224-eoe-remove-claims-gate-and-simplify-publish](./quick/261224-eoe-remove-claims-gate-and-simplify-publish/) |
| 261224-rec | Reconcile all branches onto main; optional claims check with Review and Skip claims (deployed 2026-12-24, release d2a3711) | 2026-12-24 | d2a3711 | [261224-eoe-remove-claims-gate-and-simplify-publish](./quick/261224-eoe-remove-claims-gate-and-simplify-publish/) |
| 261225-bnh | Stage 2: Export manifest button back in the bottom action bar | 2026-12-25 | 42b8a7d | [261225-bnh-stage-2-export-manifest-button-back-in-t](./quick/261225-bnh-stage-2-export-manifest-button-back-in-t/) |
| 261225-buq | Configure fal video API and validate queue links | 2026-12-25 | 4242275 | [261225-buq-configure-fal-video-api](./quick/261225-buq-configure-fal-video-api/) |

## Session Continuity

Last session: 2026-12-20
Stopped at: Everything reconciled on main; next = checkpoint 06-12
Resume file: .planning/quick/261220-jdm-separate-production-deploy-from-dev-chec/261220-jdm-SUMMARY.md
