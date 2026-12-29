# Verio engineering handoff

## Desktop advertising studio

Start with the [creator guide](docs/CAMPAIGN_GUIDE.md), [release checklist and evidence](docs/CAMPAIGN_PLAN.md), [data model](APPLICATION_ARCHITECTURE.md) and [test guide](docs/TESTING_GUIDE.md). The app runs on desktop web. The editor can still create vertical and other mobile placements.

| Task | Entry points | What to preserve |
| --- | --- | --- |
| Make a first ad | [Campaign studio](src/campaign/CampaignStudio.tsx) and [campaign client](src/campaign/client.ts) | Guests can create, export and reopen a [portable draft](src/campaign/portable.ts). Unsaved guest media lasts for the current tab. New accounts start with an empty campaign library, one untitled production brief and no runs. Existing libraries remain intact. |
| Save or review work | [Campaign routes](server/campaign/routes.ts) and [repository](server/campaign/repository.ts) | An invited reviewer sees one revision. Saving a change clears the approval and finished file binding. A template starts a new campaign. |
| Adapt an ad or prepare a video | [Campaign painter](src/campaign/paint.ts), [exports](src/campaign/export.ts) and [production handoff](src/campaign/bridge.ts) | Keep all twelve placements available. The direct master path uses an approved vertical video or animation. The storyboard path starts a separate production with its own approval. |
| Preview and render a storyboard | [Preview player](src/video/PreviewPlayer.tsx), [shared compositor](src/video/compositor/index.ts) and [server encoder](server/masterEncoder.ts) | Leave `RENDER_ENGINE` unset for the default compositor. The player and the server share the 9:16 layout and frame drawing code. Preserve the narration clock, script preflight, optional emblem, disclosures and measured file checks. See the [render contract](docs/RENDER_CONTRACT.md). |
| Edit externally or inspect a cut | [OpenReel workflow](docs/OPENREEL.md), [upload](src/components/UploadVideoModal.tsx) and [frame inspector](src/components/MasterFrameReview.tsx) | Returning an edit creates a fresh production. Review its actual decoded pictures, sound and File QA. The read-only MCP tools `inspect_frames` and `list_overlays` support inspection by agents. Start the stdio server with `--compact` to expose the catalog through `search_studio_tools` and `run_studio_tool`. |
| Publish and track results | [Publish checks](server/provenance/publishGate.ts) and [platform adapters](server/publishers/) | Keep per-channel copy, account selection, consent, schedule, retry and receipts for YouTube Shorts, TikTok, Instagram Reels and Facebook Reels. Local tests simulate delivery. |

## 1. Earlier prototype and integration notes

Sections 1–4 preserve the original topic workflow, file inventory and implementation proposals. Use the paths above for current behavior and the [API and storage overview](APPLICATION_ARCHITECTURE.md) for current persistence. The later operating notes cover existing installations, including the optional legacy renderer.

The original prototype automated a five-stage short-form educational video production pipeline (for TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels):

1. **Stage 1 — The List**: 144 pre-loaded topics across 12 content pillars, priority queue, 12×12 visual matrix, and Stage 1 → Stage 2 JSON seed handoff.
2. **Stage 2 — AI Script Writer**: Gemini Interactions API (`gemini-4-hydrogen`) generating fact-checked stats, learning pearls, payoff-first hooks (3 single-variable variants A/B/C), send triggers, and timed beats for either **62–68s Cross-Post Master** or **30s Rapid Four-Beat** format.
3. **Stage 3 — AI Animator + Critic Gate**: Gemini generates Brand Visual Bible 9:16 storyboards (`#0E1117`, `#00F5A0`, `#FF4D6D`, `#FFFFFF`) and runs a Verification & Refinement Critic Gate to strip trademarks, fix layout clutter, and enforce safe zones (`x 90–990`, `y 270–1250`).
4. **Stage 4 — AI Video Producer + Automated QA Gate**:
   - Browser 2.5D Canvas motion graphics renderer (`1080×1920` logical coordinate space) + claim-free 112 BPM Web Audio synth pluck bed with `-18 dB` ducking.
   - Server-side Gemini TTS (`gemini-3.8-flash-lite-tts` via `v1beta` Interactions API) producing WAV voiceover saved to disk (`data/renders/topic_<code>/`).
   - Server-side **FFmpeg** transcode (`POST /api/media/transcode`) producing **H.264 / AAC / 1080×1920 / 30fps / ≥5 Mbps `.mp4`** masters + **FFprobe & `silencedetect`** binary QA auditing (`POST /api/media/probe`).
5. **Stage 5 — AI Publisher & Monitor + Feedback Loop**: Platform-tailored metadata generation (TikTok, YT Shorts, IG Reels, FB Reels), monetization readiness tracking (TikTok CRP >60s & >5s gate, YT Shorts Feb 1 2027 10M/90d cliff, IG Sends÷Reach, FB Creator Fast Track), 48h telemetry table, and closed-loop actions that directly mutate Stage 1 queue priority, Stage 2 learned hooks, and Stage 3 learned visual templates.

### Runtime Stack
- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite 8 (`src/`).
- **Backend**: Express 4 + `tsx` (`server.ts`, `server/*.ts`) serving REST APIs, Streamable HTTP MCP (`/api/mcp`), and Vite dev middleware (dev) or static `dist/` (production).
- **Database**: PostgreSQL 16/17 via `postgres` (postgres.js 4), schema `studio`, hand-written forward-only SQL migrations in `server/db/migrations` (`npm run db:migrate`). Workspace records and admin settings are in the database; renders, backups and the settings key file stay in `DATA_DIR`.
- **AI SDK**: `@google/genai` (`^2.4.0`) using the **Interactions API** (`ai.interactions.create`).
- **Media Engine**: System `ffmpeg` and `ffprobe` invoked via `child_process.execFile` (`server/mediaEngine.ts`).
- **MCP Server**: Spec-compliant JSON-RPC 2.0 MCP server (`server/mcpServer.ts`) accessible over **Streamable HTTP** (`POST /api/mcp`) and **stdio** (`mcp-stdio.ts` / `npm run mcp`).
- **Packaging**: Multi-stage `Dockerfile` (Node 22 + FFmpeg + non-root user + healthcheck) and `docker-compose.yml` (a `postgres:16` service on the `pgdata` volume plus the studio, which migrates then starts; `/app/data` in the `studio-data` named volume) (set `MUSTANGMATION_DATA_MOUNT=./data` for a host bind mount, plus `MUSTANGMATION_UID`/`MUSTANGMATION_GID` if it is not owned by UID 1000).

---

## 2. Repository File Inventory

### Root & Docker
- `Dockerfile` — Multi-stage build (`node:22-bookworm-slim`), installs `ffmpeg` + `curl`, builds `dist/`, runs `node --import tsx server.ts` as non-root user `node` (UID 1000 by default; compose can override with `MUSTANGMATION_UID`/`MUSTANGMATION_GID`) on port `3000`.
- `docker-compose.yml` — Local container runner storing `/app/data` in the `studio-data` named volume (`MUSTANGMATION_DATA_MOUNT=./data` for a bind mount), reading `.env`, with commented templates for Phase 2 `postgres` + `redis`.
- `.dockerignore` — Excludes `node_modules`, `dist`, `data`, `.env`, `.git`, `.playwright-cli`.
- `.env.example` — Complete environment template for Phase 1 + Phase 2 variables.
- `package.json` — Scripts: `dev`, `start`, `mcp`, `build`, `lint`, `test`, `test:render`, `test:e2e`.
- `server.ts` — Express entrypoint mounting all REST routes, `/api/mcp`, and Vite middleware (dev) / static `dist/` (prod).
- `mcp-stdio.ts` — Stdio JSON-RPC 2.0 MCP entrypoint for Claude Desktop / Codex CLI / Cursor.

### Backend Modules (`server/`)
- `server/storage.ts` — Atomic local disk JSON workspace persistence (`data/workspace.json`), render artifact directory management (`data/renders/topic_<code>/`), and strict path-confinement validators (`resolveConfinedPath`, `assertSafeTopicCode`, `assertSafeFilename`).
- `server/pipelineService.ts` — Shared Gemini Interactions API business logic for Stages 2, 3A, 3B, 4 (TTS), 5A, and 5C. Consumed by both Express routes and MCP tools.
- `server/mediaEngine.ts` — `ffmpeg` / `ffprobe` capability detection, WebM+WAV → 1080×1920 H.264/AAC ≥5 Mbps MP4 transcoding, and FFprobe + `silencedetect` binary QA evaluation.
- `server/mcpServer.ts` — MCP JSON-RPC 2.0 router exposing the studio's tools and resources.
- `server/*.test.ts` — Unit tests (`node:test`) covering storage confinement, FFmpeg/FFprobe binary QA, and MCP protocol handlers.

### Frontend (`src/`)
- `src/types/pipeline.ts` — Canonical TypeScript domain types (`PipelineWorkspaceState`, `TopicItem`, `ProductionRun`, `Stage2ScriptOutput`, `Stage3StoryboardOutput`, `Stage4ProducerOutput`, `Stage5PublisherOutput`, `MonetizationProfile`, etc.).
- `src/data/topics.ts` — All 144 topics verbatim across 12 content pillars.
- `src/data/sampleRun.ts` — Pre-loaded Topic #013 (*Why Ice Floats*) complete sample run, `SYSTEM_PROMPT_BLOCK`, `DEFAULT_BAN_LIST`, `[TEST]` A/B hypotheses, initial hooks/templates, and monetization baseline.
- `src/utils/qaValidator.ts` (+ `.test.ts`) — Deterministic Stage 4 Automated QA Gate + negative-prompt scanner + monetization readiness calculator.
- `src/utils/feedbackEngine.ts` (+ `.test.ts`) — Stage 5 telemetry rate math (saves/1K, shares/1K, sends÷reach, likes÷reach) and pure workspace mutation engine.
- `src/utils/canvasRenderer.ts` — 1080×1920 9:16 2.5D motion-graphics renderer (8 animated vector templates, burned captions in `y 950–1250`, TikTok/IG/YT safe-zone overlays).
- `src/utils/audioEngine.ts` — Claim-free 112 BPM lo-fi synth pluck Web Audio engine + WAV voiceover ducking mixer.
- `src/utils/apiClient.ts` — Typed frontend REST client for `/api/workspace`, `/api/pipeline/*`, and `/api/media/*`.
- `src/components/*` — `Sidebar.tsx`, `TopBar.tsx`, `Stage1TopicList.tsx`, `Stage2ScriptWriter.tsx`, `Stage3Animator.tsx`, `Stage4VideoProducer.tsx`, `Stage5PublisherMonitor.tsx`, `PlaybookRulesView.tsx`.
- Emberline UX upgrades (quick 261220-emb, 2026-12-20), UI only:
  - `CriticDiffReview.tsx`: Stage 3 per-scene critic diffs; pure logic in `src/utils/criticDiff.ts`.
  - `Stage2HookComparison.tsx` and `Stage2CompileProgress.tsx`: hook rubric logic in `src/utils/hookRubric.ts`.
  - `AutopilotPlanPanel.tsx`.
  - `PublishCheckpointDialog.tsx`: per-operation publish approval.
  - `PlatformPublishCards.tsx` (one card per platform in Stage 5).
  - `StageActionBar.tsx`, `StageMenu.tsx`: the same bar on every stage (back, status, one main button) and its "More" menu (exports, delete). `src/utils/stageActions.ts` decides the main button and is unit tested; change the order there, not in the components.
  - `Stage5TelemetryChart.tsx`.
  - `Stage5FeedbackDiff.tsx`.
  - `PlaybookMemoryPanel.tsx`.
  - `AdminRouteMetaStrip.tsx`: model and provider routing.
  - Upgraded CitationEditor, ClaimsSignOffSheet, ConflictDraftsPanel, JobStatusPanel, JobsTray, CatalogueCharts, FileQaReport, UploadVideoModal, AdminAuditSection and AdminCredentialRow.
  - E2E coverage is in `e2e/waves-ux.spec.ts`.
