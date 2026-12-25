# MustangMation Studio development checklist

Phase-by-phase delivery plan: [.planning/ROADMAP.md](.planning/ROADMAP.md) · Live phase status: [.planning/STATE.md](.planning/STATE.md) · Full screenshot tour: [README.md](README.md#studio-tour).

## Current status snapshot — 2026-12-25

- **Phases 1–5 complete and deployed** on `kylo-ren` (release `d2a3711`, immutable release directories under `/srv/mustangmation/releases/`, PostgreSQL 16+ schema `studio` with 12 migrations `0001`–`0012`).
- **Phase 6 (Shared Beta Exit) is `11/17` plans complete and deployed** (`06-01`..`06-11`: live announcer, focus management, keyboard-only E2E spec, axe-core CI gate, `DATA_DIR` startup check, configurable compose UID, DinD fresh-clone & UID 1000/1001 bind-mount proofs, provider failure drill tooling, usability protocol). Six operator-led live checkpoints remain (`06-12`..`06-17`).
- **Recent platform additions (Dec 20–25):** Emberline UX Waves 0–4, Studio Home, multi-format topic import, Stage 1 pillar coverage strip, Schedule & Calendar with auto-publish confirmation (`0009`), split Video Catalogue & Analytics, per-user Zernio publishing (`0010`) + automatic 48 h Zernio telemetry sweep, skippable Stage 4A voiceover & master version deletion, Visual Style Registry (`0011`), multi-provider whole-video one-pass mode (`0012`: Runway, Higgsfield, fal.ai — HTTP 200 connectivity checked 2026-12-25, Google Omni — live clip verified 2026-12-23, OpenArt), two-gate publish simplification + optional non-blocking Claims check, and unified bottom `StageActionBar`.

| Stage / Surface | Current screenshot (2026-12-25, Topic 013 rendered 11/11 QA) |
| --- | --- |
| Studio Home & Queue | [Login](docs/screenshots/01-login.png) · [Studio Home](docs/screenshots/02-studio-home.png) · [Stage 1 — The List](docs/screenshots/03-stage1-the-list.png) |
| Production Pipeline | [Stage 2 — Script Writer](docs/screenshots/04-stage2-script-writer.png) · [Stage 3 — Animator](docs/screenshots/05-stage3-animator.png) · [Stage 4 — Video Producer](docs/screenshots/06-stage4-video-producer.png) · [Stage 5 — Publisher](docs/screenshots/07-stage5-publisher-monitor.png) |
| Library, Ops & Admin | [Video Catalogue](docs/screenshots/08-video-catalogue.png) · [Schedule & Calendar](docs/screenshots/09-schedule-calendar.png) · [Analytics](docs/screenshots/10-analytics.png) · [Admin](docs/screenshots/11-admin.png) |

![Stage 4 Video Producer — Topic 013 rendered with 11 passing measured file checks](docs/screenshots/06-stage4-video-producer.png)

## Run the studio locally

```bash
npm ci
# PostgreSQL 16+ is required. Set DATABASE_URL in .env (see .env.example).
npm run db:migrate
npm run dev
```

Open `http://localhost:3000`, sign in with the development seed account `admin@localhost` / `admin` (only active outside `production` when no admin exists), open Topic 013, and select **Video Producer → Render master**. The sample works without any API keys: the server uses a saved voiceover when present and local `flite` narration otherwise. A master typically takes 15–30 seconds and runs all 11 measured file checks.

Use **Admin** to set provider routes and encrypted keys. The separate HTTP MCP endpoint requires a personal MCP token (from **Account → MCP tokens**) or the deprecated `MCP_API_TOKEN`. For Docker, run `docker compose up --build -d`. Compose binds to localhost and stores PostgreSQL data and media in named volumes. To retain a host bind mount, create `./data` owned by the deployment UID, and set `MUSTANGMATION_DATA_MOUNT=./data` plus `MUSTANGMATION_UID` / `MUSTANGMATION_GID` (default 1000) in `.env`.

Run `npm run test:render` to generate and probe both formats (plus load/restart job tests) in temporary directories. Run `npm run test:e2e` (Playwright; `npx playwright install chromium` once) for the automated acceptance, accessibility (`axe-core`), keyboard, roles, calendar, and failure-path suite against an isolated, credential-free server.

For a single stored run over stdio MCP (requires a running web process with `JOB_WORKER_ENABLED=true` against the same `DATABASE_URL`):

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"render_master_mp4","arguments":{"topicId":13,"waitSeconds":0}}}' |
  npm run --silent mcp
