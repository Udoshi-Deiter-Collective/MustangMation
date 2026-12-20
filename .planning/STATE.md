---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: phase-complete
stopped_at: Phase 5 merged and deployed; Emberline UX Waves 0-4 and Zernio on PR #17; deploy separation (261220-jdm) planned
last_updated: "2026-12-20T16:55:00.000Z"
last_activity: 2026-12-20 -- Recorded Emberline UX Waves 0-4 (quick 261220-emb)
progress:
  total_phases: 8
  completed_phases: 5
  total_plans: 85
  completed_plans: 85
  percent: 63
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-12-16)

**Core value:** An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work.
**Current focus:** Phase 6 — Shared Beta Exit (not yet planned); PR #17 (Zernio + Emberline UX waves) awaiting merge

## Current Position

Phase: 6
Plan: Not started
Status: Phase 5 merged to main (PR #16, c645f06) and deployed; Phase 6 not planned. PR #17 (feature/zernio-publishing) carries Zernio (261220-i8z), the Admin Zernio section, and the Emberline UX Waves 0-4 (261220-emb); CI green on 17412f2 apart from the headless-render job, which was still running.
Last activity: 2026-12-20 - Recorded quick task 261220-emb: Emberline UX upgrades, Waves 0-4 (Antigravity agent)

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
- Production must stop running from the dev checkout: immutable release dirs + `current` symlink + /etc and /var/lib split (261220-jdm, planned)

### Pending Todos

- Browser spot-check on production after the cutover: sign in, Admin credential statuses unchanged, a small edit in two browsers persists in both ([SU])
- Optional: daily `pg_dump` of the `mustangmation` database (cluster backup is weekly; studio exports every 5 min)

### Blockers/Concerns

- PROD RUNS FROM THE DEV CHECKOUT: any `npm install`/`npm run build`/branch switch in ~/Github/UDC/Mustangmation goes live (happened 2026-12-20 via both agents). Fix = 261220-jdm; cutover needs operator go-ahead (sudo + restart)
- Two agents (Claude Code + Antigravity) share this working tree; give each its own clone/worktree until 261220-jdm lands
- Uncommitted Antigravity work in progress: new `'home'` pipeline stage (workspace/preferences schema + export/import) and an ApprovalChain rework; needs its own commit/PR with an older-export import check
- Zernio key was pasted in chat on 2026-12-20: rotate it, and connect accounts in the Zernio dashboard before production gets ZERNIO_API_KEY

- Runway API credit balance is 0 (affects EPIS-05 adapter exercise for clips)
- Publishing platform credentials not yet live-tested (Phase 7)
- Account limiter can lock the real admin for 15 min; revisit with named accounts (Phase 3)

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 261220-i8z | Integrate Zernio as a publishing transport | 2026-12-20 | 486d200 | [261220-i8z-integrate-zernio-as-a-publishing-transpo](./quick/261220-i8z-integrate-zernio-as-a-publishing-transpo/) |
| fast | Move Zernio settings into Admin → Studio & Automation | 2026-12-20 | b555321 | — |
| 261220-emb | Emberline UX upgrades, Waves 0-4 (Antigravity agent, recorded after the fact) | 2026-12-20 | 17412f2 | [261220-emb-emberline-ux-waves-0-4](./quick/261220-emb-emberline-ux-waves-0-4/) |

## Session Continuity

Last session: 2026-12-20
Stopped at: Docs catch-up for 261220-emb; next = merge PR #17, then execute 261220-jdm
Resume file: .planning/quick/261220-jdm-separate-production-deploy-from-dev-chec/261220-jdm-PLAN.md