- `src/components/aicanvas/`: AI Canvas MIT components vendored into the repo; nothing fetches them at runtime.
  - Andromeda widgets in `andromeda/components/`: TrendChart, Gauge, Waveform, DataTable, DateRangePicker, SegmentedControl, Tooltip, IconButton, CornerMarkers.
  - Standalone: `upload-progress`, `delete-button`, `expanding-tabs`.
  - They are styled through the `--andromeda-*` → Emberline token bridge in `src/index.css` (see DESIGN.md, "Vendored widgets").
  - Icons for these widgets are in `src/components/icons/`. App chrome stays on `lucide-react`.
  - Runtime deps: `framer-motion`, `recharts`, `clsx`, `tailwind-merge`, `class-variance-authority`.
  - `components.json` configures the shadcn CLI and the `@aicanvas` registry. Adding a component needs `AICANVAS_TOKEN` in your shell; neither the server nor the build reads it.
- `public/brand/` contains the Tangerine identity. `public/campaign/` contains original, replaceable template photography. `src/video/brand.ts` defines the optional emblem for every video renderer.

---

## 3. Production API and MCP reference

### REST API Endpoints (`server.ts`)
| Method & Path | Purpose |
|---|---|
| `GET /api/health` | Docker healthcheck & runtime capability probe (`database` is `ok`, or the endpoint returns 503 when PostgreSQL is down; `hasGeminiKey`, `ffmpegAvailable`, `ffprobeAvailable`, `dataDir`, `mcpEndpoint`, `mcpAuthProtected`). |
| `GET /api/workspace` | Snapshot of the workspace from PostgreSQL (data, per-item versions, `cursor`). |
| `GET /api/workspace/changes?cursor=` | Items changed since a cursor (the background refresh feed). |
| `POST /api/workspace/batch` | Field-level, per-item writes with merge; per-item `applied` / `unchanged` / `conflict` / `rejected`. Honors `Idempotency-Key`. |
| `PATCH /api/workspace/items/:kind/:id` | Single-item field-level write (same merge and idempotency). |
| `POST /api/workspace/ids` | Reserves topic or pillar IDs. |
| `GET /api/workspace/export` | Full Export JSON (same format as the scheduled backups). |
| `POST /api/workspace/import` | Replace-all import; writes a `workspace-preimport-<stamp>.json` snapshot first. |
| `PUT /api/workspace` | Retired: returns HTTP 410. |
| `POST /api/pipeline/script` | Stage 2 Gemini script + research + 3 hook variants. On the Gemini route the same call is grounded with Google Search (`STAGE2_GROUNDING_ENABLED`); citations come only from returned `url_citation` annotations. MCP `save_script` citations are recorded as editor citations. |
| `POST /api/pipeline/storyboard` | Stage 3A Gemini Brand Visual Bible storyboard. |
| `POST /api/pipeline/critic` | Stage 3B Gemini Critic Gate audit & auto-refinement. |
| `POST /api/pipeline/tts` | Stage 4A TTS. With a `topicCode` that matches a live topic it submits a voiceover job (see Durable jobs below) and ignores `text`: it synthesizes the stored narration and returns the versioned `savedFilename` (e.g. `VID_013_voiceover_v7.wav`). A `topicCode` that matches no live topic, or no `topicCode`, uses the old synchronous path. |
| `POST /api/media/transcode` | Stage 4B FFmpeg transcode (base64 WebM + optional WAV → 1080×1920 30fps H.264/AAC ≥5 Mbps `.mp4`) + FFprobe QA report. |
| `POST /api/media/render-headless` | Master render. Submits a render job (renders the stored run; the posted storyboard is only validated, `409 RUN_CHANGED` if it differs for more than 5 s). Waits up to `JOB_COMPAT_WAIT_SECONDS`, then answers `202 { job }`. |
| `GET /api/jobs`, `POST /api/jobs` | List `{ active, recent, olderCursor }` (`?topicId=`, `?before=<cursor>`; 24 h window plus an `olderCursor`) / submit `{ kind: render\|tts\|scene_clip, topicId, sceneNumber?, prompt?, voice?, force?, then?: 'render' }`. Submit answers `202 { job, deduplicated: 'running'\|'succeeded'\|null, chained }`; `Idempotency-Key` honoured. Role editor. |
| `GET /api/jobs/:jobId` | One job: `state`, `step`, `percent`, `attempt`, `result` or `error`, `cancelledBy`, queue position. |
| `POST /api/jobs/:jobId/cancel` | Cancel a queued or running job. Starter or admin only. |
| `POST /api/jobs/:jobId/retry` | Retry a failed or interrupted job. Paid work needs `{ "confirmPaid": true }` (cost confirmation). |
| `GET /api/topics/:topicId/provenance` | Storyboard approval, active versions, and whether the narration and the master still match the storyboard. |
| `POST /api/topics/:topicId/approvals` | Body `{ stage: "storyboard", revision }`: approves the storyboard at the revision the client saw (`APPROVAL_STALE` if it moved, `APPROVAL_BLOCKED` if there is no storyboard yet). Append-only; source `user` (or `mcp` / `migrated`). Role editor. Older `voiceover`, `master` and `claims` rows stay as history and are ignored. |
| `POST /api/topics/:topicId/claims/review`, `.../claims/skip` | Body `{ revision }` from `provenance.claims.revision`: records that the AI critic's claim warnings were reviewed or skipped, with who and when (`APPROVAL_STALE` if the warnings moved, `APPROVER_REQUIRED` without a named person). Optional; no publish step reads it. |
| `POST /api/topics/:topicId/citations/find` | "Find sources" in Stage 2. Body `{ mode: "unsourced"\|"all" }`: one paid web search with the configured AI provider, link-checked, stored on the stats. Free when nothing needs a source. Role editor. |
| `GET /api/topics/:topicId/caption-timings`, `PUT .../caption-timings` | Read the caption word-timing basis, baseline and editor edits / write corrected timings (`TIMINGS_STALE` 409 if the basis moved, `RUN_CHANGED` 409; a reset drops edits). An edit stales the master only. |
| `POST /api/topics/:topicId/master/requalify` | Re-measure the stored active master with no render and no provider call ("Re-run QA"); studio masters must be current (`MASTER_NOT_CURRENT`); one at a time per topic (`REQUALIFY_IN_PROGRESS`). |
| `POST /api/media/probe` | Runs FFprobe + FFmpeg `silencedetect` on an existing artifact on disk. |
| `GET /api/media/artifacts/:topicCode` | Lists saved `.mp4`/`.wav` renders for a topic. |
| `/api/media/scene-clips*` | Scene clip start/refresh. Start submits a scene clip job (waits up to `JOB_COMPAT_WAIT_SECONDS`, then `202 { job }`). Refresh no longer calls the provider: status comes from the active clip version, then the newest clip job, then `.clips` metadata. |
| `GET /api/media/download/:topicCode/:filename` | Downloads a saved render artifact (path-confined). |
| `POST /api/pipeline/publish-package` | Stage 5A multi-platform metadata package. |
| `POST /api/pipeline/feedback` | Stage 5C AI telemetry analysis & 3 cross-stage feedback actions. |
| `POST /api/mcp` | Streamable HTTP JSON-RPC 2.0 MCP endpoint. Accepts a personal MCP token (acts as its owner) or the deprecated shared `MCP_API_TOKEN` (built-in Service identity, editor rights). |
| `/api/auth/*` | Public sign-in surface: `GET session`, `POST login`, `POST logout`, `POST links/inspect`, `POST links/accept` (invite and reset links), `GET oidc/start`, `GET oidc/callback`. |
| `/api/account/*` | The signed-in user: profile, `POST password`, sessions (list, revoke one, revoke others), MCP `tokens` (list, create, delete), `PUT preferences`. |
| `/api/admin/users`, `/api/admin/invites`, `/api/admin/audit` | Admin only: user list and lifecycle (invite, re-issue, revoke, role, disable/enable, revoke sessions, reset), and the read-only audit trail. |
| `GET /api/settings/summary` | Redacted provider settings for every signed-in user (no secret values). |

All routes except `/api/health`, `/api/auth/*` and `/api/mcp` (which authenticates its own bearer token) require a session; the role of each route is in `server/auth/routePolicy.ts`. Mutating session requests also pass a CSRF check.

Mutating requests accept an `Idempotency-Key` header (8-128 characters); a replay returns the stored response with `Idempotent-Replayed: true`.

#### Durable jobs and approvals (Phase 4)

- **Roles:** every job and approval route needs role editor; cancel is allowed only for the person who started the job or an admin (`JOB_CANCEL_FORBIDDEN` otherwise).
- **Error codes** (body `{ error, code, details, correlationId }`): `NARRATION_STALE` (409, narration changed after the voiceover; render refused, no override), `RUN_CHANGED` (409, legacy render body differs from the stored run), `JOB_NOT_FOUND`, `JOB_CANCEL_FORBIDDEN`, `JOB_ALREADY_FINISHED`, `JOB_RETRY_CONFIRM_REQUIRED` (retrying paid work without `confirmPaid`), `JOB_NOT_RETRYABLE`, `APPROVAL_STALE` (the approved revision no longer matches the current one) and `APPROVAL_BLOCKED` (there is no storyboard to approve yet).
- **Deduplication:** a submit whose fingerprint matches an active job returns that job; one matching a succeeded job reuses its result unless `force` (New take) is set. A New take is audited and paid providers charge again.
- **Compat endpoints** (`POST /api/media/render-headless`, `POST /api/pipeline/tts` with `topicCode`, the scene-clip start route) run a job, wait up to `JOB_COMPAT_WAIT_SECONDS` (default 300), then answer `202 { job }`; poll `GET /api/jobs/:jobId`.
- **Voiceover then render:** submitting a render whose voiceover is not current queues the voiceover first and the render waits on it.
- **Job view:** `JobView` includes `cancelledBy` (display label; `userId` is known only when the canceller is the starter).

### MCP Tools (`server/mcpServer.ts`)
1. `list_topics` — Query the current workspace queue.
2. `pull_next_topic` — Fetch highest-priority queued Stage 1 → Stage 2 JSON seed.
3. `generate_script` — Run Stage 2 and persist to disk.
4. `generate_storyboard` — Run Stage 3A and persist to disk.
5. `run_critic_gate` — Run Stage 3B Critic refinement and mark storyboard approved.
6. `synthesize_voiceover` — Start Stage 4A voiceover as a durable job; writes a versioned `VID_<code>_voiceover_v<N>.wav` under the account's `renders/topic_<code>/` (`DATA_DIR` for the original library, `DATA_DIR/workspaces/<id>/` for an account). Params `topicId`, `voice`, `force`, `waitSeconds` (default 300, max 900). Returns `jobId` and `artifactVersionId`; it no longer returns `savedPath`.
7. `run_qa_gate` — Evaluate deterministic QA Gate + optional FFprobe binary audit.
8. `generate_publish_package` — Run Stage 5A metadata compilation.
9. `apply_telemetry_feedback` — Run Stage 5C analysis and/or apply feedback mutations across Stages 1–3.
10. `render_master_mp4` — Render the approved storyboard as a master job. Params `topicId`, `force`, `waitSeconds` (default 300, max 900, `MCP_JOB_WAIT_SECONDS`). Returns the QA report with `jobId` and `artifactVersionId`; refuses stale narration (`NARRATION_STALE`). If the wait runs out it returns the job to follow.
11. `generate_scene_clip` — Start a paid scene clip job (`topicId`, `sceneNumber`, optional `prompt`, `force`, `waitSeconds`, default 0 so it returns the queued job).
12. `generate_video` — Start one paid video of the whole approved storyboard (`topicId`, optional `model` from `VIDEO_MODELS` in `src/utils/wholeVideo.ts`, `force`, `waitSeconds`, default 0). Needs the `one-pass` video route; with it, `generate_scene_clip` is refused.
13. `get_job` — Read one job (`jobId`).
14. `list_jobs` — Active and recent jobs, optionally for one `topicId`.
15. `cancel_job` — Cancel a queued or running job (starter or admin only).
16. `inspect_frames` — Return JPEG stills of the finished video, or of the generated AI video with `source: "video"`. Params `topicId`, `times` (seconds) or `frames` (zero-based), up to 8, `maxSize`, `includeImage`. Read-only; the file comes from the artifact record, never from the caller.
17. `list_overlays` — List recorded captions, figures, labels and the brand mark with position, timing and safe-zone status. Params `topicId`, `timeSec`. Uploaded videos and canvas renders have no recorded positions (`LAYOUT_NOT_RECORDED`).

