# Mustangmation Studio

## What This Is

A multi-editor studio for producing short educational finance videos for Gen Z (ages 17–27) on TikTok, YouTube Shorts, Instagram Reels and Facebook Reels. It moves a topic through five stages: topic queue, researched script, storyboard with critic review and AI video generation, rendered 1080×1920 MP4 with 11 measured file QA checks, and a multi-platform publishing package with scheduling and a 48-hour telemetry feedback loop.

As of **2026-12-25**, **Phases 1–5 are complete and deployed** on `kylo-ren` (PostgreSQL transactional storage, named accounts/roles, durable jobs & artifact provenance, grounded research & 11-check measured file QA, plus calendar scheduling, per-user Zernio publishing & telemetry, and multi-provider whole-video generation). The project is in **Phase 6 — Shared Beta Exit** (`11/17` plans merged and deployed at release `d2a3711`; operator-led live checkpoints `06-12` through `06-17` remain), followed by live publishing verification (Phase 7) and direct-adapter analytics/production packaging (Phase 8).

See the current visual tour in [`docs/screenshots/`](../docs/screenshots/) ([Home](../docs/screenshots/02-studio-home.png), [Stage 1](../docs/screenshots/03-stage1-the-list.png), [Stage 2](../docs/screenshots/04-stage2-script-writer.png), [Stage 3](../docs/screenshots/05-stage3-animator.png), [Stage 4](../docs/screenshots/06-stage4-video-producer.png), [Stage 5](../docs/screenshots/07-stage5-publisher-monitor.png), [Catalogue](../docs/screenshots/08-video-catalogue.png), [Calendar](../docs/screenshots/09-schedule-calendar.png), [Analytics](../docs/screenshots/10-analytics.png), [Admin](../docs/screenshots/11-admin.png)).

## Core Value

An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work. If everything else fails, the topic → verified MP4 → publish path must hold.

## Requirements

### Validated

<!-- Shipped and verified through 2026-12-25. -->

- ✓ Five-stage pipeline UI (Stages 1–5) with 144 seeded topics in 12 pillars, Topic 013 BNPL sample run, Studio Home command center, and unified bottom `StageActionBar` — prototype + PR #17/#39
- ✓ Headless server renderer (`@napi-rs/canvas` → FFmpeg) shared by Stage 4, `POST /api/media/render-headless`, and MCP `render_master_mp4`; 1080×1920, 30 fps, H.264/AAC, ≥5 Mbps; 30 s and 65 s fixtures pass all checks — prototype
- ✓ Credential-free narration (flite), 112 BPM bed, two-pass linear loudnorm toward −14 LUFS; narration time-fit up to 15% with actionable 422 beyond; skippable Stage 4A voiceover — prototype + Phase 5 + PR #29
- ✓ Per-scene `graphicLabels` drive template figures (no Topic 013 text leaking into other topics); bundled OFL brand fonts (JetBrains Mono, Bricolage Grotesque, DM Sans) with headless/browser parity and tightened CSP — live-run fix + Phase 5
- ✓ Provider routing (Gemini / OpenAI text, Gemini / ElevenLabs / flite TTS, Deepgram / ElevenLabs captions; whole-video & scene-clip adapters for Runway, Higgsfield, fal.ai, Google Omni, OpenArt); Gemini models configurable in Admin/env; retry policy on 5xx only; categorized provider errors `{error, category, retryable}` — prototype + PR #4/#31/#38 + `4242275`
- ✓ Live end-to-end episode (Topic 001, paid-tier `gemini-4-carbon`) over stdio MCP through all stages (2026-12-15); live Google Omni clip on Topic 015 scene 1 (2026-12-23); fal.ai pricing connectivity HTTP 200 check (2026-12-25)
- ✓ Workspace safety & security baseline: shell-free FFmpeg, path confinement, AES-256-GCM credential storage, constant-time MCP bearer check, host allow-list, same-origin/CSRF checks, production CSP, `STUDIO_TRUST_PROXY`, per-address & per-account rate limiting — prototype + PR #3
- ✓ CI (`lint`, `test`, `build`, `test:render`, `test:e2e`, Docker build) and TypeScript strict mode — PR #3 + Phase 1
- ✓ Emberline design system with Light/Dark themes and vendored AI Canvas Andromeda widgets; removal of fixed topic-count limits; multi-format topic import (`.doc`, `.docx`, `.xls`, `.xlsx`, `.md`, `.pdf`, `.csv`), topic delete, and Stage 1 pillar coverage strip — PR #5/#17/#22/#23
- ✓ Split Video Catalogue & Analytics views, external video upload (`POST /api/media/upload`, FFprobe validated, optional normalize, thumbnail extraction, restore/delete version protection), categorized Admin connectivity probes — 29c2bb0 + PR #21/#24/#25/#29/#30
- ✓ Observability & acceptance harness: correlation IDs on every non-2xx API/MCP response + UI "Reference" chip; pino JSON logs with secret scrubbing; Playwright acceptance/failure/visual suite in CI; centralized body/upload limits; single npm lockfile — Phase 1
- ✓ PostgreSQL transactional storage (`postgres.js`, schema `studio`, 12 forward-only checksummed migrations `0001`–`0012`): per-item versioned writes with three-way field merge, conflict drafts, 12 s change feed, per-account workspaces (`0005`), idempotency keys, server-side Export/Import, scheduled backups, least-privilege runtime role — Phase 2 (live on `kylo-ren`)
- ✓ Identity, secrets & access control: invite-only named accounts (`admin`/`editor`), PostgreSQL sessions, optional Authentik OIDC SSO, default-deny case-sensitive route policy, per-user MCP tokens, append-only audit trail, external `STUDIO_SETTINGS_KEY` + rotation CLI, `backup:create`/`backup:restore` CLI, operator recovery CLI — Phase 3 (live on `kylo-ren`)
- ✓ Durable jobs & artifact provenance (`0006`, `0007`, `0012`): PostgreSQL-backed durable jobs for renders, TTS, scene clips and whole videos with cancellation, lease recovery, spend-safe retries, numbered artifact versions, stale-narration refusal (`NARRATION_STALE`), and scheduled retention purge — Phase 4 (live on `kylo-ren`)
- ✓ Editorial integrity & 11-check measured file QA: grounded Stage 2 research + optional **Find sources** web search + per-stat citations + SSRF-safe link checker + Stage 2 Export Manifest modal; 11 measured FFmpeg/FFprobe checks (6 format + loudness, first speech ≤0.33 s, first proof <5 s, safe zones/captions, brand fonts), no-cost Re-run QA, word-level caption timing editor (`flite -psdur` + provider transcripts), and simplified two-gate publishing (approved storyboard + passing measured master) with optional non-blocking Claims check (`Review` / `Skip claims`) — Phase 5 + PR #36/#39/#40
- ✓ Publishing & scheduling foundation (built, **live publish not yet verified**): direct adapters (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph Reels), per-user Zernio transport (`Account → Zernio`, migration `0010`), Schedule & Calendar with auto-publish confirmation (`0009`), publish-outcome clarity, and automatic 48 h Zernio telemetry sweep (`server/analytics/telemetryCollector.ts`) — 29c2bb0 + PR #17/#20/#27/#28/#40
- ✓ Production release-directory deployment (`/srv/mustangmation/releases/<sha>`, `/etc/mustangmation/*.env`, `/var/lib/mustangmation`, `scripts/deploy.sh`, rollback, PostgreSQL startup-order drop-in) — PR #18/#19 + 2026-12-24 deploy `d2a3711`
- ✓ Phase 6 engineering groundwork (`06-01`..`06-11`): live announcer, stage/modal focus management, forced-colors support, keyboard-only E2E spec, axe-core CI gate, `DATA_DIR` startup check, configurable compose UID, DinD fresh-clone & UID 1000/1001 bind-mount proof, provider failure drill CLI, and usability protocol — PR #40

