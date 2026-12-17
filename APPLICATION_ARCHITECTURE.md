# Application data model and backend

Mustangmation is a React/Vite studio with a TypeScript Express server and a shared MCP tool router. Express serves the production bundle or embeds Vite for local development. The app runs as a single local workspace and uses a file-backed data directory. The Compose stack mounts that directory on a named volume.

## Workspace records

[TypeScript domain types](src/types/pipeline.ts) define the structure of [the workspace file](server/storage.ts). A topic ID is the numeric key used in memory and in `runs`. The associated padded `topicCode` identifies its media directory. One current run is stored for each topic.

| Record | Main fields and relationships |
| --- | --- |
| Content pillar | Numeric ID, code, name and weight. Each topic references one pillar. The seed has 12 pillars. |
| Topic | ID, topic code, title, learning pearl, priority, status and optional demo flag. The initial workspace has 144 topics. |
| Production run | Topic ID, format, update timestamp and optional stage outputs. The two formats are approximately 30 seconds and 62–68 seconds. |
| Script output | Topic keyword, payoff, research stats/bullets, learning pearls, three hook variants, selected hook and timed narration beats. |
| Storyboard output | Timed scenes with visual actions, template IDs, narration, kinetic copy, SFX, asset prompts and highlight words. Critic flags and approval status belong to the storyboard. |
| Producer output | Audio direction, voiceover timestamp and provider, manual unlisted claim check, manifest and most recent master result. The result records the file URL, narration and caption sources, and six measured file checks. |
| Publishing output | Platform-specific metadata, manual publication timestamp, saved direct-upload receipts (`receipts[]`), telemetry rows and proposed feedback actions. Feedback can reorder topics or add a learned hook or visual template. |
| Shared editorial state | Active stage/topic, learned hooks and templates, ban list, A/B hypotheses and monetization profile. |

The browser uses a working copy, stores a local workspace snapshot and uses the server’s ETag for autosave. The server writes `workspace.json` via a temporary file and rename. Studio writes must send the revision they edited (`If-Match`): a missing one returns HTTP 428 and a stale one HTTP 412. The body is validated against a schema ([src/utils/workspaceSchema.ts](src/utils/workspaceSchema.ts)) and rejected with HTTP 400 naming the invalid fields. The local snapshot is available to the same browser profile and can be exported as a JSON bundle. Inline voiceover base64 is removed from workspace persistence. The revision check is useful for a single studio instance and has no cross-process transaction or merge history. If `workspace.json` cannot be parsed or has no topics, reads and writes fail with HTTP 503 and the file is left untouched; the server never replaces it with the sample workspace.

## Media and preferences

| Location | Contents |
| --- | --- |
| `DATA_DIR/workspace.json` | Editorial workspace and latest run state. |
| `DATA_DIR/backups/` | Copies of the previous `workspace.json`, taken before a save replaces it. Copies are made at most once per `WORKSPACE_BACKUP_INTERVAL_SECONDS` (default 300) and the newest `WORKSPACE_BACKUP_LIMIT` (default 48) are kept. A damaged workspace is always copied. |
| `DATA_DIR/renders/topic_<code>/` | Voiceover WAVs, final and failed master MP4s, and downloaded cloud scene clips. The renderer produces the file in temporary storage, runs FFprobe, then commits it. |
| `DATA_DIR/renders/topic_<code>/.clips/` | Per-scene Runway task receipt with task ID, provider, status and expected artifact filename. The client can refresh the provider’s task status after reload. |
| `DATA_DIR/admin-settings.json` | Provider choice by production task, ElevenLabs voice ID, Gemini text and voice model overrides, official publishing platform defaults/IDs, and AES-256-GCM-encrypted credential entries for AI, media, publishing platforms and MCP. This file is separate from workspace export and import. |
| `DATA_DIR/admin-settings.key` | Local encryption key when `STUDIO_SETTINGS_KEY` is absent. App-created key and settings files use owner-only permissions. A separately supplied encryption key provides stronger separation from the data volume. |
| Express process memory | Hashed session tokens, expiry times, failed-authentication counters and per-process render or clip guards. A restart signs browser clients out. |

Saved credential entries override their matching environment variables. Gemini model IDs follow the same order: the Admin value, then `GEMINI_TEXT_MODEL` / `GEMINI_TTS_MODEL`, then the built-in default. Admin can list the models the key can see and send a one-word test request that reports whether a model responds, is overloaded, has no quota, or is unavailable. Admin returns a credential's source and status during a normal settings read. A reveal call requires the session and current password and sends a no-store response. The UI clears the visible value after 30 seconds, when hidden, or on leaving the panel. Provider adapters use credentials on the server. Gemini generation requests retry only transient 5xx responses (`GEMINI_RETRY_ATTEMPTS`, default 3, 2–8 s backoff). Quota errors and timeouts fail at once. Failures reach the studio and MCP as `{error, category, retryable}` with an actionable message, never raw provider text. [Retry and failure policy](server/geminiPolicy.ts) · [Admin settings](server/adminSettings.ts) · [Session and key routes](server/adminAuth.ts)

## Request and upload limits