**Compact mode:** start stdio with `npm run mcp -- --compact` to advertise two tools, `search_studio_tools` and `run_studio_tool`, for clients with a small tool limit. Role checks, audit rows and idempotency apply to the tool that is really run. A client that approves tools by name cannot tell them apart in this mode, so use the full list there.

`save_storyboard` with an approved status now also records an approval (source `mcp`). Job tools submit inside the idempotency lock but wait outside it, so a retried `idempotencyKey` returns the same job; a refused submit (for example `NARRATION_STALE`) is not stored under the key, so the agent can fix the cause and retry.

**stdio mode:** `mcp-stdio.ts` runs no job runtime (`noJobRuntime`). A job-backed tool call over stdio never waits: it enqueues the job and returns it immediately with a message that the web server runs it. Progress therefore requires a web process with `JOB_WORKER_ENABLED=true` running against the same database; without one the job stays queued. Call with `waitSeconds: 0` and poll `get_job` once a worker is up.

The mutating tools (`generate_script`, `generate_storyboard`, `run_critic_gate`, `synthesize_voiceover`, `render_master_mp4`, `generate_scene_clip`, `generate_video`, `cancel_job`, `run_qa_gate`, `generate_publish_package`, `apply_telemetry_feedback` and the zero-API authoring tools `save_script`, `save_storyboard`, `save_publish_package`, `save_feedback_actions`) accept an optional `idempotencyKey` and return the structured code `EDIT_CONFLICT` when another editor changed the same fields. The stdio entrypoint (`npm run mcp` / `mcp-stdio.ts`, used by Claude Code, Claude Desktop and Codex CLI for zero-API authoring) now needs `DATABASE_URL` (the runtime role) in the MCP client's environment. It checks the schema, runs the first-start bootstrap, and refuses to start (message on stderr only) if the schema is not current.

### MCP Resources
- `mustangmation://workspace/summary`
- `mustangmation://playbook/system-prompt`
- `mustangmation://topics/queue`

---

## 4. Phase 2 implementation history

The implementation proposals below record the original scope. Check the status beside each heading before planning follow-up work.

### Task P2.1 — Fully Headless Server-Side 2.5D MP4 Renderer (Decouple from Browser) — **Shipped** (headless renderer, `POST /api/media/render-headless`, MCP `render_master_mp4`)
The prototype recorded WebM in the browser. Stage 4 now submits a durable server job for the master. The browser can still export a local draft. MCP callers can submit a full render with no browser tab open.

**What to build**:
1. Create `server/headlessRenderer.ts` using either **Remotion** (`@remotion/renderer`) OR **Playwright + `canvasRenderer.ts` frame stepping** + FFmpeg stdin pipe (`image2pipe` PNG frames at exact 30fps):
   - **Recommended fast path**: Add a headless route (e.g., `/render-frame?topicId=...`) or run `node-canvas` / `@napi-rs/canvas` directly with `src/utils/canvasRenderer.ts` so every frame `0 .. durationSec * 30` renders deterministically at true **1080×1920** (no real-time waiting, no dropped frames).
   - Pipe raw PNG/RGBA frames directly into `ffmpeg` via `spawn('ffmpeg', [...])` (never `shell: true`) and mix the saved `VID_<code>_voiceover.wav` + synthesized claim-free 112 BPM synth loop using FFmpeg's `sidechaincompress` (`-18 dB` ducking under narration) and `loudnorm=I=-14:TP=-1.5:LRA=11`.
   - Burn synced ASS/SRT captions strictly within `y 950–1250` (max 2 lines, 5–7 words/line) if not already drawn on canvas.
2. Expose a new REST endpoint `POST /api/media/render-headless` and a new MCP tool `render_master_mp4` in `server/mcpServer.ts` that runs:
   - Headless render → `VID_<code>_1080x1920_30fps_master.mp4`
   - Automatic `probeMediaFile()` binary QA Gate (Fail = return actionable QA failure payload; do not mark ready).
3. Update `Dockerfile` if Chromium or `@napi-rs/canvas` native libs are added.

**Acceptance criteria**:
- Calling `render_master_mp4` via MCP (`curl POST /api/mcp`) with no browser open produces a valid `1080×1920`, `30fps`, `H.264/AAC`, `≥5 Mbps` `.mp4` on disk whose `probeMediaFile()` report passes all 6 hard binary QA checks.

---

### Task P2.2 — Real Multi-Platform Publishing Connectors (OAuth + Upload APIs) — **Built, not live-verified** (adapters in `server/publishers/`, `POST /api/publish/:platform` and `/api/publish/all`, commit 29c2bb0; see .planning/ROADMAP.md Phase 7)
Stage 5 supports manual tracking and connected publishing. Validate each configured account and visibility setting before a live pilot.

