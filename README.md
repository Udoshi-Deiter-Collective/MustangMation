# Verio

Verio is a desktop web studio for advertising stills, animation and short video. Start with a brief, product page or your own media. Adapt a design across twelve placements, review the finished files and choose where to publish. The video studio supports YouTube Shorts, TikTok, Instagram Reels and Facebook Reels.

[Creator guide](docs/CAMPAIGN_GUIDE.md) · [Illustrated PDF](docs/Verio_New_User_Onboarding_Guide.pdf) · [OpenReel workflow](docs/OPENREEL.md) · [Local setup](#quick-start) · [Tests](docs/TESTING_GUIDE.md)

![Verio Create with a brief, placement selector and example designs](docs/screenshots/12-create.png)

## Choose a starting point

| You have | Start in | What you can do |
| --- | --- | --- |
| A product, brief, photo or clip | **Create** at `/` | Make a still, animation or video. Pick a template, change the offer and try a second shape. Export without a paid generation step. |
| A brand kit or catalog | **Campaigns** at `/studio` | Apply a logo, type, palette and disclosure. Map catalog columns, review translated variants and select rows and sizes for delivery. |
| A script or a narrated story | **Script & storyboard** or **Video studio** at `/production` | Plan scenes, supply or generate visuals, adjust narration and captions, approve the board and review the master. |
| A cut to finish elsewhere | **Export → Editing kit** | Download clips, audio, subtitles, a cut list and optional titles. Reassemble in OpenReel or another editor. |
| A finished short video | **Publish → Upload video** | Check the file, restore the kit’s public copy if desired and prepare separate channel drafts. |

A new account starts with an empty campaign library and one blank production brief. Existing account libraries stay in place. The historical topic collection and example are fixtures for tests and import rehearsals.

## Make a first ad

1. On **Create**, try *A square still for Cedar coffee. “Ready for dawn?” Take 15% off through June 7. Shop now.* Add your own photo or choose a starting design. Select **Create ad**.
2. Check **Copy** and **Design**. Add a destination and any required wording. In **Product**, position a separate packshot over the background. Review each crop at the intended size.
3. Open **Export** for a PNG, JPEG, WebP, video, GIF, HTML5 package, review PDF or batch of placements. Options depend on the creative. Use **Download editable file** to keep the sources and draft. A guest’s unsaved work lives in that browser tab.
4. Sign in for saved campaigns, reviews, production jobs and publishing. Press Control or Command with K to find a project or switch workspaces. Check provider quotes before starting paid work.

![Campaign editor with the ad and controls side by side](docs/screenshots/14-editor.png)

For a moving ad, set each shot’s length, adjust keyframes, trim footage and mix narration with the soundtrack. Import an SRT or [align the captions to the recording](docs/screenshots/21-caption-timing.png). The editor supports 28 named industries and a general option. Check claims, rights, wording, language and destinations before release.

## Review and publish

A campaign can go directly to a vertical master or become a separate storyboard. The video studio retains the topic list and import, source and claim checks, script editor, storyboard critic, optional video and speech providers, durable jobs and version history. Its preview and server master share the same frame drawing code. New productions leave the Verio corner mark off.

![Video production with the monitor and file review](docs/screenshots/06-stage4-video-producer.png)

Review the measured file and selected revision before publishing. External edits start a fresh production. Of the eleven file checks, eight can be measured on a flattened upload. Review the first proof figure, safe zones and fonts visually. See the [editor return guide](docs/OPENREEL.md) for accepted sizes, duration windows, audio requirements and a measured example.

Choose the destination accounts, copy, visibility and schedule. Delivery requires separate confirmation. Check each receipt before retrying a failed destination. The library, schedule and analytics views keep finished videos, pending deliveries and reported results accessible.

![Platform selection and post review](docs/screenshots/07-stage5-publisher-monitor.png)

## Quick start

Use Node 22.12 or later, PostgreSQL 16 or later, FFmpeg and FFprobe with libx264, AAC and the flite filter, and a current desktop browser. Local video encoding requires WebCodecs. Use a window at least 1024 pixels wide. Portrait and mobile ad sizes remain available as outputs.

Create an empty local database. Set `DATABASE_URL` in an untracked `.env` using [the example](.env.example) as a reference. To choose the first local admin login, set `STUDIO_ADMIN_USERNAME` to an email address and set `STUDIO_ADMIN_PASSWORD` before the initial development start.

```bash
npm ci
npm run db:migrate
npm run dev
```

Open [Create](http://localhost:3000/) for the guest editor, [Campaigns](http://localhost:3000/studio) to sign in, or [Video studio](http://localhost:3000/production) for the production workflow. Try the [desktop exercises](docs/TESTING_GUIDE.md) with disconnected accounts.

Development creates a local admin only if there is no active admin. Keep the development instance on loopback. For a new production installation, set `STUDIO_SETTINGS_KEY`, run `npm run user:create -- --admin you@example.com --name "Your Name"` and open the one-time link privately. Use a separate database for production. See the [administrator guide](docs/Verio_Admin_Credentials_HOWTO_Guide.pdf).

To run in Docker instead, set `POSTGRES_PASSWORD` in `.env` (URL-safe characters; copy `.env.example` first), also set `STUDIO_SETTINGS_KEY` (`openssl rand -hex 32`), create the first admin as described in the comment above `command` in `docker-compose.yml`, then `docker compose up --build -d`. To keep data in a host folder, set `MUSTANGMATION_DATA_MOUNT=./data` and, if the folder is not owned by UID 1000, `MUSTANGMATION_UID`/`MUSTANGMATION_GID` to its owner (HANDOFF.md, Custom data directory). Compose starts a `postgres:16` service, applies migrations and then starts the studio. The studio connects as the image's `POSTGRES_USER`, which is a database superuser: this is meant for self-hosting and development. Host PostgreSQL deployments use `deploy/postgres/provision.sql` for a least-privilege runtime role (see HANDOFF.md, Storage operations).

The video studio supports an illustrated slideshow, animated panels, individual clips and whole films. Available options depend on the storyboard and configured providers. Check narration, captions, required wording and the optional corner mark during assembly.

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
npm run test:e2e     # desktop authoring, file checks, publishing gates, accessibility and recovery
```

Install Chromium once with `npx playwright install chromium`. Set `TEST_DATABASE_ADMIN_URL` to an isolated PostgreSQL instance whose test role has `CREATEDB`. The suites create and drop scratch databases. Keep `RENDER_ENGINE` unset for the default pipeline. Use `VERIO_RENDER_BOARD=1 npm run test:e2e` to exercise the full storyboard assembly as well. See [the test guide](docs/TESTING_GUIDE.md) for external editor trials.

CI runs all five, plus a Docker image build, on every pull request.

Server logs are JSON lines on stdout (`LOG_LEVEL`, default `info` in production). Every error the studio shows includes a Reference; search the logs for that ID to find the full error.

## Documentation

| Document | Contents |
| --- | --- |
| [Campaign guide](docs/CAMPAIGN_GUIDE.md) | First ad, catalog mapping, brand kits, audio, captions, approvals, delivery and recovery |
| [Editing kits](docs/OPENREEL.md) | Clips, WAV stems, SRT, titles, optional manifest, file checks and measured round trips |
| [Product plan](docs/CAMPAIGN_PLAN.md) | Competitor and distribution research, implementation checklist and limits of local evidence |
| [Desktop checklist](docs/UI_CHECKLIST.md) and [test guide](docs/TESTING_GUIDE.md) | Screens, dialogs, keyboard paths, exercises and browser coverage |
| [Identity](docs/BRAND.md) and [design system](DESIGN.md) | Tangerine mark, typography, themes and customer artwork |
| [Local authoring and MCP](docs/Verio_Zero_API_MCP_Authoring_Guide.pdf) | Authoring without provider spend and inspecting media |
| [Architecture](APPLICATION_ARCHITECTURE.md) and [engineering handoff](HANDOFF.md) | Earlier storage, account, operations and integration design |
| [Development checklist](DEVELOPMENT_CHECKLIST.md), [beta report](BETA_READINESS.md) and [phase history](.planning/STATE.md) | Earlier milestones and operator checks |

The [editorial references](background/) are separate from customer projects. See the [OpenReel MIT notice](public/licenses/openreel-video.txt) for the adapted animation and audio work.

## License

No license has been chosen yet. Until one is added, all rights are reserved by the Udoshi-Deiter Collective.