```

In a Docker deployment, use `docker compose exec -T studio npm run --silent mcp` as the command after the pipe.

## 1. Reproducible local setup

- [x] Use Node 22.12+ with npm, PostgreSQL 16+, FFmpeg and FFprobe. FFmpeg needs libx264, AAC, and the flite filter for credential-free narration.
- [x] Install with `npm ci`, migrate with `npm run db:migrate`, and verify `npm run lint`, `npm test`, and `npm run build`.
- [x] Start with `npm run dev`. For production, build then run `NODE_ENV=production npm start` (or deploy via `scripts/deploy.sh`).
- [x] Build and run with Docker Compose as the non-root runtime user. Verify health, render Topic 013, restart, and confirm the MP4 and QA metadata remain available.
- [x] Verify a custom host bind mount with the target deployment UID (`06-FRESH-CLONE-RUN.md`, UID 1000 and 1001 + startup writability refusal).
- [x] Keep credentials server-side (`STUDIO_SETTINGS_KEY`, AES-256-GCM at rest in PostgreSQL, never in `VITE_*`).

## 2. Workspace and editorial flow

- [x] Seed 144 topics in 12 pillars and load Topic 013 with script, storyboard, example telemetry, and feedback; support multi-format topic import (`.doc`, `.docx`, `.xls`, `.xlsx`, `.md`, `.pdf`, `.csv`), topic delete, and Stage 1 pillar coverage strip.
- [x] Verify the seeded workflow, navigation, queue priority updates, unified `StageActionBar`, and content and file QA controls.
- [ ] Exercise workspace import/export and a full run of a newly created topic with live Gemini generation on a scratch production instance (Phase 6 checkpoint `06-12`).
- [x] Replace whole-workspace JSON writes with PostgreSQL transactional storage (`studio` schema, 12 migrations), per-item field-level three-way merge, conflict drafts, 12 s change feed, idempotency keys, per-account workspaces, and lossless migration from `workspace.json` (Phase 2).
- [x] Keep new media metadata compatible with older workspace JSON.

## 3. Render, audio, and QA

- [x] Run the same canvas scene renderer in Stage 4 preview and the server renderer. Generate frame timestamps from frame number at 30 fps.
- [x] Render at native 1080×1920 with bundled OFL brand fonts (JetBrains Mono, Bricolage Grotesque, DM Sans), brand palette, templates, safe zones, and burned captions (Phase 5).
- [x] Use local spoken narration (`flite`) for a credential-free run and identify the source in the render result; allow skipping Stage 4A voiceover when appropriate. Mix the 112 BPM bed and normalize with two-pass linear loudnorm toward −14 LUFS.
- [ ] Verify a newly generated Gemini voiceover through browser playback, the saved WAV path, and a rendered master in the Phase 6 live production run (checkpoint `06-16`; previously verified over stdio MCP on Topic 001 on 2026-12-15).
- [x] Produce H.264/AAC in MP4 and run 11 measured file checks (`qaSchema: 'measured-1'`): 6 format checks (duration, dimensions, frame rate, codecs, bitrate ≥5 Mbps, silence ≤0.5 s) plus 5 measured checks (loudness −14 LUFS ±1, first speech ≤0.33 s, first proof <5 s, safe zones & caption band, bundled fonts) (Phase 5).
- [x] Return measured QA on failed artifacts (`_failed.mp4`), expose no-cost Re-run QA (`POST /api/topics/:topicId/master/requalify`), and enforce two publish gates only (approved storyboard + current master passing all 11 measured file checks).
- [x] Expose the same headless renderer in Stage 4, `POST /api/media/render-headless`, and MCP `render_master_mp4`, backed by durable jobs and numbered artifact versions (Phase 4).
- [x] Support word-level caption alignment (`flite -psdur` / cloud transcript) and in-app editor word-timing corrections (Phase 5).
- [x] Support external video upload, thumbnail preservation, restore of lost uploaded masters, and safe master version deletion with publish-lock protection (PR #21/#25/#29/#30).
- [x] Support multi-provider video generation in Stage 3 (whole-video one-pass mode and per-scene clips across Runway, Higgsfield, fal.ai, Google Omni, and OpenArt) plus Visual Style Registry (PR #31–#38, `4242275`).

## 4. Publishing and telemetry

- [x] Verify the seeded four-platform package, publish-first Stage 5 cards, publish-outcome clarity, Schedule & Calendar with auto-publish confirmation, and sample feedback application to queue priorities, hook formulas, and visual templates.
- [x] Implement direct publishing adapters (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph Reels) and per-user Zernio transport (`Account → Zernio`, migration `0010`), plus automatic 48 h Zernio telemetry collection (`server/analytics/telemetryCollector.ts`) and dedicated Analytics & Timeliness views.
- [x] Ground Stage 2 research with Google Search citations, optional **Find sources** web search, SSRF-safe link checking, per-stat citation editor, and optional non-blocking Claims check (`Review` / `Skip claims`) on Stages 3 and 5 (Phase 5 + PR #39/#40).
- [ ] Exercise live publishing and receipts on authorized social accounts (Phase 7 — both direct adapters and Zernio are built and unit/E2E tested, not yet live-published).
- [ ] Add in-app OAuth authorization flows with minimal scopes for YouTube, TikTok, and Meta, plus automated YouTube unlisted claim-status polling before public flip (Phase 7).
- [ ] Add direct-adapter platform analytics collectors (YouTube Analytics, TikTok, Meta Insights) alongside the shipped Zernio collector, and wire the autonomous daily pipeline scheduler with `AUTO_APPLY_FEEDBACK` off by default (Phase 8).
- [x] Make feedback analysis reviewable (`Stage5FeedbackDiff`) with history and undo in Playbook memory (`PlaybookMemoryPanel`) (PR #17).

## 5. Operational readiness

- [x] Verify development and production startup, authenticated HTTP MCP (personal tokens + deprecated shared token), and stdio MCP.
- [x] Put renders, voiceovers, scene clips, and whole-video generation in a PostgreSQL-backed durable job queue (`studio.jobs`) with progress, spend-safe retries, cancellation, deduplication, restart recovery, load/timeout tests, and scheduled artifact retention (Phase 4).
- [x] Add named accounts/roles, persisted sessions, optional Authentik OIDC, per-operation publish confirmation, external `STUDIO_SETTINGS_KEY` + rotation CLI, request/upload limits, structured pino JSON logs with correlation IDs, append-only audit trail, `backup:create`/`backup:restore` CLI, and immutable release-directory production deploys (`scripts/deploy.sh`, systemd PostgreSQL ordering drop-in) (Phases 1, 3, PR #18/#40).
- [ ] Run the live provider failure drill retries (`06-13`), Orca screen-reader pass (`06-14`), GitHub fresh-clone proof (`06-15`), two live production episodes (`06-16`), and 3–5 editor usability run (`06-17`).
- [ ] Connect outbound MCP client for grounded research or editorial calendar sync after trust boundaries are verified (Phase 8).

## Prototype acceptance run

1. Start the studio and open Topic 013. Visit Studio Home, Stage 1, Stage 2, Stage 3, and Stage 5.
2. Open **Video Producer → Render master**. Verify all 11 measured file checks pass, download and play the master, and reload to confirm it remains available in Stage 4 and the Video Catalogue.
3. Review and apply sample feedback in Stage 5 and confirm the refreshed queue and learned hooks/templates.
4. Run MCP `render_master_mp4` with `{"topicId":13}` against a running worker. Run `npm run test:render` to verify both 30 s rapid and 65 s cross-post paths plus job load and restart recovery.
5. Run `npm run test:e2e` to exercise acceptance, accessibility (`axe-core`), keyboard-only navigation, roles, scheduling, claims check, and failure paths.

## Verification results

| Run | Entry point | Duration | Video bitrate | File QA |
| --- | --- | ---: | ---: | --- |
| Topic 013 (rapid sample) | Stage 4 (2026-12-25 screenshot capture & `e2e/acceptance.spec.ts`) | 30.00 s | ~5.98 Mbps | 11/11 measured |
| Cross-post fixture | `npm run test:render` / stdio MCP | 65.00 s | ~5.99 Mbps | 11/11 measured |

Both outputs measure 1080×1920 with H.264/AAC at 30 fps, two-pass linear loudnorm at −14 LUFS ±1, first speech ≤0.33 s, first proof <5 s, safe-zone compliance, and bundled OFL brand fonts.

## Historical Readiness Review — 2026-12-15 (Baseline)

Reviewed by Claude Code (Opus 5.5) on initial import to `Udoshi-Deiter-Collective/mustangmation`. Preserved below with resolution status for all original findings R1–R13.

### Findings resolution (R1–R13)

| ID | Priority | Finding | Status (2026-12-25) |
| --- | --- | --- | --- |
| R1 | P0 | Silent reseed on corrupt `workspace.json` | **Resolved** (PR #3 + replaced by PostgreSQL in Phase 2) |
| R2 | P0 | Missing `If-Match` / schema validation on workspace writes | **Resolved** (PR #3 + per-item merge & Zod schemas in Phase 2) |
| R3 | P0 | `trust proxy` and per-account login rate limiting | **Resolved** (PR #3 + Phase 3 PG sessions & named accounts) |
| R4 | P1 | Raw `err.message` on HTTP 500 | **Resolved** (Phase 1 correlation IDs + pino JSON logging) |
| R5 | P1 | No CI | **Resolved** (`.github/workflows/ci.yml`: lint, test, build, render, e2e, Docker) |
| R6 | P1 | `tsconfig.json` missing `strict` | **Resolved** (`"strict": true`) |
| R7 | P1 | Thin test depth / no browser E2E | **Resolved** (Playwright suite covering acceptance, a11y, keyboard, roles, jobs, scheduling, publish, telemetry, visual) |
| R8 | P2 | Duplicate lockfile (`bun.lock`) | **Resolved** (Phase 1; CI guard) |
| R9 | P2 | Runtime Docker image includes devDependencies & `tsx` | **Open** (Phase 8) |
| R10 | P2 | 24 MB source-resolution binaries in git / served logo | **Open** (Phase 8) |
| R11 | P2 | Missing `README.md` / `LICENSE` | **README done** (updated 2026-12-25 with screenshots); **LICENSE decision still open** |
| R12 | P2 | Documentation drift | **Resolved** (Phase 1 + refreshed 2026-12-25) |
| R13 | P2 | Hard-coded provider model IDs | **Resolved for Gemini & video models** (Admin routing + whole-video model selector; OpenAI model ID remains fixed) |

### Historical live provider checks

- **2026-12-15 (Gemini paid tier, `gemini-4-carbon`):** Topic 001 (*the original pilot*, rapid format) completed end to end over stdio MCP (script 15.6 s, storyboard + critic 60 s, Gemini TTS 5.4 s, master render 9.8 s, publish package 39.5 s). Free-tier Gemini keys were unusable (503/429/404).
- **2026-12-15 (Runway):** Key valid (`GET /v1/organization` 200), but API credit balance is `0`; out-of-credits handling verified live (HTTP 402 with actionable message, no charge).
- **2026-12-23 (Google Omni):** One live video clip (#015 scene 1, 3 s) generated inline at 1080×1920, 24 fps in 33 s (PR #31; prompt color-name leak fixed in PR #32).
- **2026-12-25 (fal.ai):** Server-side `FAL_KEY` configured; local Studio connectivity check returned connected from read-only pricing endpoint (HTTP 200); queue link validation and permanent error stop added (`4242275`, `fed78c7`). Paid generation not yet run.

## Path to completion

**Milestone A — Supervised local pilot**
- [x] R1, R5, R6, R8, R12, CI pipeline, local Docker & custom UID bind-mount proofs (`06-FRESH-CLONE-RUN.md`).
- [ ] Protect `main` and require CI checks (blocked by GitHub free plan on private repos — 403; rule is merge only when CI is green).
- [ ] Run GitHub fresh-clone acceptance proof on a second machine (`06-15`) and live import/export round-trip (`06-12`).

**Milestone B — Shared beta exit (Phases 1–6)**
- [x] Phase 1: Correlation IDs, structured JSON logs, Playwright CI, request/upload limits (completed 2026-12-17).
- [x] Phase 2: PostgreSQL transactional storage, per-item merge, conflict drafts, idempotency, backups (completed 2026-12-17, live on `kylo-ren`).
- [x] Phase 3: Named accounts/roles, persisted sessions, OIDC, audit trail, external `STUDIO_SETTINGS_KEY` + rotation, `backup:create`/`restore` (completed 2026-12-17, live on `kylo-ren`).
- [x] Phase 4: Durable PostgreSQL jobs, numbered artifact versions, stale-narration refusal, retention purge (completed 2026-12-18, live on `kylo-ren`).
- [x] Phase 5: Grounded Stage 2 citations, 11-check measured file QA, word-level caption timing, bundled OFL brand fonts (completed 2026-12-19, live on `kylo-ren`).
- [x] Phase 6 engineering (`06-01`..`06-11`): Live announcer, focus management, keyboard-only E2E spec, axe-core CI gate, DinD fresh-clone & UID bind-mount proof, provider drill tooling, usability protocol (merged & deployed 2026-12-24 at `d2a3711`).
- [ ] Phase 6 operator checkpoints (`06-12`..`06-17`): live import/export round-trip, live provider failure retries, Orca screen-reader pass, GitHub fresh-clone proof, two live production episodes (1 rapid + 1 cross-post), and 3–5 editor usability run.

**Milestone C — Production automation (Phases 7–8)**
- [ ] Phase 7: In-app OAuth for YouTube/TikTok/Meta, automated YouTube claim-status verification, live-verified publishing on authorized accounts (direct adapters and/or per-user Zernio).
- [ ] Phase 8: Direct-adapter analytics collectors (alongside shipped Zernio 48 h collector), autonomous daily scheduler (`AUTO_APPLY_FEEDBACK=false` default), outbound MCP client, R9 compiled runtime image, R10 downscaled/LFS assets, and repo license selection.

## Open product questions

- [x] ~~Editorial claims sign-off gate~~ — Removed 2026-12-24 (`261224-eoe`); replaced with an optional, non-blocking Claims check (`Review` / `Skip claims`) on Stages 3 and 5 (`87faa1e`).
- [ ] Ratify the claim lint word list (`src/utils/claimLint.ts`); it is a starting list, not a final editorial policy.
- [ ] Caption words per line is measured and capped at 7, while the 5-word minimum is reported rather than gated; decide whether it should gate.
- [ ] Decide whether pre-Phase 5 masters whose font check is "Not assessed" need a fresh render.
- [ ] Decide whether preview audio in the word-timing editor should remain the master mix or use a voice-only track.
- [ ] Operator-run grounding spike: confirm live Gemini `url_citation` annotations in JSON mode and replace the synthetic fixture `server/testSupport/fixtures/grounding/interaction-json.json`.
