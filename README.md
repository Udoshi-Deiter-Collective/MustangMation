# MustangMation Studio

A local studio for producing short educational videos for TikTok, YouTube Shorts, Instagram Reels and Facebook Reels. It takes a topic through five stages: topic queue, researched script, storyboard with a critic review, rendered 1080×1920 MP4 with measured file QA, and a publishing package with a telemetry feedback loop.

The current build is a prototype for a supervised local pilot. The seeded Topic 013 episode renders end to end without any API keys.

## Quick start

Requires Node 22.12+ and FFmpeg/FFprobe built with libx264, AAC and flite.

```bash
npm ci
# PostgreSQL 16+ is required. Create a database, then set DATABASE_URL in .env (see .env.example).
npm run db:migrate
npm run dev
```

Open `http://localhost:3000` and sign in with the development seed account `admin@localhost` / `admin`. It exists only when `NODE_ENV` is not `production` and no admin exists yet; production refuses to start while it is active. In production (and for anyone else), create the first admin with `npm run user:create -- --admin you@example.com --name "Your Name"` and open the printed one-time link; `STUDIO_SETTINGS_KEY` (`openssl rand -hex 32`) is required in production. See HANDOFF.md, Accounts and roles. Open Topic 013, then select **Video Producer → Master MP4 (FFmpeg)**.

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

Renders, voiceovers, videos and scene clips run as durable jobs: a Jobs tray shows progress, a job can be cancelled by the person who started it or an admin, interrupted paid work is retried only after a cost confirmation, every render and voiceover is a numbered version, and approvals are tracked per stage so a changed narration forces a new voiceover. See HANDOFF.md, Jobs operations. `npm run test:render` also covers the render job handler and the job load and restart tests (needs FFmpeg).

## Checks

```bash
npm run lint         # TypeScript, strict mode
npm test             # unit tests
npm run build        # production bundle
npm run test:render  # narration fitting, plus 30 s and 65 s masters through the file QA checks (needs FFmpeg)
npm run test:e2e     # Playwright acceptance: sign in, render Topic 013, reload, six passing checks, failure paths (needs FFmpeg; run npx playwright install chromium once)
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

Editorial source material (topic list, retention playbook, prompt checklist, reference stills) is in [`background/`](background/).

## License

No license has been chosen yet. Until one is added, all rights are reserved by the Udoshi-Deiter Collective.
