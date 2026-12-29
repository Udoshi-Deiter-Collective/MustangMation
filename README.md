# Verio

A studio for producing short educational videos for TikTok, YouTube Shorts, Instagram Reels and Facebook Reels. It moves a topic through five stages: topic queue, researched script, storyboard with a critic review and video generation, rendered 1080×1920 MP4 with 11 measured file QA checks, and a multi-platform publishing package with scheduling and a 48-hour telemetry feedback loop.

## Current state (2026-12-25)

Verio has completed its core multi-editor platform milestones (**Phases 1–5 merged and deployed**) and is in **Phase 6 — Shared Beta Exit** (`11/17` plans complete; the remaining 6 are operator-led live checkpoints for live-provider episodes, Orca screen-reader review, and a 3–5 editor usability run).

| Area | Status | Highlights |
| --- | --- | --- |
| **Core 5-stage pipeline & headless master** | Complete | 144 seeded topics across 12 pillars (plus `.doc`/`.docx`/`.xls`/`.xlsx`/`.md`/`.pdf`/`.csv` topic import), grounded Stage 2 scripts with optional **Find sources**, Stage 3 critic + Visual Style Registry, Stage 4 `@napi-rs/canvas` + FFmpeg headless 1080×1920 rendering with 11 measured file checks and word-level caption timing, Stage 5 multi-platform packaging and feedback loop. The seeded Topic 013 episode renders end to end without any API keys. |
| **PostgreSQL storage & multi-editor sync** | Complete | Schema `studio` (12 forward-only migrations, `0001`–`0012`), field-level three-way merge with conflict drafts, 12 s change feed, per-account workspaces, idempotency keys, and scheduled exports. |
| **Identity, roles & secrets** | Complete | Invite-only named accounts (`admin`/`editor`), PostgreSQL sessions, optional Authentik OIDC SSO, per-user MCP tokens, AES-256-GCM credential encryption with external `STUDIO_SETTINGS_KEY`, key rotation, append-only audit trail, and `backup:create`/`backup:restore`. |
| **Durable jobs & provenance** | Complete | PostgreSQL-backed durable jobs for renders, voiceovers, scene clips and whole videos with cancellation, restart recovery, spend-safe retries, numbered artifact versions, and two publish gates (approved storyboard + current master passing all 11 measured file checks). |
| **Video generation providers** | Built (fal.ai & Omni checked) | One-pass full-video mode and per-scene clips across **Runway**, **Higgsfield**, **fal.ai** (local connectivity verified 2026-12-25), **Google Omni** (live clip verified 2026-12-23), and **OpenArt**. |
| **Publishing, calendar & telemetry** | Built (live publish pending) | Direct adapters (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph Reels) plus per-user **Zernio** transport, **Schedule & Calendar** with auto-publish confirmation, automatic 48 h Zernio telemetry sweep, and split **Video Catalogue** and **Analytics** views. |
| **Accessibility & deployment** | Phase 6 in progress | Emberline design system, axe-core CI gate, keyboard-only critical-path E2E spec, fresh-clone & UID bind-mount proofs, and immutable release-directory production deploys (`/srv/mustangmation/releases`, deployed at `d2a3711`). |

## Studio Tour

Screenshots show an isolated studio workspace with the sample episode *Why Ice Floats*.

### Sign-In & Studio Home
Named account sign-in with Light/Dark theme support, leading into the Studio Home command center with pipeline progress, actionable to-dos, upcoming schedule, and quick-launch controls.

![Sign-in screen](docs/screenshots/01-login.png)

![Studio Home command center](docs/screenshots/02-studio-home.png)

### Stage 1 — The List (Topic Queue)
144 topics across 12 pillars with the pillar coverage strip, search/status filtering, multi-format file import, queue promotion, scheduling, and the unified bottom action bar.

![Stage 1 Topic Production Queue](docs/screenshots/03-stage1-the-list.png)

### Stage 2 — AI Script Writer
Research synthesis with optional **Find sources** web grounding and per-stat citations, learning pearls, three single-variable hook variants (A/B/C), timed narration beats, and manifest export.

![Stage 2 AI Script Writer](docs/screenshots/04-stage2-script-writer.png)

### Stage 3 — AI Animator & Critic Gate
2.5D Brand Visual Bible storyboard editor, automated Critic Gate audit & refinement, character consistency notes, Visual Style picker, and whole-video / scene-clip generation controls.

![Stage 3 AI Animator and Critic Gate](docs/screenshots/05-stage3-animator.png)