### Active

<!-- Remaining scope as of 2026-12-25. -->

**Shared beta exit checkpoints (Phase 6 remainder — operator-led)**
- [ ] `06-12`: Live workspace import/export round-trip on a scratch production-mode instance
- [ ] `06-13`: Provider failure drill (fault leg + approved live retries across enabled adapters)
- [ ] `06-14`: Orca screen-reader pass across sign-in through publish and D-16 triage
- [ ] `06-15`: GitHub fresh-clone acceptance proof on a clean machine using only README/runbook
- [ ] `06-16`: Two live production episodes (1 rapid + 1 cross-post) from blank topics with server-side evidence
- [ ] `06-17`: 3–5 editor usability run with completion rate and time per task

**Live publishing (Phase 7)**
- [ ] In-app OAuth authorization flows with minimal scopes for YouTube, TikTok, and Meta (replacing pasted refresh tokens)
- [ ] Live-verify publishing adapters (direct and/or Zernio) on authorized test accounts with draft and publication receipts captured
- [ ] Automated YouTube unlisted claim-status verification before public flip (currently manual YouTube Studio check + reminder)

**Analytics, feedback loop & production runtime (Phase 8)**
- [ ] Direct-adapter analytics collectors (YouTube Analytics, TikTok, Meta Insights) alongside the shipped Zernio 48 h collector; autonomous daily pipeline scheduler (`AUTO_APPLY_FEEDBACK` off by default)
- [ ] Outbound MCP client for grounded research and editorial calendar sync, after trust boundaries are verified
- [ ] R9: Compiled, dev-dependency-free runtime Docker image (plain `node`, no `tsx`/devDependencies)
- [ ] R10: Downscaled served logo and source-resolution media moved out of regular git history

### Out of Scope

- Public/self-serve sign-up — invited editors only; this is an internal collective studio
- Branch protection on `main` — blocked by GitHub free plan for private repos (403); rule is merge only after CI is green
- Auto-publishing without explicit human confirmation — calendar slots require explicit `confirmAutoPublish` confirmation and manual publishes require `PublishCheckpointDialog`
- Licensed/claimable music — any copyright claim zeroes YouTube Shorts >60 s revenue
- Blocking publishing on editorial claims sign-off — removed 2026-12-24 at product owner's request (quick `261224-eoe`); claims check (`Review` / `Skip claims`) is optional and non-blocking