**What to build**:
Create `server/publishers/` with a shared interface:
```ts
export interface PublishRequest {
  topicCode: string;
  mp4FilePath: string;
  pkg: PublishingPackage;
  mode: 'unlisted_check' | 'draft' | 'publish';
}
export interface PublishReceipt {
  platform: 'YouTube Shorts' | 'TikTok' | 'Instagram Reels' | 'Facebook Reels';
  externalPostId: string;
  status: 'unlisted_checking' | 'copyright_claimed' | 'draft' | 'published';
  url?: string;
  checkedAt: string;
}
```
Implement 3 concrete adapters:
1. **`server/publishers/youtube.ts` (YouTube Data API v3)**:
   - OAuth2 refresh token flow (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`, scopes: `youtube.upload`, `youtube.force-ssl`, `yt-analytics.readonly`).
   - **Mandatory Playbook Rule**: Always upload with `status.privacyStatus = "unlisted"` first. Poll `videos.list(part=contentDetails,status)` to verify `licensedContent === false` and zero copyright/Content ID claims before flipping `privacyStatus` to `"public"` and updating `stage4.youtubeUnlistedVerified = true`.
2. **`server/publishers/tiktok.ts` (TikTok Content Posting API v2)**:
   - Uses `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_ACCESS_TOKEN` (`video.upload`, `video.publish`, `video.list`).
   - Supports `PULL_FROM_URL` or `FILE_UPLOAD` chunked upload (`post/publish/inbox/video/init/` for draft review or `post/publish/video/init/` once audited).
   - Verify duration `> 60.0s` before submitting for Creator Rewards Program eligibility.
3. **`server/publishers/meta.ts` (Meta Graph API for IG Reels & FB Reels)**:
   - Uses `META_APP_ID`, `META_APP_SECRET`, `META_PAGE_ACCESS_TOKEN`, `IG_BUSINESS_ACCOUNT_ID`, `FB_PAGE_ID`.
   - Because Meta Reels Container API requires a publicly reachable HTTPS `video_url`, upload the MP4 to a signed S3/Cloudflare R2 URL or expose a signed one-time token URL via `MEDIA_PUBLIC_BASE_URL` (e.g., local Cloudflare Tunnel).
   - Poll container `status_code === "FINISHED"`, then call `media_publish`, and optionally post the pinned comment ask via `/{media-id}/comments`.

4. Add routes `POST /api/publish/:platform` and `POST /api/publish/all`, plus MCP tool `publish_episode` (`mode: "unlisted_check" | "draft" | "publish"`).
5. Wire Stage 5 UI (`Stage5PublisherMonitor.tsx`) with per-platform "Publish / Upload Unlisted" actions showing live `PublishReceipt` links and claim-check status.

#### Zernio transport (alternative, 2026-12-20; per user since 2026-12-22)

Zernio (zernio.com) can publish to all four platforms; the direct adapters above are unchanged and remain available. An admin picks the transport for the whole studio, and **each user connects their own Zernio account**.

- **Credential**: every user enters their own key in Account → Zernio. It is checked against Zernio, stored in `studio.user_zernio_connections` (AES-256-GCM with the settings key, bound to the user id) and never returned, revealed, logged or shown to admins.
- **No fallback**: `ZERNIO_API_KEY` and any old admin `zernio` credential are never used to publish. A user without a connection gets a 400 before anything is uploaded. The shared MCP service identity has no user, so it cannot publish through Zernio.
- **Default transport**: `ZERNIO_API_KEY` in the environment only makes `zernio` the default while no transport is saved in Admin; otherwise the default is `direct`.
- **Accounts and readiness**: accounts are connected in the Zernio dashboard. A platform is ready for a user when their key sees exactly one active account for it, or they chose one of several. A chosen account that disappears blocks the platform; the studio never switches to another account by itself.
- **Auto-publish**: a slot uses the connection of the user who owns its library, whoever created the slot. No active owner or no connection marks the slot `failed`.
- **Key rotation and restore**: `settings:rotate-key` re-encrypts these keys and `backup:restore` proves them, together with the admin credentials.
- **Flow**: `POST /v1/media/presign` then an unauthenticated `PUT` of the master (once per publish call, hosts pinned to `*.r2.cloudflarestorage.com` / `*.zernio.com`), then one `POST /v1/posts` per platform (with an `Idempotency-Key`) and a bounded poll of `GET /v1/posts/{id}` (5 s interval, 60 s timeout). Provider logs show `zernio`.
- **Modes**: YouTube visibility matches the direct adapter (unlisted stays `unlisted_checking`). TikTok `inbox_draft` and `direct_private` both go to drafts (TikTok-for-Business connections can only post publicly through Zernio); `direct_public` publishes. Instagram has no draft mode via Zernio and rejects `draft` rather than publishing live. Facebook `draft` uses `facebookSettings.draft`.
- **Not live-verified**: no live publish has been run through Zernio. Tests use a fake fetch only.

**Cutover from the shared key (once, after deploying migration 0010):**

1. Turn auto-publish off if anything is scheduled: a slot that comes due before its owner connects is marked `failed`. Then deploy with `scripts/deploy.sh --migrate`. From then on the shared key no longer publishes for anyone.
2. An admin opens Studio & Automation, selects Zernio and saves the transport. Do this before step 4: without a saved transport, removing the variable switches the default back to `direct`.
3. Each user enters their own key in Account → Zernio.
4. Remove `ZERNIO_API_KEY` from `/etc/mustangmation/app.env`, restart, and revoke that key in Zernio unless one user kept it as their own. If an admin `zernio` credential was ever saved, its row in `studio.admin_credentials` is now unused and can be deleted by hand.

**Rolling back past migration 0010:** the previous release refuses to start while the database lists a migration it does not know, so `deploy.sh --rollback` *and the automatic rollback after a failed health check* leave the studio down until this is run as the owner role: `delete from studio.schema_migrations where version = '0010';`, then restart. Keep the table; the migration can be applied again later.

---

### Task P2.3 — Automated 48-Hour Telemetry Ingestion & Autonomous Scheduler

**Shipped for posts published through Zernio (2026-12-22); the autonomous daily pipeline below is still open.**

- `server/analytics/telemetryCollector.ts` runs on worker instances every 30 minutes and only issues GET requests. Each library is read with its active owner's own Zernio key; without one, nothing is collected.
- **When**: views, likes, shares and saves are taken once, at the first Zernio sync 48-96 h after publishing. A post that misses that window (an outage, a key connected late, or posts already older than that when this shipped) is not collected at all, because later totals are not 48 h figures. Retention is taken from 72 h and re-read every 3 h; YouTube settles after about 5 days. A metric still missing after 7 days is `n/a`.
- **Not reported is `null`, never 0** (`holdRate3sPct`, `passRate5sPct`, `avgViewedPct`, `shares`, `saves`), and is left out of averages. Instagram has no 5 s figure; Facebook and YouTube have no saves.
- **Manual entry wins**: metrics typed by a person are listed in the row's `manualFields` and never overwritten. Simulated rows are replaced. Clearing a cell lets collection fill it again while the window is open.
- **Merging**: telemetry merges per platform, so a collected row and an edit to another platform do not conflict.
- **Limits**: a YouTube video uploaded unlisted is measured from its upload, not from when it was made public. Posts made directly on a platform are not matched to a topic. The top comment theme is still manual.
- **Rolling back** to a release before this one: older builds reject `null` in the four newly nullable fields, so first run (it turns unreported metrics into 0, which stay 0 after upgrading again), as the owner role, `update studio.run_telemetry set value = value || (select jsonb_object_agg(k, 0) from unnest(array['holdRate3sPct','passRate5sPct','avgViewedPct','shares']) k where value -> k = 'null'::jsonb) where value @? '$.keyvalue() ? (@.value == null && (@.key == "holdRate3sPct" || @.key == "passRate5sPct" || @.key == "avgViewedPct" || @.key == "shares"))';`

**Current limitation**: posts published through the direct adapters are not collected automatically.

**What to build**:
1. Create `server/analytics/collector.ts`:
   - **YouTube Analytics API**: Fetch `views`, `engagedViews` (when available), `averageViewPercentage`, `likes`, `shares` for each published `externalPostId`.
   - **TikTok Creator/Display API**: Fetch view count, 5-second pass rate (revenue KPI), saves, shares, likes, and top comments.
   - **Meta Graph Insights API**: Fetch IG Reels & FB Reels `plays`, `reach`, `shares` (`sends ÷ reach`), `saved`, `likes` (`likes ÷ reach`), and monthly Account Status check.
2. Create `server/scheduler.ts` (using `node-cron` or BullMQ repeatable jobs):
   - Daily queue check: pull next topic, run Stages 2 → 3A → 3B → 4 (headless MP4 + QA Gate).
   - T+48h post-publish trigger: pull live platform analytics → call `runStage5FeedbackGeneration()` → persist proposed feedback actions (with configurable `AUTO_APPLY_FEEDBACK=true|false` safety toggle).
3. Expose MCP tool `sync_platform_telemetry` (`topicId`).

---

### Task P2.4 — Database Migration (SQLite/Drizzle or PostgreSQL) & Job Queue — **Shipped (PostgreSQL); job queue shipped in Phase 4** (phase 2: `studio` schema, field-level merge, idempotency, `db:migrate`, `db:import`; see section 7 "Storage operations")
**Original limitation (resolved for storage; the job queue shipped in Phase 4 as PostgreSQL-backed `studio.jobs`, not BullMQ/Redis; see "Jobs operations")**: State is stored atomically in `data/workspace.json`, which is ideal for single-user local usage but does not support concurrent worker processes or historical telemetry time-series queries.

**What to build**:
1. Add Drizzle ORM + `better-sqlite3` (zero extra Docker container needed) or `pg` (uncomment `postgres` + `redis` in `docker-compose.yml`).
2. Keep the function signatures in `server/storage.ts` intact (or async wrappers) and create normalized tables:
   - `topics` (144 seed rows + custom topics, indexed by `priority`, `status`, `pillar_id`)
   - `production_runs` (`topic_id`, `format`, `stage2_json`, `stage3_json`, `stage4_json`, `stage5_json`, `updated_at`)
   - `render_artifacts` (`topic_id`, `filename`, `mime_type`, `size_bytes`, `ffprobe_qa_json`, `created_at`)
   - `publish_receipts` (`topic_id`, `platform`, `external_post_id`, `status`, `published_at`)
   - `telemetry_snapshots` (`topic_id`, `platform`, `captured_at`, `metrics_json`)
   - `oauth_credentials` (encrypted-at-rest refresh/access tokens using AES-256-GCM key from `TOKEN_ENCRYPTION_KEY` env var)
   - `learned_hooks`, `learned_templates`, `ban_list`, `ab_hypotheses`
3. Add BullMQ (`redis`) or SQLite-backed job queue (`jobs` table) for long-running FFmpeg renders and YouTube claim-check polling, with `GET /api/jobs/:jobId` polling endpoint for the UI.

---

### Task P2.5 — Outbound MCP Client Connections (Research, Assets, Calendar)
**Current limitation**: Verio currently acts as an **MCP Server** (`server/mcpServer.ts`). It does not yet connect outbound as an **MCP Client** to external MCP servers.

**What to build**:
1. Install `@modelcontextprotocol/sdk` and create `server/mcpClientManager.ts` reading a `mcp-clients.json` config file (stored in `DATA_DIR`).
2. Connect optional external MCP servers into pipeline stages:
   - **Stage 2 (Research)**: Call a configured Web Search / Brave / Perplexity MCP tool to ground `researchStats` with real-time citations before passing context to `runStage2ScriptGeneration()`.
   - **Stage 1 / 5 (Editorial Calendar)**: Sync topic statuses and publish receipts to Notion, Airtable, or Google Sheets MCP servers.

---

## 5. Short-form production rules

The following playbook describes the original editorial formats. Current format checks live in [the media engine](server/mediaEngine.ts), [File QA](server/fileQa.ts) and [the storyboard validator](src/utils/qaValidator.ts). Campaigns use the advertiser’s brand kit, permitted product names, CTA and required wording. Their still and display exports have their own sizes and durations. The [Tangerine identity](docs/BRAND.md) belongs to the app. New video projects leave the Verio mark off.

1. **Length**: Cross-post masters MUST be **62.0–68.0s** (never `60.0s` — TikTok Creator Rewards pays only on videos strictly over `1:00`). Rapid template is `27.0–32.0s`.
2. **Master File Specs**: `1080×1920`, `9:16` full frame, `30 fps`, `H.264 + AAC`, `≥ 5.0 Mbps`, no letterbox/black bars, no watermarks or other-app logos (own Verio logo is allowed).
3. **Safe Zones**: All key visuals/text inside `x 90–990`, `y 270–1250`. Burned captions centered at `y 950–1250`, `≤ 2` lines, `5–7` words/line.
- **Ending** (all formats): a video has a start and an end. No loop or wrap-around: the last words and last shot never lead back into the opening.
4. **Audio**: Never silent (`> 0.5s` silence fails QA). Zero licensed/claimable tracks (a YouTube Short >60s with any copyright claim earns `$0`). Speech starts `≤ 0.33s` (frame 1). First proof number/result appears `< 5.0s`.
5. **Original editorial prompts** excluded `"hey guys"`, `"welcome back"`, `"follow for more"`, `"link in bio"`, silent intros, end cards, or trademarked consumer brand names in scripts/storyboards.
6. **Original editorial palette** used Deep Charcoal `#0E1117`, Mint Green `#00F5A0` (progress), Electric Coral `#FF4D6D` (warnings), Pure White `#FFFFFF` (kinetic type).
7. **YouTube copyright check**: uploads go up unlisted by default. After the upload, check YouTube Studio for copyright claims, then make the video public there. Stage 5 reminds you and has a tick box to note it; it never blocks publishing. Track the **Feb 1, 2027** 10M Shorts views / 90-day revenue threshold.
8. **Stale narration**: a master render is refused (`409 NARRATION_STALE`) when any scene's narration changed after the voiceover was made. There is no override: regenerate the voiceover first.
9. **Versioned filenames**: every render and voiceover is a new numbered file, never overwritten: `VID_<code>_master_v<N>.mp4`, `VID_<code>_voiceover_v<N>.wav`; a master that fails file QA is kept as `..._master_v<N>_failed.mp4`. Scene clips are `VID_<code>_scene_<n>_<taskId>.mp4`; whole videos are `VID_<code>_video_v<N>.mp4`. Files adopted from before Phase 4 keep their names and become version 1.
10. **Measured file QA.** File QA reports six format and five content checks. A failure or missing required measurement blocks the master. See [how the file source affects each check](APPLICATION_ARCHITECTURE.md#measured-file-qa). The main targets include loudness -14 LUFS ±1 (masters are normalised with two-pass linear loudnorm; a near-silent mix cannot reach target and is a real finding), first speech `≤ 0.33 s`, silence `≤ 0.5 s`, first proof `< 5.0 s`, safe zones (`x 90-990`, `y 270-1250`) and the caption band (`y 950-1250`, `≤ 2` lines, `≤ 7` words per line; the 5-word minimum is reported, not gated). For a flattened upload, review the first proof, safe zones and fonts manually.
11. **Publish gates.** Approve the storyboard before rendering. Delivery requires a current master that passes its applicable file checks (`MASTER_NOT_CURRENT`, `MASTER_QA_NOT_MEASURED`). Linked campaign masters require the same approved revision at delivery. Check the required wording and destination limits in each selected channel’s copy. The Phase 5 claims sign-off was removed on 2026-12-24. The claims check on Stages 3 and 5 (Review, Skip claims) is optional and never a gate. It appears only when the critic or the caption writer flagged wording, and a decision holds until flagged text changes or a new warning appears.
12. **Auto-publish confirmation**: turning auto-publish on for a slot, or changing where such a slot posts, needs `confirmAutoPublish: true` (`409 AUTO_PUBLISH_NOT_CONFIRMED`). Moving the time does not.
13. **Published status**: a receipt with status `published` marks its topic published on the server. Unlisted, private and draft uploads do not. "Mark published" is for videos posted elsewhere.

---

## 6. Security Invariants (Preserve Across All Phase 2 Edits)

- **No shell interpolation**: Always invoke `ffmpeg` / `ffprobe` / external CLIs with `execFile` or `spawn` using argument arrays (`shell: false`). Never use `exec()` or template strings with user/AI input.
- **Path confinement**: Every file read/write/download must go through `resolveConfinedPath()`, `assertSafeTopicCode()`, and `assertSafeFilename()` in `server/storage.ts`.
- **Secrets strictly in `process.env`**: Never hardcode API keys or OAuth client secrets; never expose them to Vite (`VITE_*`); encrypt stored OAuth refresh tokens at rest when moving to SQLite/Postgres.
- **Database credentials**: only in server env (`DATABASE_URL`, `DATABASE_MIGRATION_URL`, `POSTGRES_PASSWORD`), never in `VITE_*`. The runtime role is DML-only (no DDL); never log query parameters or connection strings.
- **MCP Auth**: personal MCP tokens are stored as SHA-256 hashes and compared in constant time; the deprecated shared `MCP_API_TOKEN` comparison stays constant-time (`crypto.timingSafeEqual`).
- **Sessions and routes**: sessions are stored hashed in PostgreSQL; every `/api` route must have a `ROUTE_POLICY` entry (the coverage test enforces it); the audit trail is append-only by permissions plus a trigger.
- **Settings key**: never on the data volume in production and never in backups; credential values are never logged or audited.
- **No duplicate paid calls**: a job retries a provider call only before a provider accepted or charged it; once spend is recorded the job fails or is interrupted instead of retrying, and a resume reuses the stored provider task ID rather than submitting again. Retrying paid work by hand needs explicit cost confirmation.
- **Link checker (SSRF)**: `server/linkCheck.ts` only fetches http(s) URLs, resolves DNS itself and pins the validated address, refuses private, loopback and link-local targets, re-validates every manual redirect, and bounds the number of URLs (first 20 distinct), time and response size. Citations are http(s) only and are rendered with `rel="noopener noreferrer"`.
- **Gemini SDK**: Continue using `@google/genai` Interactions API (`ai.interactions.create`) with `store: false` and `apiVersion: 'v1beta'` for `gemini-3.8-flash-lite-tts`.

### Render browser invariants (Remotion)

The browser that renders video is treated as an untrusted fetcher.

1. Composition props are Zod-validated and carry no URL taken from user or model data.
2. Every asset is read from confined storage and served by a loopback listener that the server opens for one render and closes afterwards.
3. `disableWebSecurity` is never set.
4. No environment variable may be named `REMOTION_*`: Remotion passes such variables into the page. `server/remotion/sourceRules.test.ts` fails on one.
5. The render worker never runs as root (`USER node` in Docker, `User=smudoshi` with `NoNewPrivileges=true` under systemd). Chrome runs without its own sandbox, so it only ever loads the studio's own bundle.
6. Browser tabs and frame caches are capped, so one render cannot take most of the server's memory.

---

## 7. Local Docker Runbook & Verification Commands

### Run Locally in Docker
```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY (and optional MCP_API_TOKEN)
docker compose up --build -d

# Verify container health & FFmpeg/MCP availability
curl -s http://localhost:3000/api/health | jq
```

### Connect Claude Desktop / Codex CLI to the Dockerized MCP Server
**Option A — Stdio (recommended for local desktop agents):**
```json
{
  "mcpServers": {
    "mustangmation": {
      "command": "docker",
      "args": ["exec", "-i", "mustangmation-studio", "npm", "run", "mcp"]
    }
  }
}
```
**Option B — Streamable HTTP:**
```bash
curl -s -X POST http://localhost:3000/api/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${MCP_API_TOKEN}" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq
```

### Custom data directory (bind mount)

The default `studio-data` named volume works only for UID 1000 (the image's `node` user). To keep data in a host folder, or to run as another UID:

1. Set `MUSTANGMATION_DATA_MOUNT=./data` (or an absolute path) and `MUSTANGMATION_UID` / `MUSTANGMATION_GID` to the deployment UID in `.env`.
2. Create the directory owned by that UID: `mkdir -p ./data && sudo chown 1001:1001 ./data`.
3. `docker compose up -d` (not `restart`; environment changes need `up`).

Compose runs the studio as `${MUSTANGMATION_UID:-1000}:${MUSTANGMATION_GID:-1000}` with `HOME=/tmp`. If the directory (or an existing `renders`, `backups` or `workspaces` subdirectory) is not writable by that UID, the studio stops at startup with one line: `Verio refused to start: DATA_DIR /app/data is not writable by this process (uid 1001, gid 1001); it is owned by uid ...`. Fix it by chowning the host directory to the container UID, or set `MUSTANGMATION_UID` / `MUSTANGMATION_GID` to the directory owner. `scripts/bind-mount-check.sh` proves UID 1000 and 1001 plus this refusal; it runs only inside an isolated Docker daemon (`MM_ISOLATED_DOCKER=1`).

### Storage operations

All commands read `DATABASE_URL`; `db:migrate` prefers `DATABASE_MIGRATION_URL` (the owner role).

- **First start.** The server checks the schema is current (run `npm run db:migrate` first), then bootstraps storage. If the database has no workspace it imports `DATA_DIR/workspace.json` in one transaction and renames it to `workspace.migrated-<timestamp>.json` (no file: it seeds the sample). `admin-settings.json` is migrated the same way to `admin-settings.migrated-<timestamp>.json`; the key stays in `STUDIO_SETTINGS_KEY` or `DATA_DIR/admin-settings.key`. A `workspace.json` that reappears after initialization is never loaded: an identical copy is renamed to `workspace.migrated-*`, a different one to `workspace.superseded-<timestamp>.json`.
- **Refusal.** On an unreadable or schema-invalid `workspace.json`, an invalid `admin-settings.json`, a record PostgreSQL rejects, a stale schema, or unknown/changed migrations, the server logs a fatal line with a correlation ID, prints a readable message on stderr and exits non-zero. Nothing is changed. Fix the file (or restore from `DATA_DIR/backups/`) or run `npm run db:migrate`, then start again.
- **Migrations.** `npm run db:migrate` applies pending migrations; `npm run db:migrate -- --status` prints the status as JSON and exits 2 if not current. Migrations are forward-only and checksummed.
- **Dry run an import.** `npm run db:import -- --file <path> --check` validates a workspace.json or Export file and prints counts without writing.
- **Restore.** `npm run db:import -- --file <path> --replace-all --yes` replaces the workspace with that file. On an initialized database it first writes `DATA_DIR/backups/workspace-preimport-<stamp>.json`. Without `--yes` it exits 2 and asks for confirmation. Stop other editors first; their browsers will pick the new data up on the next refresh.
- **Backups.** The server writes a full Export to `DATA_DIR/backups/workspace-<stamp>-<seq>.json` every `WORKSPACE_BACKUP_INTERVAL_SECONDS` (default 300) when data changed, keeping the newest `WORKSPACE_BACKUP_LIMIT` (default 48); 0 disables. `workspace-preimport-*.json` is never pruned. These cover studio data only: also take database-level backups of the studio database (`pg_dump`, or base backups) on kylo-ren, and keep the settings key separately.
- **Compose.** Set `POSTGRES_PASSWORD` in `.env` (required, URL-safe). `docker compose up -d --build` starts `postgres:16` (named volume `pgdata`, no published port), waits for its health check, runs `scripts/db-migrate.ts`, then starts the studio. Compose connects the studio (and its migrations) as `mustangmation`, the `POSTGRES_USER` of the official `postgres` image, which is a database **superuser**, not a least-privilege owner role. That is intended for self-hosting and development only; for least privilege, use host PostgreSQL provisioned with `deploy/postgres/provision.sql` (next item).
- **Host PostgreSQL provisioning (least privilege).** Passwords never go on the `psql` command line (a `-v` argument is visible to every local user in `ps` and lands in shell history); `provision.sql` reads them from the environment with `\getenv` (psql 15+). As a superuser: `umask 077; openssl rand -hex 24 > /root/mm_owner.pw; openssl rand -hex 24 > /root/mm_app.pw`, then `MM_OWNER_PASSWORD="$(cat /root/mm_owner.pw)" MM_APP_PASSWORD="$(cat /root/mm_app.pw)" psql -v ON_ERROR_STOP=1 -v db=mustangmation -v owner=mustangmation_owner -v app=mustangmation_app -f deploy/postgres/provision.sql` (hex passwords, no `!`; the files are where the `DATABASE_URL` / `DATABASE_MIGRATION_URL` passwords come from). Migrations run as the owner (`DATABASE_MIGRATION_URL`), the studio as the app role (`DATABASE_URL`), which has SELECT/INSERT/UPDATE/DELETE on schema `studio`, USAGE (nextval only, no setval/ALTER) on its sequences, read-only access to `studio.schema_migrations`, and no DDL. Re-running the script after migrations keeps existing roles and passwords and re-applies these grants. `npx tsx scripts/db-provision-rehearsal.ts` proves all of this locally with throwaway roles and a throwaway database that it removes afterwards.
- **kylo-ren production cutover (operator only).**
  1. Prepare the new build: `npm ci` (Phase 2 adds the runtime dependency `postgres`; `vite build` + restart alone leaves it missing and every step below fails with `ERR_MODULE_NOT_FOUND`), then `npx vite build`. Confirm `psql --version` is 15 or later (`provision.sql` uses `\getenv`). Copy the live `DATA_DIR/workspace.json` to a temp path and run `npm run db:import -- --file <copy> --check`; expect `valid: true` and the expected topic/run counts (no database needed). Take a file-level copy of the whole `DATA_DIR` (including `admin-settings.json` and `admin-settings.key`).
  2. Provision with the `psql` command above.
  3. Give the service **only** `DATABASE_URL` (app role) through a root-only environment file, never through `Environment=` in the unit (any local user can read a unit's environment with `systemctl show`) and never through any `VITE_*` variable: as root, `umask 077; mkdir -p /etc/mustangmation; printf 'DATABASE_URL=postgres://mustangmation_app:%s@localhost:5432/mustangmation\n' "$(cat /root/mm_app.pw)" > /etc/mustangmation/database.env`, then a drop-in `/etc/systemd/system/mustangmation.service.d/20-database.conf` containing `[Service]` and `EnvironmentFile=/etc/mustangmation/database.env`, and `systemctl daemon-reload`. Do **not** give the service `DATABASE_MIGRATION_URL` (owner role, can change the schema): the server never reads it, and least privilege (D-02) means the web process must not hold owner credentials. Keep `STUDIO_SETTINGS_KEY` / `admin-settings.key` unchanged.
  4. Apply migrations as the owner from the operator shell (the shell does not see the unit's environment, and `db:migrate` only loads `.env`), passing the URL for that one command: `DATABASE_MIGRATION_URL="postgres://mustangmation_owner:$(cat /root/mm_owner.pw)@localhost:5432/mustangmation" npm run db:migrate`, then the same prefix with `npm run db:migrate -- --status` and confirm it reports current (this includes migration 0002; the new build refuses to start until every migration is applied). Then `systemctl daemon-reload` and restart the service.
  5. Verify: the log shows the workspace migrated; `workspace.migrated-*.json` and `admin-settings.migrated-*.json` exist; Admin shows the same credential statuses and routing as before; `curl -s https://www.mustangmation.com/api/health` shows `database: ok`; Topic 013 and a recently edited topic match; a small edit in two browsers persists in both; a new `backups/workspace-*.json` appears; host PG backups include the new database.
  - **Rollback.** Stop the service, restore the previous build and the saved `DATA_DIR` copy (rename `workspace.migrated-*.json` and `admin-settings.migrated-*.json` back to their original names), and remove `DATABASE_URL` from the unit. The database can be left in place; the previous build does not read it. **Anything changed after cutover exists only in PostgreSQL and is lost by this rollback.** To keep post-cutover studio edits, run `npm run db:import -- --file <newest backups/workspace-*.json> --check` with the new build first, then put that file in place as `DATA_DIR/workspace.json` before starting the previous build. Admin credential or settings changes made after cutover are not in those backups and must be re-entered.

- **Routine updates after the cutover.** `git merge --ff-only origin/main`, `npm ci`, `npx vite build`; if the release adds migrations, run `db:migrate` as the owner (step 4 above) before restarting; then `systemctl restart mustangmation`. The new build refuses to start while the schema is behind, so a skipped migration shows up as a failed start with a correlation ID, not as data damage.
- **Cutover record (www.mustangmation.com).** Performed 2026-12-17 08:48 EST on kylo-ren (commit `e5d706d`, about 10 s of downtime): database `mustangmation` on host PostgreSQL 17 (psql 18.7), roles `mustangmation_owner` / `mustangmation_app`, `DATABASE_URL` from `/etc/mustangmation/database.env` via drop-in `20-database.conf`. Original file renamed to `data/production/workspace.migrated-2026-12-17T13-48-11-895Z.json` (checksum unchanged); a database export matched it section by section. There was no `admin-settings.json` to migrate (credentials come from the unit's environment file). The cluster is covered by the weekly full `pg_basebackup` job plus the studio's 5-minute workspace backups.

### Jobs operations (Phase 4)

Renders, voiceovers and scene clips run as durable jobs in `studio.jobs`, executed by a worker inside the web process (`JOB_WORKER_ENABLED`, default true).

- **See jobs:** the Jobs tray in the UI, `GET /api/jobs` (`?topicId=`), or SQL on a scratch or staging database: `select id, workspace_id, kind, topic_code, state, step, attempt, error_code from studio.jobs order by created_at desc limit 20;`. Never run write SQL against production jobs; use the API.
- **Per account:** jobs, artifact versions and approvals belong to the account workspace they were made in. The Jobs tray, `/api/jobs`, the provenance routes and the MCP job tools show only the caller's account, admins included; another account's job id answers 404 `JOB_NOT_FOUND`. The shared MCP service token works in the original library. The worker pool and the concurrency limits are shared by all accounts.
- **Cancel:** the Jobs tray or `POST /api/jobs/:jobId/cancel` (starter or admin). A running FFmpeg render is killed; a provider clip task is cancelled provider-side where supported. A Gemini TTS call cannot be aborted mid-call, so cancelling during a paid Gemini voiceover waits for that call to return.
- **States and recovery:** `queued`, `running`, `succeeded`, `failed`, `cancelled`, `interrupted`. After a crash or restart (expired lease), recovery decides per job: no spend yet -> rerun; a stored provider task id -> resume by polling that task; paid work that may already have started -> **interrupted** (never resubmitted automatically). Graceful shutdown gives running jobs `JOB_SHUTDOWN_GRACE_SECONDS`, then applies the same rules. If `JOB_WORKER_ENABLED=false`, no recovery runs on that instance; expired leases wait for a worker-enabled instance.
- **Retry interrupted or failed paid work:** `POST /api/jobs/:jobId/retry` with `{"confirmPaid": true}` after the operator accepts the cost (the UI shows a cost dialog). A job with a known provider task resumes it instead of paying again. A New take (`force`) on identical inputs is audited.
- **Tuning for kylo-ren:** keep `JOB_CONCURRENCY_RENDER=2` (or lower) while other services share the host; limits are global across instances. Raise `RENDER_TIMEOUT_SECONDS` only if legitimate renders time out. Change env values in the unit's environment file and restart the service.
- **Disable the worker on an instance:** `JOB_WORKER_ENABLED=false` serves the web UI and API only; another instance (or the same database's worker) must run jobs. Retention and recovery also stop on that instance. MCP over stdio needs a worker-enabled web process, see MCP Tools above.
- **Whole video (`video` jobs, migration 0012):** one video makes the picture for the entire storyboard, from Runway, Higgsfield, fal.ai, Google Omni or OpenArt. Each provider is one file in `server/videoProviders/`. Models, limits, prices and the prompt are in `src/utils/wholeVideo.ts`; a storyboard that does not fit the chosen model is refused before anything is paid for. Prices there are estimates copied from each provider's price page, so check them when a provider changes its models. The video's own sound is dropped, and Stage 4 changes its speed by at most 15% to match the storyboard's length. A video goes out of date when a scene's action or timing, the style or the characters change, not when the narration does. After a timeout or failed download, Retry collects the same paid video; it is not bought again. Superseded takes are purged after `RETENTION_SUPERSEDED_DAYS`, like other versions.
- **Google Omni films are made in steps:** an opening of up to 15 s, then extensions of 3 to 10 s, up to 30 s. Every step is a separate charge and returns the film so far. The job stores `<steps done>:<interaction id>`, so a retry keeps finished steps; when steps remain, the retry has to be confirmed, and a restart marks the job interrupted instead of buying them. Google does not document whether an extension is billed for the added seconds only (assumed in the estimate) or the whole film; the log line "Google Omni finished a step" records the billed output tokens.
- **Rolling back past migration 0012:** as with 0010, the previous release refuses to start until this is run as the owner role: `delete from studio.schema_migrations where version = '0012';`, then restart. Leave the wider constraints; the migration can be applied again later.
- **OpenArt runs through its own CLI** (`server/openartCli.ts`), because it has no API keys. Any refusal of the paid command counts as possibly charged: the CLI does not say which side of the charge it failed on.
- **Provenance and adoption:** `GET /api/topics/:topicId/provenance` shows the active version, approvals and why anything needs re-approval. On first start after the 0006 migration the studio adopts existing masters, voiceovers and clips as legacy version 1 (no file is renamed or moved). Pre-upgrade staleness cannot be detected; baselines are taken from the current run.

### Retention (Phase 4)

A scheduled purge (first run about 10 minutes after start, then every `RETENTION_INTERVAL_HOURS`, default 24; `RETENTION_INTERVAL_HOURS=0` disables it) runs on worker-enabled instances under an advisory lock, so only one instance purges at a time. It removes: failed, cancelled and orphaned pending versions older than `RETENTION_FAILED_DAYS` (7); superseded, unpublished versions older than `RETENTION_SUPERSEDED_DAYS` (30); finished job rows older than `RETENTION_JOB_DAYS` (90); stale temp entries (7). **Active and published versions are never removed**, nor is a pending version whose job is queued or running. Files are deleted only after the database change commits; version rows remain, marked purged. The purge runs one workspace at a time and resolves each workspace's files only inside its own data directory (`DATA_DIR` for the original library, `DATA_DIR/workspaces/<id>/` for an account). Each run that purged anything writes one audit entry (`retention.purged`, filter "Retention purge", actor "Retention policy"). Its `bytesFreed` is recorded as 0; the actual byte count is only in the server log line and report. To keep a file longer, publish that version or copy the file out before its period ends.

### Accounts and roles (Phase 3)

Every `/api` route has an entry in `server/auth/routePolicy.ts`; a coverage test fails if a route is missing. Sign-in is by email and password (optionally Authentik, below). There are two roles:

| Capability | editor | admin |
|---|---|---|
| Topic queue, scripts, storyboards, rendering, QA, publishing, telemetry | yes | yes |
| Own account: password, sessions, personal MCP tokens | yes | yes |
| Provider credentials, models, publishing platforms (`/api/admin/*` settings) | no | yes |
| Users and invites, audit trail | no | yes |
| Workspace Import and Export, artifact deletion | no | yes |

- **First admin and invites.** The first admin is created with the operator CLI (next section); the CLI prints a one-time setup link once and never stores it in plaintext. Admins invite further people in Admin → Users & access; the invite link is shown once and expires after `INVITE_TTL_HOURS` (default 72). Password resets use `RESET_TTL_HOURS` (default 24).
- **Sessions** are stored hashed in PostgreSQL, so they survive restarts. Idle timeout `SESSION_IDLE_DAYS` (default 30), absolute lifetime `SESSION_ABSOLUTE_DAYS` (default 90). Admins can revoke a user's sessions; users can revoke their own.
- **Development.** Outside production, a labelled dev admin `admin@localhost` / `admin` is seeded when no admin exists. Production refuses to start while it is active.
- **Authentik (optional, additive).** Create an OAuth2/OpenID provider in Authentik with a confidential client, redirect URI `<origin>/api/auth/oidc/callback`, scopes `openid email profile`. Set `OIDC_DISCOVERY_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI` (or `STUDIO_ORIGIN`), optionally `OIDC_LABEL` and `OIDC_SCOPES`. Authentik must return `email_verified: true`, and the person must already have an account (invited first): SSO never creates accounts. The first SSO sign-in links any non-disabled account with that verified email, including an already active password account, so Authentik's email verification is the trust boundary: use a property mapping that reports `email_verified` truthfully (not hard-coded to true) and turn off self-service email changes for studio users. After linking, the studio matches on the Authentik subject, not the email. A partial OIDC configuration is a production boot refusal. Revealing a stored credential re-authenticates through Authentik for SSO-only users.
- **MCP.** Personal tokens (Account settings → MCP tokens) act as their owner. The stdio server (`npm run mcp`) acts as the owner of `STUDIO_MCP_TOKEN`. If that is unset it acts as the built-in Service identity (editor) **only while the deprecated shared `MCP_API_TOKEN` is configured** (environment or saved `mcp` credential), and logs a deprecation warning at start; once the shared token is retired, stdio without `STUDIO_MCP_TOKEN` refuses to start (message on stderr) and a running stdio process stops answering tool calls as Service. The shared `MCP_API_TOKEN` is deprecated: it still works as the Service identity and logs a boot warning.
- **Audit trail.** Sign-ins, account and role changes, credential saves/removals/reveals, imports and exports are recorded with the actor. Credential values are never written to the log or the audit trail. The table is append-only (database permissions plus a trigger).

### Operator recovery (AUTH-07)

The operator CLI works without a signed-in admin, so it is the way back in. It connects with `DATABASE_MIGRATION_URL` or, if unset, `DATABASE_URL`; pass the owner URL inline for the one command (see the migration command in the runbook). It requires the schema to be current. Audit rows are written with the actor `Operator CLI`. Links are printed once, with their expiry; copy them straight to the person and do not paste them into chat or tickets.

```bash
npm run user:create -- --admin you@example.com --name "Your Name" --origin https://www.mustangmation.com
npm run user:create -- --editor ed@example.com --name "Ed Itor" --origin https://www.mustangmation.com
npm run user:reset -- you@example.com [--promote-admin] [--keep-mcp-tokens] [--origin <url>]   # new one-time password link; also revokes sessions and personal MCP tokens
npm run user:list
npm run user:disable -- you@example.com                                    # revokes sessions, blocks sign-in
```

`--origin` defaults to `STUDIO_ORIGIN`. Exit code 0 is success, 2 is a usage error, an unknown email or a duplicate email (the message names `user:reset`), 1 is any other failure.

| Situation | Action |
|---|---|
| Lost the last admin password | `user:reset <email>`, open the link, set a new password |
| No admin left (all demoted or disabled) | `user:reset <email> --promote-admin`, or `user:create --admin` for a new one |
| Compromised account | `user:disable <email>`, then investigate in the audit trail; re-enable from Admin, or `user:reset` |
| Boot refusal "No admin account exists" / "invite ... has expired" | `user:create --admin ...` / `user:reset <email>` as printed in the message |
| Boot refusal "A local development account (...) is active" | Create the real admin first (`user:create --admin <email> --name "<name>"`), then `user:disable <dev email>`. The operator may disable the last active admin only while another admin can still sign in (active, or invited with a live link) |
| Boot refusal about `STUDIO_ADMIN_USERNAME`/`PASSWORD` | Remove both from every environment file the service loads |
| Boot refusal about OIDC | Set all four OIDC values or none |
| Boot refusal about the settings key | See "Settings key" below |

### Settings key (SEC-01, SEC-02)

Provider credentials are encrypted in PostgreSQL with `STUDIO_SETTINGS_KEY` (64 hex characters). In production it is required and must come from the environment, not from the data volume: on kylo-ren from `/etc/mustangmation/settings.env` (root, mode 0600) through the drop-in `30-settings-key.conf` (`EnvironmentFile=`). Production refuses to start if the key is missing or invalid, or if `DATA_DIR/admin-settings.key` exists. In development a key file in `DATA_DIR` is still used when the variable is unset. Docker compose requires `STUDIO_SETTINGS_KEY` in `.env` (`openssl rand -hex 32`).

The key's fingerprint (never the key) is recorded in backup manifests, so a restore can warn when a different key than the backup's was supplied. **The key is never part of a backup**; keep a copy in a password manager or other store separate from the backups. Losing it makes saved credentials unreadable (re-enter them in Admin).

**Moving credentials saved under a file key.** If `DATA_DIR/admin-settings.key` exists and credentials are saved, re-encrypt them under a new external key instead of deleting the file:

```bash
npm run settings:rotate-key -- --current-key-file data/production/admin-settings.key --new-key-out /root/settings.env.new --dry-run
npm run settings:rotate-key -- --current-key-file data/production/admin-settings.key --new-key-out /root/settings.env.new
```

**Rotation.** `--new-key-out` is written 0600, must not exist and must be outside `DATA_DIR`. Procedure: (1) take a backup; (2) stop the service, or pass `--allow-running` and restart immediately afterwards; (3) run with `--dry-run` (checks every credential decrypts with the current key, changes nothing; current key from `--current-key-file` or `STUDIO_SETTINGS_KEY`); (4) run without `--dry-run`, which re-encrypts all credentials in one transaction and writes an audit row; (5) install the new key into `/etc/mustangmation/settings.env` (as `STUDIO_SETTINGS_KEY=<hex>`), `sudo -A systemctl restart mustangmation`; (6) in Admin, reveal one credential to confirm; (7) destroy the old key copies, including any in backups of the environment file. Exit code 3 means the studio server is still connected to the database and nothing was changed (stop it, or pass `--allow-running`); a credential that cannot be decrypted with the current key aborts the run before anything is written.

### Backup and restore (SEC-03)

`npm run backup:create -- --out <new-dir>` writes `database.dump` (custom-format `pg_dump` of the `studio` schema), `data/` (a copy of `DATA_DIR`) and `manifest.json` with SHA-256 checksums. It needs `pg_dump` 17 (`PG_DUMP_PATH` / `PG_RESTORE_PATH` override the binaries), the owner/migration URL and the studio's `DATA_DIR` (set it explicitly; the fallback is `<working directory>/data`). A missing `DATA_DIR` fails the run with a non-zero exit; a symlinked `DATA_DIR` is followed; an empty one is reported as a warning. The CLI prints the data directory it copied. `pg_dump`/`pg_restore` receive the connection through libpq environment variables (never argv); the URL's libpq query parameters (`sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `options`, `connect_timeout`, a Unix-socket `host=/var/run/postgresql`, ...) are passed through, and an unknown parameter is refused rather than dropped.

- **Excluded:** `admin-settings.key`, `.admin-key-*`, the top-level `DATA_DIR/backups/` directory, symlinks, and the table data of sessions, OIDC handshakes and idempotency keys. After a restore everyone signs in again.
- **Never included:** the settings key.
- **Restore:** `DATABASE_MIGRATION_URL=<owner url> npm run backup:restore -- --from <dir> [--key-file <path>]`. It needs a freshly provisioned database whose `studio` schema has no tables, an empty `DATA_DIR`, and the key (`--key-file` or `STUDIO_SETTINGS_KEY`). It verifies the checksums and rejects any symlink, hard link, special file or unsafe path in the backup, then proves every stored credential in the dump decrypts with the supplied key **before writing anything** (a wrong key fails loudly, names the credential, and leaves the target untouched so the run can simply be repeated). It then copies the listed data files, restores the database in one transaction and re-applies migration bookkeeping. If the copy or `pg_restore` fails, the files this run copied are removed and the database is unchanged. Only a failure after the database commit (re-applying bookkeeping) leaves the target populated; the message says so, and the fix is to recreate the target database and run the restore again. Restore with the **owner** role's URL: the restored tables belong to the connecting role, and the runtime role only gets DML through the owner's default privileges. If the restore connected as another role (e.g. a superuser) or the restored tables grant nothing to any other role, the CLI prints a warning; re-run `deploy/postgres/provision.sql` against that database before starting the studio.
- **Restore drill.** Do this after rollout and after any key rotation, never against production: create a scratch database with `deploy/postgres/provision.sql` (different database name and roles), point `DATABASE_MIGRATION_URL` and a temporary `DATA_DIR` at it, run `backup:restore`, start the studio against the scratch database on another port, sign in and reveal one credential, then drop the scratch database.
- **Daily timer.** `deploy/systemd/mustangmation-backup.service` and `mustangmation-backup.timer` run `node --import tsx scripts/backup.ts create --out-root /var/backups/mustangmation --keep ${BACKUP_KEEP}` at about 03:30, which writes `/var/backups/mustangmation/<UTC stamp>` without a shell. Retention is built in: after a successful run it removes the oldest stamped backups beyond the newest `BACKUP_KEEP` (default 14 in the unit; override in `backup.env`). Only directories named like a stamp that hold a valid manifest are ever pruned; nothing is pruned when the run fails, and manual `--out` runs are never pruned. Copy the newest backup off the host as well. `ExecStart` runs `node` through `/usr/bin/env` with the unit's `Environment=PATH=`; set that to the directory of the node binary the main unit uses (nvm and `/opt` installs are not on systemd's default PATH). After the cutover set `WorkingDirectory=/srv/mustangmation/current` and `DATA_DIR=/var/lib/mustangmation` (see "Production deploy (release directories)"). The operator installs both units during rollout step 6 (below). This closes the "daily pg_dump" to-do in `.planning/STATE.md`.

### Phase 3 rollout runbook (kylo-ren) — not executed in this phase

**Status: documentation only (D-24).** Nothing in Phase 3 was applied to www.mustangmation.com. The rollout is scheduled separately by the operator. Commands use `sudo -A`; passwords never go on a command line (the owner URL is built in the operator shell's environment for one command, as in the Phase 2 cutover).

State before the rollout (verified 2026-12-17): systemd `mustangmation.service` (user `smudoshi`, `WorkingDirectory=/home/smudoshi/Github/UDC/Mustangmation`, `node --import tsx server.ts`, port 3100, `DATA_DIR=.../data/production`, `EnvironmentFile` `.apikeys`, plus `.env`), `DATABASE_URL` (app role) from `/etc/mustangmation/database.env` via drop-in `20-database.conf`, default `admin`/`admin` login behind an Apache Basic Auth gate with `STUDIO_DEV_PROXY_AUTH=true`, no `STUDIO_SETTINGS_KEY`, no stored encrypted credentials (provider keys come from `.apikeys`), one shared `MCP_API_TOKEN`.

Before starting: take a database backup (`pg_dump` of `mustangmation`) and a file copy of `data/production`, and schedule a window. The old process keeps running (and working) through steps 1 and 2; the downtime is the restart in step 3.

1. **Create the first admin with the CLI.** Pull the release: `git merge --ff-only origin/main`, `npm ci`, `npx vite build`. Apply migrations 0003 and 0004 as the owner first, because the accounts tables come from 0003 (0004 only adds a guard against emptying the audit trail): `DATABASE_MIGRATION_URL="postgres://mustangmation_owner:$(sudo -A cat /root/mm_owner.pw)@localhost:5432/mustangmation" npm run db:migrate`. It is additive, so the still-running old process is unaffected until restart. Then, with the same inline prefix, `npm run user:create -- --admin <email> --name "<name>" --origin https://www.mustangmation.com`, and keep the printed link private (do not open it yet if you want to open it after the restart; it stays valid for `INVITE_TTL_HOURS`).
2. **Install the key env file.** `umask 077; openssl rand -hex 32 | sed 's/^/STUDIO_SETTINGS_KEY=/' | sudo -A tee /etc/mustangmation/settings.env >/dev/null; sudo -A chmod 0600 /etc/mustangmation/settings.env`, then add the drop-in `/etc/systemd/system/mustangmation.service.d/30-settings-key.conf` containing `[Service]` and `EnvironmentFile=/etc/mustangmation/settings.env`. Store a copy of the key in your password manager. Check `data/production/admin-settings.key`: if it exists and `studio.admin_credentials` is empty, move the file off the volume to `/root/` as a dated copy; if credentials exist, instead run `settings:rotate-key -- --current-key-file <file> --new-key-out /root/settings.env.new` (see "Settings key") and install that key rather than a fresh one. Remove `STUDIO_ADMIN_USERNAME` and `STUDIO_ADMIN_PASSWORD` from every environment file the unit loads (`.env`, `.apikeys`). Then `sudo -A systemctl daemon-reload`.
3. **Deploy and migrate.** Confirm with the same owner prefix: `npm run db:migrate -- --status` (expect current). `sudo -A systemctl restart mustangmation` and watch `sudo -A journalctl -u mustangmation -n 50`; a refusal line names its fix (see the recovery table). Open the first-admin link and set the password.
4. **Remove the Basic Auth gate and STUDIO_DEV_PROXY_AUTH.** In the Apache vhost remove the auth directives for the studio location, `sudo -A apachectl configtest`, `sudo -A systemctl reload apache2`. Remove `STUDIO_DEV_PROXY_AUTH` from the environment file, `sudo -A systemctl restart mustangmation`. The studio is now protected by named accounts only; keep the HTTPS vhost settings and `STUDIO_ORIGIN`, `STUDIO_TRUST_PROXY` and `STUDIO_SECURE_COOKIES` as they are.
5. **Issue personal MCP tokens and retire MCP_API_TOKEN.** Each person creates a token in Account settings → MCP tokens and updates their agent configuration (HTTP `Authorization: Bearer <personal token>`, or `STUDIO_MCP_TOKEN` for stdio). Check the logs show no more shared-token use, then remove `MCP_API_TOKEN` (and any saved `mcp` credential via Admin) and restart.
6. **Verify.** `curl -s https://www.mustangmation.com/api/health` shows `database: ok`. Admin sign-in works. Invite an editor and sign in as them in a private window; they cannot see Admin, Export or Import. The audit trail shows sign-ins, the invite and any credential events. Restart the service and confirm sessions survive. Run `backup:create` to a scratch path and a restore drill into a scratch database (see "Backup and restore"). Install the backup timer: create `/etc/mustangmation/backup.env` (root, 0600, with `DATABASE_MIGRATION_URL`, `STUDIO_SETTINGS_KEY` and `DATA_DIR`, the absolute data directory from the main unit), `sudo -A install -d -m 0700 -o smudoshi /var/backups/mustangmation`, fill in `User=` and `WorkingDirectory=` (and adjust `Environment=PATH=` to the node binary's directory) in a copy of `deploy/systemd/mustangmation-backup.service` from the main unit, copy both files to `/etc/systemd/system/`, `sudo -A systemctl daemon-reload`, `sudo -A systemctl enable --now mustangmation-backup.timer`, then `sudo -A systemctl start mustangmation-backup.service` once and check the result.

**Rollback.** Stop the service, restore the previous build and environment files (re-add `STUDIO_ADMIN_USERNAME`/`STUDIO_ADMIN_PASSWORD` and `STUDIO_DEV_PROXY_AUTH`, restore the Apache gate and `MCP_API_TOKEN`), remove the `30-settings-key.conf` drop-in, and restart. Migrations 0003 and 0004 are additive and can stay; the accounts data remains for the next attempt. Credentials saved in Admin after the cutover are encrypted with the new key and are not readable by the previous build; re-enter them or keep the new key. If you are locked out of the new build, use the operator CLI (`user:reset <email>`), which needs no sign-in.


### Phase 4 additions (deployed 2026-12-18)

**Status: deployed.** Phase 4 merged to `main` as PR #15 (merge commit `81737a8`) and went live on www.mustangmation.com on 2026-12-18 with migrations 0001..0007 applied. (Production now deploys from release directories: see "Production deploy (release directories)" below; the procedure here applies only before the cutover.) The steps below are kept as the record of what was run; the deploy path is: fast-forward `main`, `npm ci`, `npm run build`, `npm run db:migrate` as the owner role, restart the systemd unit on :3100 (behind Apache).

1. **Migrations `0006_jobs_provenance` and `0007_job_recovery_count`.** They apply on top of `0005_account_workspaces` (already in production). Run `npm run db:migrate` as the owner role (same inline `DATABASE_MIGRATION_URL` prefix as step 1; never a force flag). It is forward-only and additive: it creates `studio.jobs`, `studio.artifact_versions` and `studio.approvals`, each keyed by `workspace_id` first (every uniqueness and lookup index leads with it). The column defaults to the original library's zero UUID, so existing rows, the first-start adoption's rows and anything written without a workspace get the legacy workspace id, which is production's existing data. Approvals become append-only for the runtime role (update and delete are revoked, and an owner trigger blocks them). Re-run `deploy/postgres/provision.sql` grants so the runtime role has DML on the new tables, then confirm with `npm run db:migrate -- --status`. The same `db:migrate` run also applies `0007_job_recovery_count`, which adds one column (`studio.jobs.recovery_count`, default 0); it is additive and the existing table grants cover it.
2. **Environment.** The defaults are suitable; add the Jobs or Retention variables from `.env.example` to the `/etc/mustangmation` environment file only if a default needs changing (for example `JOB_CONCURRENCY_RENDER`).
3. **Restart.** Restart the service as in step 3 (a plain restart of the systemd unit reloads its `EnvironmentFile`; under Docker use `docker compose up -d`, not `restart`). The worker, recovery and retention scheduler start with the web process.
4. **First-start adoption.** On first start the studio adopts the original library's existing masters, voiceovers and clips as legacy version 1 (no file is renamed or deleted) and turns pending scene clips into resume-only jobs. Verify, signed in as the account that owns the original library (the first admin), with `GET /api/topics/<id>/provenance` for one topic that the masters and voiceover appear as version 1 and storyboard approvals show as "Approved before approvals were tracked". Accounts created since 0005 get their own earlier renders adopted (from `DATA_DIR/workspaces/<id>/`) the first time a topic's provenance is read or rendered, but no migrated approval: their editors re-approve each storyboard once before rendering.
5. **Verify jobs.** Start a render for a scratch topic and watch it in the Jobs tray; restart the service during a render and confirm it reruns or reports as interrupted rather than disappearing; check `retention` logs after the first run.
6. **Backups.** `studio.jobs`, versions and approvals are inside the `pg_dump` backup; they are not part of the workspace Export/Import JSON.

**Rollback.** Migrations 0006 and 0007 are additive: the Phase 3 build ignores the new tables and can run against the migrated database. Versioned files stay on disk; remove nothing by hand.


### Phase 5 rollout (deployed 2026-12-18)

Phase 5 adds one migration, one system package, one optional env flag, new routes and a one-off no-cost step for existing masters. **Status: deployed.** Phase 5 merged to `main` as PR #16 (merge commit `c645f06`) and went live on www.mustangmation.com on 2026-12-18: the flite CLI was installed on the host, migration `0008_claims_approval_stage` was applied, and no pre-Phase 5 masters existed, so step 6 (Re-run QA) was not needed. The steps below are kept for other hosts.

1. **flite CLI.** `sudo apt-get install -y flite` on the host (the Docker image installs it from the Dockerfile). Verify with `flite -voice slt -t check -psdur -o none | head -1`, which must print phone timings. Without flite, burned-in caption timing falls back to `estimated` (proportional) and the flite integration test is skipped; renders still work.
2. **Code.** Fast-forward `main`, `npm ci`, `npm run build`. Brand fonts are self-hosted in `public/fonts` (OFL files with licences); the CSP no longer allows Google Fonts hosts.
3. **Migration `0008_claims_approval_stage`.** Run `npm run db:migrate` as the owner role (same inline `DATABASE_MIGRATION_URL` prefix as before; never a force flag), then `npm run db:migrate -- --status`. It only replaces the `studio.approvals` stage CHECK so `claims` is a valid stage; its first line is a `-- destructive-ok:` marker for that constraint replacement, and no rows change.
4. **Environment (optional).** `STAGE2_GROUNDING_ENABLED` (default `true` in `.env.example`; only `false` disables it). It turns on Google Search grounding for the Stage 2 Gemini call; it applies to the Gemini route only and Google bills grounded queries beyond its free tier. Add it to the `/etc/mustangmation` environment file only to turn grounding off.
5. **Restart** (after the cutover use `scripts/deploy.sh`, see "Production deploy (release directories)"; the rest of this step is the pre-cutover form) the systemd unit (a plain restart reloads its `EnvironmentFile`; under Docker use `docker compose up -d`, not `restart`).
6. **Existing masters.** Every master made before Phase 5 lacks `qaSchema: 'measured-1'`, so publishing it fails closed with `409 MASTER_QA_NOT_MEASURED` (D-18). An editor opens Stage 4 and clicks `Re-run QA` (`POST /api/topics/:topicId/master/requalify`): it re-measures the stored file with no render and no provider cost. Pre-Phase 5 masters have no font record, so font use shows as not assessed.
7. **Existing topics.** Nothing to do: the claims sign-off this step described was removed on 2026-12-24.
8. **Grounding spike (operator-run, outstanding).** The grounding mapper was built against a synthetic fixture (`server/testSupport/fixtures/grounding/interaction-json.json`) shaped from the SDK typings. Run one live Stage 2 on a scratch topic to confirm Gemini returns `url_citation` annotations in JSON mode, then replace the fixture with the recorded response. Until then a grounded run that returns no annotations records `no_sources` and editors add citations by hand.
9. **Verify.** Render a scratch topic and confirm the File QA table shows 11 checks (six format, five measured: loudness, first speech, safe zones, caption lines, first proof); confirm `/fonts/*.woff2` is served and the response CSP names no Google host.

**Rollback.** The 0008 constraint can be restored to the three-stage form only if no `claims` approval rows exist. Otherwise leave it: Phase 4 builds ignore the extra stage value. No data is rewritten by Phase 5, so rolling the code back is safe. Do not delete masters, `_failed` files or approvals by hand.

### Systemd ordering (PostgreSQL before the studio)

Incident: on the 2026-12-18 21:44 reboot the studio crash-looped 4 times with `CONNECT_TIMEOUT` / "the database system is starting up" before PostgreSQL was ready; a slower start would have hit systemd's start limit. The unit only had `After=network-online.target`. The fix is a drop-in, `deploy/systemd/mustangmation.service.d/40-postgresql-order.conf`: **Installed in production on 2026-12-24;** it has not been through a reboot yet.

```ini
[Unit]
After=postgresql.service
Wants=postgresql.service
```

On Ubuntu, `postgresql.service` is a oneshot meta unit and `postgresql@17-main.service` is ordered `Before=postgresql.service`, so this orders the studio after the cluster finished starting. Install:

```bash
sudo -A install -D -m 0644 deploy/systemd/mustangmation.service.d/40-postgresql-order.conf /etc/systemd/system/mustangmation.service.d/40-postgresql-order.conf
sudo -A systemctl daemon-reload
systemctl show mustangmation -p After -p Wants   # must list postgresql.service
```

Then restart the unit in a maintenance window. Status: reviewed in Phase 6. Applied to www.mustangmation.com only at the Phase 6 deploy gate after explicit approval; the record is in `.planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-15-SUMMARY.md`.

### Production deploy (release directories)

Production no longer runs from the dev checkout. A `vite build` or `npm ci` in a checkout can no longer change what is served.

**Layout (kylo-ren).**

- `/srv/mustangmation/releases/<full-sha>/`: one directory per commit, built from `git archive` (no `.env`, `.apikeys`, `data/` or untracked files), `npm ci` and `vite build` done inside it, then `chmod -R a-w`. A `.mm-release-complete` marker (line 1 = sha) says the build finished.
- `/srv/mustangmation/current`: symlink to the active release, switched atomically (`ln -sfn` to a temp name, then `mv -T`). `/srv/mustangmation/previous` holds the sha switched away from (used by `--rollback`).
- `/var/lib/mustangmation`: `DATA_DIR` (renders, backups, workspace files), mode 700, survives every deploy.
- `/etc/mustangmation/app.env` (root, 0600): provider keys, `MCP_API_TOKEN` and the studio settings (`STUDIO_ORIGIN`, `STUDIO_SECURE_COOKIES`, dev-gate vars). `database.env` and `settings.env` and the two drop-ins stay as before. `ZERNIO_API_KEY` is intentionally not in `app.env` yet: no Zernio accounts are connected, and adding it flips the default transport.
- The unit is `deploy/systemd/mustangmation.service` (`WorkingDirectory=/srv/mustangmation/current`, user `smudoshi` because the claude-cli provider needs that user's Claude login).

**Deploy.** From the dev checkout, as `smudoshi`:

```
scripts/deploy.sh                      # fetch, build origin/main, switch, restart, health-check, prune
scripts/deploy.sh <ref> --migrate      # also run db:migrate as the owner role BEFORE the switch
scripts/deploy.sh --dry-run            # print every step, change nothing, no sudo
scripts/deploy.sh --rollback           # switch back to /srv/mustangmation/previous, restart, health-check
```

Flags: `--migrate`, `--allow-non-main` (default refuses a commit that is not an ancestor of `origin/main`), `--no-fetch`, `--no-restart`, `--build-only` (build the release, do not switch), `--dry-run`, `--rollback`. Env: `DEPLOY_ROOT` (default `/srv/mustangmation`), `DEPLOY_KEEP` (default 5; the newest N releases plus `current` and `previous` are kept, nothing outside `releases/` is ever deleted), `DEPLOY_HEALTH_URL` (default `http://127.0.0.1:3100/api/health`), `DEPLOY_HEALTH_TIMEOUT` (default 60 s). A failed health check switches back to the previous release, restarts it and exits non-zero. Only one deploy runs at a time (flock).

`--migrate` reads the owner password with `sudo -A cat /root/mm_owner.pw` into a variable (never echoed or written to disk) and passes it only through the migration child's environment. Without `--migrate` the script warns when the new release carries migration files the current one lacks. Migrations are forward-only: rolling back after `--migrate` runs older code against the newer schema, which is safe only while the migration was additive (check it before rolling back past one).

`npm run test:deploy` exercises switch, reuse, ancestor refusal, rollback, auto-rollback on a failed health check, prune and `--dry-run` against a temp `DEPLOY_ROOT` with fake releases (no npm, no sudo). It needs `origin/main`, so it is not part of `npm test`.

**One-time cutover.** `scripts/deploy-cutover.sh` (dry-run by default: prints the plan and read-only checks, key names only, no sudo) and then `scripts/deploy-cutover.sh --apply`. Apply creates the directories, builds the first release, writes `app.env` from `.apikeys` and the allow-listed `.env` keys, stops the service, copies `data/production` to `/var/lib/mustangmation` (rsync without `--delete`, verified by file count, bytes and checksum), backs up the old unit to `/etc/mustangmation/mustangmation.service.bak-<UTC stamp>`, installs the new unit, points `current` at the release, restarts and health-checks. On a failed health check it restores the old unit. Each step checks whether it is already done, so it can be re-run. It leaves `data/production`, `.apikeys` and `.env` in the dev checkout untouched; retire them by hand once the new layout has run cleanly. To revert: copy the backup unit over `/etc/systemd/system/mustangmation.service`, `daemon-reload`, restart (this serves the dev checkout and the old data again, so data written since the cutover is not in it). The server refuses to start if `DATA_DIR/admin-settings.key` exists; the cutover stops before touching anything if it does.

**Cutover record.** Applied 2026-12-20 17:48 EST on kylo-ren. Release `29b09a5` with about 3 s of downtime. Old unit saved as `/etc/mustangmation/mustangmation.service.bak-20261220T224811Z`. 27 data files copied to `/var/lib/mustangmation` and verified by checksum. Production no longer reads anything from `~/Github/UDC/Mustangmation`.

**Rule: never build, `npm ci`, or restart production from the dev checkout.** After the cutover the dev checkout is for development only; every production change goes through `scripts/deploy.sh`.

### Legacy renderer operations

These notes apply when the legacy Remotion rollback is selected. The default [job configuration](server/jobs/config.ts) uses the shared compositor.

- **Disk:** each release directory grows by about 290 MB for Chrome Headless Shell (`node_modules/.remotion`) and the video bundle (`build/video-bundle`), and by about 200 MB more for the Remotion packages. With `DEPLOY_KEEP=5` plus `current` and `previous`, plan for several GB. Releases built before this change have neither and stay valid rollback targets.
- **Read-only:** the bundle and Chrome are built once per release (and once per Docker image) and are read-only inside it. They are never rebuilt per render.
- **Outbound call:** each successful legacy render sends one usage event to `https://www.remotion.pro` (see README, Video rendering). Rendering works without network access.
- **Local exposure:** while a render runs, Remotion's own local server and its `/proxy` endpoint are reachable by other local processes. This is accepted for a single-tenant host. Never pass a fixed `port` to the renderer.
- **Chrome updates:** the browser version follows the pinned Remotion version, so schedule Remotion patch updates. All `remotion` and `@remotion/*` packages move together, and the CI cache key in `.github/workflows/ci.yml` names the version.

### Local Development & Test Verification Suite
Run all of these before every commit or PR:
```bash
# 1. TypeScript type-check (must pass with 0 errors)
npm run lint

# 2. Production frontend build
npm run build

# 3. Full unit test suite
npm test

# 4. Headless render integration (needs FFmpeg with flite and libx264)
npm run test:render

# 5. Playwright acceptance (run `npx playwright install chromium` once)
npm run test:e2e
```
Phase 5 tests: `server/fileQa.test.ts`, `claimSources.test.ts`, `groundingMap.test.ts`, `linkCheck.test.ts`, `captionAlign.test.ts`, `captionTimings.test.ts`, `brandFonts.test.ts`, `mediaQaRoutes.test.ts` and `src/utils/claimLint.test.ts` run in `npm test`. `npm run test:render` additionally needs FFmpeg with libx264 and the `flite` CLI (`server/fileQa.integration.ts` and `server/captionAlign.integration.ts` are in it; the flite-dependent cases skip where flite is absent).

Phase 4 tests: the job store, runtime, recovery, retry policy, routes, views, handlers, provenance and approvals tests live in `server/jobs/*.test.ts` and `server/provenance/*.test.ts` and run in `npm test`; `server/retention.test.ts` is in the `server/*.test.ts` glob. The real-FFmpeg render handler integration test (`server/jobs/handlers/render.integration.ts`) runs in `npm run test:render`, which also carries the job load and restart tests as they are added (needs FFmpeg). Playwright coverage of the Jobs tray and approvals is under `e2e/` in `npm run test:e2e`.