### Stage 4 — Video Producer & Measured File QA
Durable render job tracking, 9:16 master playback preview with safe-zone overlays, skippable voiceover controls, word-level caption timing editor, external video upload, and 11 measured FFmpeg/FFprobe file checks.

![Stage 4 Video Producer and Master Assembly](docs/screenshots/06-stage4-video-producer.png)

### Stage 5 — Publisher & Monitor
Publish-first four-platform cards (TikTok, YouTube Shorts, Instagram Reels, Facebook Reels) for direct adapters or per-user Zernio, scheduling, 48-hour telemetry tracking, and closed-loop feedback actions.

![Stage 5 Publisher and Monitor](docs/screenshots/07-stage5-publisher-monitor.png)

### Video Catalogue, Schedule & Calendar, and Analytics
Dedicated library and performance workspaces for browsing/downloading rendered or uploaded masters, planning publication cadence with external calendar sync, and tracking cross-platform retention and monetization gates.

![Video Catalogue](docs/screenshots/08-video-catalogue.png)

![Schedule and Calendar](docs/screenshots/09-schedule-calendar.png)

![Analytics and Monetization](docs/screenshots/10-analytics.png)

### Studio Administration
Role-gated Admin panel for provider routing, pillar/topic taxonomy management, AES-256-GCM encrypted AI & publishing credentials with live connectivity probes, calendar OAuth, MCP/Zernio configuration, user invites, and the append-only audit trail.

![Studio Administration panel](docs/screenshots/11-admin.png)

## Quick start

Requires Node 22.12+ and FFmpeg/FFprobe built with libx264, AAC and flite.

```bash
npm ci
# PostgreSQL 16+ is required. Create a database, then set DATABASE_URL in .env (see .env.example).
npm run db:migrate
npm run dev
```

Open `http://localhost:3000` for the public tour. Choose **Open studio** or go directly to `http://localhost:3000/studio` and sign in with the development seed account `admin@localhost` / `admin`. It exists only when `NODE_ENV` is not `production` and no admin exists yet; production refuses to start while it is active. In production (and for anyone else), create the first admin with `npm run user:create -- --admin you@example.com --name "Your Name"` and open the printed one-time link; `STUDIO_SETTINGS_KEY` (`openssl rand -hex 32`) is required in production. See HANDOFF.md, Accounts and roles. Open Topic 013, then select **Video Producer → Render master**.

To run in Docker instead, set `POSTGRES_PASSWORD` in `.env` (URL-safe characters; copy `.env.example` first), also set `STUDIO_SETTINGS_KEY` (`openssl rand -hex 32`), create the first admin as described in the comment above `command` in `docker-compose.yml`, then `docker compose up --build -d`. To keep data in a host folder, set `MUSTANGMATION_DATA_MOUNT=./data` and, if the folder is not owned by UID 1000, `MUSTANGMATION_UID`/`MUSTANGMATION_GID` to its owner (HANDOFF.md, Custom data directory). Compose starts a `postgres:16` service, applies migrations and then starts the studio. The studio connects as the image's `POSTGRES_USER`, which is a database superuser: this is meant for self-hosting and development. Host PostgreSQL deployments use `deploy/postgres/provision.sql` for a least-privilege runtime role (see HANDOFF.md, Storage operations).

Stage 3 makes the whole video in one pass (Admin, Video generation: "Full video in one pass"), with the provider and model the editor picks there. The model supplies the picture; Stage 4 adds the voiceover, captions and brand mark. Clips per scene remain available as other choices there.

### Video providers

Connect any of these in Admin, AI & Media; Stage 3 then offers the models of the connected ones.

| Provider | How to connect | Whole-video models |
| --- | --- | --- |
| Runway | API key | Muse Video 2, PixVerse V7, HappyWan |
| Higgsfield | Key ID and secret joined by a colon | Muse Video 2, Kling 4.5 Preview, HappyWan |
| fal.ai | API key | Muse Video 2, PixVerse V7, Kling 4.5 Preview, HappyWan, Seedance 2.6 |
| Google Omni | The Google Gemini key | Omni 1.2, up to 30 seconds in two or three paid steps |
| OpenArt | Sign in once on the server | Muse Video 2, PixVerse V7, Kling 4.5 Preview, HappyWan |