| Route | Limit | Variable | Over the limit |
| --- | --- | --- | --- |
| `POST /api/auth/*`, `/api/admin/*` | 16 KB JSON | fixed | 413 JSON `{error, correlationId}` |
| `POST /api/media/transcode` | 50 MB JSON | `STUDIO_MEDIA_JSON_LIMIT_MB` (1–256; higher values clamp to 256 to stay under V8's string limit) | 413 JSON |
| `POST /api/media/upload` | 250 MB streamed video | `MAX_VIDEO_UPLOAD_MB` (10–1024) | 413 JSON (declared Content-Length or streamed overflow) |
| `POST /api/mcp` | 10 MB JSON | `STUDIO_JSON_LIMIT_MB` | 413 JSON (JSON-RPC errors carry `error.data.correlationId`) |
| All other `/api/*` JSON routes | 10 MB JSON | `STUDIO_JSON_LIMIT_MB` (1–200) | 413 JSON |

Malformed JSON returns 400 JSON. Session-gated routes (`/api/workspace`, `/api/pipeline`, `/api/media`, `/api/publish`) check the session before reading the body. The limits live in [server/requestLimits.ts](server/requestLimits.ts).

## Logging and correlation IDs

Every response carries `X-Correlation-Id`, a server-generated UUID (inbound IDs are ignored). Non-2xx JSON bodies and MCP tool-error results include `correlationId`, and the UI shows "Reference: <first 8 characters>" with a copy action. An unclassified 500 says "…Reference <id>." and the full error (stack, cause, FFmpeg stderr) is logged at `error` with the same ID, so searching the logs for that ID finds it.

Logs are pino JSON lines on stdout (stdio MCP: stderr) at `LOG_LEVEL` (`info` in production, `debug` otherwise). Request lines carry time, level, correlationId, route (method plus route pattern), status, durationMs and user. MCP tool lines carry `tool` instead of route. Provider lines carry provider, model, operation, taskId, category (`ok` or the failure category), latencyMs and attempt; Gemini lines add `maxAttempts`, and SDK-internal 5xx retries happen inside one logged call. Credential, token and cookie keys are redacted, and request and response bodies are never logged. The app does not store logs durably; collect stdout through Docker or systemd. See [server/logger.ts](server/logger.ts) and [server/requestContext.ts](server/requestContext.ts).

## Backend flow

1. Every response carries an `X-Correlation-Id`; see Logging and correlation IDs. Browser clients sign in through `/api/auth/login`. The server sets an eight-hour HttpOnly, SameSite=Strict cookie and verifies it for workspace, media, pipeline and Admin APIs. Mutations also require a studio request header and a matching Origin when the browser sends one. Failed sign-ins and key reveals are limited to 8 per client address and 20 per account in 15 minutes; only attempts on the real account name count toward the account limit. Behind a reverse proxy, `STUDIO_TRUST_PROXY` (hop count, `loopback` or proxy addresses) makes the client address the one the limit sees. It is required for a non-local origin, and blanket trust is refused because clients could spoof `X-Forwarded-For`. HTTP MCP uses a separately configured bearer token. Stdio MCP uses the local OS process boundary. [API entry point](server.ts) · [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
2. `/api/workspace` reads and writes the workspace. `/api/admin/settings` and `/api/admin/publishing` read and update provider routing and publishing account settings. `/api/admin/keys/:credential` saves or removes an encrypted credential, and its `/reveal` action checks the current password. `/api/admin/connectivity` and `/api/admin/connectivity/:service` run live server-side connectivity probes across AI, publishing and studio services without exposing secrets. Cloud clip routes live under `/api/media/scene-clips`. [API entry point](server.ts) · [Settings catalog](src/types/admin.ts) · [Connectivity checker](server/connectivityChecker.ts)
3. `/api/pipeline/*` and the generation MCP tools resolve the active provider for each operation. Text generation can use Gemini Interactions or OpenAI JSON output with local validation. Stage 4 narration can use the saved voiceover, local synthesis, Gemini or ElevenLabs. Cloud captions transcribe dry narration with Deepgram or ElevenLabs. Scene clip tasks call Runway with either Gen-4.5 or Veo. [Pipeline service](server/pipelineService.ts) · [Provider clients](server/providerClient.ts) · [Scene clips](server/sceneClips.ts)
4. The headless renderer feeds native Canvas frames and mixed audio to FFmpeg. FFprobe and FFmpeg measure duration, dimensions, frame rate, codecs, bitrate and audio continuity. Externally produced videos (`MP4`, `MOV`, `WebM`, `MKV`, `M4V`) can also be streamed into the studio via `POST /api/media/upload`, validated by FFprobe, optionally normalized to `1080×1920` H.264/AAC, and managed alongside studio-rendered episodes in Stage 4, Stage 5 and the Video Catalogue. `GET /api/media/artifacts` indexes saved render artifacts across all topics in a single scan. Optional cloud clips are saved as separately reviewable assets. The current master still uses the local frame renderer. [Headless renderer](server/headlessRenderer.ts) · [Media engine](server/mediaEngine.ts)
5. Stage 5 builds metadata, supports one-click official uploads via `POST /api/publish/:platform` and `POST /api/publish/all` (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph API Instagram Reels & Facebook Reels), records saved upload receipts and telemetry, and routes feedback actions back to Stages 1–3. Automated analytics collection, durable background workers and a relational database remain future milestones. [Publishing adapters](server/publishers/index.ts) · [Feedback engine](src/utils/feedbackEngine.ts) · [Beta gates](BETA_READINESS.md)