## Context

- **Repo:** `Udoshi-Deiter-Collective/mustangmation`, local at `~/Github/UDC/Mustangmation`. PR workflow on `main`; worktrees live under `work_folder/`.
- **Stack:** React 19 + TypeScript (strict) + Vite 8 + Tailwind v4; Express 4 via `tsx`; PostgreSQL 16+ (`postgres.js`, schema `studio`, 12 migrations); Zod 4; `@google/genai` Interactions API; `@napi-rs/canvas`; system FFmpeg/FFprobe (`libx264`, AAC, `flite`); Playwright + `@axe-core/playwright`; `node:test`.
- **Production deployment:** Immutable releases in `/srv/mustangmation/releases/<sha>` behind `/srv/mustangmation/current` (latest deployed release: `d2a3711`, 2026-12-24), data in `/var/lib/mustangmation`, secrets in `/etc/mustangmation/*.env`, managed by `scripts/deploy.sh` and systemd.
- **Provider state (2026-12-25):** Gemini paid tier works (`gemini-4-carbon`, free tier unusable); Google Omni live-verified on one clip (#015 scene 1, 2026-12-23); fal.ai `FAL_KEY` local connectivity verified HTTP 200 (2026-12-25, paid generation not yet run); Runway key valid with 0 API credits; Higgsfield & OpenArt wired but not paid-tested; direct publishing adapters & per-user Zernio built with unit/E2E coverage but not live-published.
- **Authoritative docs:** `README.md` (overview, quick start & screenshot tour), `.planning/STATE.md` (live phase & deploy status), `DEVELOPMENT_CHECKLIST.md` (runbook & milestone checklist), `BETA_READINESS.md` (usability findings & beta gates), `HANDOFF.md` (§5 domain rules, §6 security invariants, operations runbooks), `APPLICATION_ARCHITECTURE.md`, `DESIGN.md` (Emberline).

## Constraints

- **Domain rules (HANDOFF §5):** Cross-post 62.0–68.0 s (never 60.0), rapid 27.0–32.0 s; 1080×1920, 30 fps, H.264/AAC, ≥5 Mbps; safe zones x 90–990, y 270–1250, captions y 950–1250 ≤2 lines ≤7 words; loudness −14 LUFS ±1; silence ≤0.5 s; speech ≤0.33 s; proof <5 s; banned phrases; Brand Visual Bible palette; two publish gates only (approved storyboard + current measured passing master).
- **Security invariants (HANDOFF §6):** No shell interpolation; all file I/O via `resolveConfinedPath`/`assertSafeTopicCode`/`assertSafeFilename`; secrets server-side only (never `VITE_*`); credentials AES-256-GCM encrypted at rest with external `STUDIO_SETTINGS_KEY`; constant-time MCP auth; SSRF-safe link/download checks.
- **Compatibility:** Forward-only checksummed SQL migrations; existing `workspace.json` imports without loss; unknown keys tolerated on import.
- **Tooling:** npm only; TypeScript strict; `npm run lint`, `npm test`, `npm run build`, `npm run test:render`, `npm run test:e2e` must stay green; CI is the merge gate.
- **Cost:** Live provider tests spend real credits; durable jobs prevent duplicate paid calls on retry or restart.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Default text model `gemini-4-carbon` ([SU], 2026-12-15) | Only model that completed a live run; requires paid tier | ✓ Good |
| Storage target: PostgreSQL ([SU], Phase 2 D-01) | Multi-editor concurrency, row locks, host PG on `kylo-ren`; real PG in all tests | ✓ Good |
| Same-field concurrent edits → conflict draft, never silent LWW | No editorial content may be lost (D-05..D-07) | ✓ Good |
| Route policy is the single role gate; case-sensitive routing enforced | Policy and Express router must agree on path matching (Phase 3) | ✓ Good |
| PostgreSQL-backed durable jobs (`studio.jobs`) with spend-once fencing | Survive restarts without BullMQ/Redis overhead or duplicate paid calls (Phase 4) | ✓ Good |
| Bundled OFL brand fonts + 11 measured FFmpeg/FFprobe QA checks | True preview/master parity and file-measured QA verdicts (Phase 5) | ✓ Good |
| Immutable release-directory deploys behind `current` symlink (2026-12-20) | Dev branch switches and builds can never reach production | ✓ Good |
| Per-user Zernio credentials with zero shared-key fallback (2026-12-22) | Each editor publishes only to their own connected social accounts | ✓ Good |
| Multi-provider whole-video one-pass mode (Runway, Higgsfield, fal.ai, Omni, OpenArt) | Lets editors pick any connected provider in Stage 3 while Stage 4 owns voiceover/captions/QA | ✓ Built; live paid test pending |
| Two publish gates only; optional non-blocking Claims check (2026-12-24) | Simplifies editorial flow per product owner while preserving critic warnings | ✓ Good |

## Evolution

This document evolves at phase transitions and milestone boundaries.

---
*Last updated: 2026-12-25 (Phase 6 in progress, 11/17 plans merged; deployed release d2a3711)*