OpenArt has no API keys. Install its [command-line tool](https://github.com/OpenArt-AI/cli) on the studio server and run `openart login` there, as the user the studio runs as. Every editor's videos then spend that one account's credits, and OpenArt's terms do not allow sharing an account, so check that this fits your plan. It is not available in the Docker setup.

Renders, voiceovers, videos and scene clips run as durable jobs: a Jobs tray shows progress, a job can be cancelled by the person who started it or an admin, interrupted paid work is retried only after a cost confirmation, every render and voiceover is a numbered version, and approvals are tracked so a changed narration forces a new voiceover. See HANDOFF.md, Jobs operations. `npm run test:render` also covers the render job handler and the job load and restart tests (needs FFmpeg).

## Video rendering

By default (`RENDER_ENGINE=compositor`) the studio draws every frame itself with the shared code in `src/video/compositor` and encodes it with FFmpeg. No browser is involved, and the app's preview uses the same drawing code. See `docs/RENDER_CONTRACT.md`.

### Remotion, kept as a rollback

The rest of this section applies only with `RENDER_ENGINE=remotion`, except that `npm run build` still builds the Remotion bundle.


The studio renders video locally with [Remotion](https://www.remotion.dev), through `@remotion/renderer`. It does not use Remotion Studio, Remotion Lambda or Cloud Run.

**Licence.** Remotion is source-available, not open source, and its terms are separate from the studio's own (see License). It is free for individuals and for organisations of up to three people. An adopter with four or more people needs their own Remotion company licence: see the [Remotion licence FAQ](https://www.remotion.dev/docs/license/faq).

**Usage event.** With `licenseKey: 'free-license'`, Remotion sends one usage event to `https://www.remotion.pro` after each successful render. It carries render metadata only (that a video render succeeded), no script, audio or picture. A failed send does not fail the render. An adopter with a paid licence sets their own key.

**Build.** `npm run build` also builds the video bundle in `build/video-bundle` and downloads Chrome Headless Shell (about 100 MB, unpacked to about 250 MB in `node_modules/.remotion`). `npm run build:video` rebuilds only those two.

**Source installs on a bare Debian server** need the libraries Chrome uses, plus the packages the Docker image installs:

```bash
apt-get install ffmpeg fontconfig fonts-dejavu-core flite \
  libnss3 libdbus-1-3 libatk1.0-0 libgbm1 libasound2 libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 \
  libatk-bridge2.0-0 libpango-1.0-0 libcairo2 libcups2
```

Debian 13 and Ubuntu 24.04 name some of these with a `t64` suffix (for example `libasound2t64`).

## Checks

```bash
npm run lint         # TypeScript, strict mode
npm test             # unit tests
npm run build        # production bundle
npm run test:render  # narration fitting, plus 30 s and 65 s masters through the file QA checks (needs FFmpeg)
npm run test:e2e     # Playwright acceptance: sign in, render Topic 013, reload, 11 passing checks, a11y, keyboard, failure paths (needs FFmpeg; run npx playwright install chromium once)
```

Tests create and drop their own scratch databases (`mustangmation_test_*`) through `TEST_DATABASE_ADMIN_URL` (default `postgres://claude_dev@localhost:5432/postgres`; the role needs CREATEDB). `npx tsx scripts/db-provision-rehearsal.ts` proves the runtime role has no DDL rights, using throwaway roles and a throwaway database.

CI runs all five, plus a Docker image build, on every pull request.

Server logs are JSON lines on stdout (`LOG_LEVEL`, default `info` in production). Every error the studio shows includes a Reference; search the logs for that ID to find the full error.

## Documentation

| Document | Contents |
| --- | --- |
| [DESIGN.md](DESIGN.md) | Emberline design system tokens, Light/Dark themes, Studio UI components, and isolated 9:16 video canvas boundary |
| [DEVELOPMENT_CHECKLIST.md](DEVELOPMENT_CHECKLIST.md) | Runbook, verification status, readiness review and the milestone checklist to completion |
| [BETA_READINESS.md](BETA_READINESS.md) | Usability findings, provider coverage and shared-beta gates |
| [APPLICATION_ARCHITECTURE.md](APPLICATION_ARCHITECTURE.md) | Data model, storage layout and backend request flow |
| [HANDOFF.md](HANDOFF.md) | Original engineering handoff, domain rules, security invariants and Phase 2 designs |
| [.planning/STATE.md](.planning/STATE.md) | Live phase progress, deployment status, quick-task log, and open checkpoints |

Editorial source material (topic list, retention playbook, prompt checklist, reference stills) is in [`background/`](background/).

## License

No license has been chosen yet. Until one is added, all rights are reserved by the Udoshi-Deiter Collective.
