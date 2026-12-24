# MustangMation Studio development checklist

Phase-by-phase delivery plan: [.planning/ROADMAP.md](.planning/ROADMAP.md).

The first milestone is a local prototype that takes an approved storyboard through a downloadable MP4 and measured file QA. Topic 013, the seeded Buy Now, Pay Later episode, provides a repeatable 30-second demo. A 65-second fixture verifies the cross-post path. Use the editorial source material in `background/` and the architecture and Phase 2 contracts in [HANDOFF.md](HANDOFF.md).

## Run the prototype

```bash
npm ci
npm run dev
```

Open `http://localhost:3000`, sign in with `admin / admin` on the local prototype, and select **Video Producer → Master MP4 (FFmpeg)** on Topic 013. The sample works without a Gemini key. The server uses a saved voiceover when present and local flite narration otherwise. A master typically takes several dozen seconds.

Use **Admin** to set provider routes and keys. The separate HTTP MCP endpoint requires a configured bearer token. For Docker, run `docker compose up --build -d`. Compose binds to localhost and stores the workspace and media in the `studio-data` named volume. To retain the original project-folder bind mount, create `./data` owned by the deployment UID, and set `MUSTANGMATION_DATA_MOUNT=./data` plus `MUSTANGMATION_UID` / `MUSTANGMATION_GID` (default 1000) in `.env`.

Run `npm run test:render` to generate and probe both formats in temporary directories. For a single stored run over stdio MCP:

Run `npm run test:e2e` (Playwright; `npx playwright install chromium` once) for the automated acceptance run against an isolated, credential-free server.

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"render_master_mp4","arguments":{"topicId":13}}}' |
  npm run --silent mcp
```

In a Docker deployment, use `docker compose exec -T studio npm run --silent mcp` as the command after the pipe to use the container's workspace.

## 1. Reproducible local setup

- [x] Use Node 22.12+ with npm, FFmpeg and FFprobe. FFmpeg needs libx264, AAC, and the flite filter for credential-free narration.
- [x] Install with `npm ci`, run `npm run lint`, `npm test`, and `npm run build`.
- [x] Start with `npm run dev`. For production, build then run `NODE_ENV=production npm start`.
- [x] Build and run with Docker Compose as the non-root runtime user. Verify health, render Topic 013, restart, and confirm the MP4 and QA metadata remain available.
- [x] Verify a custom host bind mount with the target deployment UID. (Phase 6, 06-FRESH-CLONE-RUN.md)
- [x] Keep credentials server-side. Set `GEMINI_API_KEY` for AI generation and `MCP_API_TOKEN` for bearer authentication on the HTTP MCP endpoint.

## 2. Workspace and editorial flow

- [x] Seed 144 topics in 12 pillars and load Topic 013 with script, storyboard, example telemetry, and feedback.
- [x] Verify the seeded workflow, navigation, queue priority updates, and content and file QA controls.
- [ ] Exercise workspace import/export and a full run of a newly created topic with live Gemini generation.
- [x] Load disk state before browser autosave. Detect stale browser saves and preserve the user's local copy for export and recovery.
- [x] Keep new media metadata compatible with older workspace JSON.
- [ ] Before adding workers, replace whole-workspace writes with transactional updates on topics, runs, artifacts, receipts, telemetry, and feedback. Test concurrent writes, retry idempotency, and migration from JSON.

## 3. Render, audio, and QA

- [x] Run the same canvas scene renderer in Stage 4 preview and the server renderer. Generate frame timestamps from frame number at 30 fps.
- [x] Render at native 1080×1920. Preserve brand palette, templates, safe zones, and burned captions. Review exported frames against the checklist.
- [x] Use local spoken narration for a credential-free run and identify the source in the render result. Mix the 112 BPM bed and normalize toward −14 LUFS.
- [ ] Verify a newly generated Gemini voiceover through browser playback, the saved WAV path, and a rendered master.
- [x] Produce H.264/AAC in MP4. Probe duration (27–32 seconds rapid, 62–68 cross-post), dimensions, frame rate, codecs, bitrate (at least 5 Mbps), and silence stretches (at most 0.5 seconds).
- [x] Return measured QA on failed artifacts, and require successful content and file checks for the Stage 4 publish action. Treat the YouTube unlisted claim review as a manual check in the prototype.
- [x] Expose the same headless renderer in Stage 4, `POST /api/media/render-headless`, and MCP `render_master_mp4`. Display saved QA after reload and publish artifacts atomically after encoding.
- [x] Verify that the browser downloads a full-length WebM and that the legacy transcode route accepts it. The rapid sample transcoded at 30.05 seconds.
- [ ] Before automating production, measure audio loudness, frame and text safe zones, word-level alignment, and first spoken word and proof timing against the actual file. Add versioned artifact provenance and invalidate approvals on upstream edits.

## 4. Publishing and telemetry

- [x] Verify the seeded four-platform package and sample feedback application to queue priorities, hook formulas, and visual templates.
- [ ] Exercise manual telemetry editing and publication receipts on an unpublished episode in an authorized publishing test.
- [ ] Verify live Gemini generation with an authorized key, including model availability, response schema, TTS MIME and decoding, quota failures, and user-visible errors. Ground research and return citations before relying on generated facts.
- [ ] Verify platform API and account permissions before implementing OAuth publishing. Request minimal scopes, encrypt refresh tokens, and capture draft and publication receipts. (Adapters built in 29c2bb0; live verification on authorized accounts pending — Phase 7.)
- [ ] Implement YouTube unlisted upload, human or authorized claim review, and explicit publication approval. Verify which claim signals the account can access through official interfaces. (Adapters built in 29c2bb0; live verification on authorized accounts pending — Phase 7.)
- [ ] Implement TikTok draft/upload and audited publish where supported. Implement Instagram and Facebook Reels transfers and processing status via the APIs available to the account. (Adapters built in 29c2bb0; live verification on authorized accounts pending — Phase 7.)
- [ ] Add platform analytics collectors, store reach and views independently, and schedule retries and a T+48h snapshot from each publish receipt. Test with sandbox or explicitly authorized accounts.
- [ ] Make feedback analysis reviewable, preserve history, and apply actions idempotently. Add explicit opt-in to automatic feedback.

## 5. Operational readiness

- [x] Verify development and production startup, authenticated HTTP MCP, and stdio MCP.
- [ ] Exercise renderer timeout and concurrent-request recovery under load.
- [ ] Put render, upload, and telemetry jobs in a persistent queue with progress, retries, cancellation, and deduplication. Add retention policies for drafts and artifacts.
- [ ] Add deployment access controls, per-operation authorization for publishing, secret rotation, request and upload limits, durable logs, and backup/restore testing. Request and upload limits, structured JSON logs and correlation IDs are done (see APPLICATION_ARCHITECTURE.md); durable log storage, access controls, secret rotation and backup/restore remain.
- [ ] Connect outbound MCP for grounded research or editorial sync only after provider access, tool permissions, trust boundaries, and cancellation behavior are verified.

## Prototype acceptance run

1. Start the studio and open Topic 013. Visit script, storyboard, and publishing metadata.
2. Open **Video Producer → Master MP4 (FFmpeg)**. Verify the six measured file checks, download and play the master, and reload to confirm it remains available.
3. Apply sample feedback and confirm the refreshed queue and learned hooks/templates. Use the sample's existing status and telemetry for this walkthrough.
4. Run MCP `render_master_mp4` with `{"topicId":13}` from the same data directory. Run the cross-post fixture and verify all six checks at 65 seconds.
5. Try a failing input or unset a manual approval and confirm the failure reads clearly in the UI.

## Verification results

| Run | Entry point | Duration | Video bitrate | File QA |
| --- | --- | ---: | ---: | --- |
| Topic 013 (rapid sample) | Stage 4 and Docker REST | 30.00 s | 5.98 Mbps | 6/6 |
| Cross-post fixture | stdio MCP | 65.00 s | 5.99 Mbps | 6/6 |

Both outputs measured 1080×1920 with H.264/AAC at 30 fps. The rapid sample measured −14.08 LUFS integrated in a separate audio probe. Browser verification covered file QA display after reload, the manual unlisted-check control, seeded feedback, and rejection of a stale workspace write. The fixture uses local narration and repeats test scenes to exercise the long-form render path.

## Readiness review — 2026-12-15

Reviewed by Claude Code (Opus 5.5) on the initial import to `Udoshi-Deiter-Collective/mustangmation`. Covers the full source tree, the three design documents, and a clean verification run on Ubuntu 24.04 with Node 22.22.1 and FFmpeg 8.0.1 (flite enabled).

### Verdict

| Milestone | Status | Basis |
| --- | --- | --- |
| Supervised local pilot (seeded Topic 013, single operator) | **Ready** | All automated gates pass; the render path produces QA-passing 30 s and 65 s masters headlessly. |
| Shared / invited beta | **Not ready** | Single shared admin login, in-memory sessions, whole-document JSON persistence with a silent data-loss path (R1), no CI, and no live-provider verification. |
| Production automation (OAuth publishing, analytics, scheduler) | **Partly built** | Publishing adapters (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph Reels), external video upload, the Video Catalogue and categorized Admin connectivity probes shipped in commit 29c2bb0 but are not live-verified. Analytics collectors, scheduler and outbound MCP remain design-only. |

The prototype is well built for its stage. Shell-free FFmpeg invocation, path confinement, AES-256-GCM credential storage, constant-time token comparison, host-header allow-listing, same-origin mutation checks, and a production CSP are already in place. What remains is mostly multi-user hardening and the live integrations, not rework.

### Verification run

| Gate | Command | Result |
| --- | --- | --- |
| Type check | `npm run lint` | Pass, 0 errors |
| Strict type check | `npx tsc --noEmit --strict` | Pass, 0 errors. `strict` is now enabled in `tsconfig.json` (R6). |
| Unit tests | `npm test` | 19/19 pass |
| Production build | `npx vite build` | Pass, 404.5 kB JS (121.1 kB gzip) |
| Render integration | `npm run test:render` | Pass. Rapid sample and 65 s fixture both 6/6 file checks, 30.6 s wall time. |
| Secret scan | grep for provider key patterns, excluding `node_modules`/`dist` | Clean. No `.env` present. `data/` and `dist/` are git-ignored. |

### New findings (not already tracked above or in BETA_READINESS.md)

| ID | Priority | Finding | Fix |
| --- | --- | --- | --- |
| R1 | **P0** | `loadWorkspaceFromDisk()` returns a fresh seed workspace when `workspace.json` fails to parse or has an empty `topics` array. The next autosave or MCP write passes the revision check against that seed and overwrites the original file, so a truncated or corrupt workspace is lost with no backup. | Fail loudly on parse errors (HTTP 500 plus a clear UI state). Move the bad file to `workspace.corrupt-<ts>.json` before anything can reseed. Keep the last N good revisions on every save. |
| R2 | **P0** | `PUT /api/workspace` skips the stale-write check when `If-Match` is absent. It validates only that `topics` is a non-empty array, so any signed-in client can replace the whole workspace with arbitrary JSON. | Require `If-Match` (HTTP 428 if missing). Validate the payload against a Zod schema derived from `src/types/pipeline.ts`. |
| R3 | **P0** before any proxied deploy | The login and reveal rate limiter keys on `req.ip`, and Express `trust proxy` is unset. Behind the HTTPS reverse proxy that a non-local origin requires, every client shares the proxy's IP, so 8 bad attempts lock everyone out for 15 minutes. Setting `trust proxy` too broadly would instead let clients spoof `X-Forwarded-For`. | Set `trust proxy` to the exact proxy hop count or address. Add a per-username limiter alongside the per-IP one. |
| R4 | P1 | `formatApiError()` returns the raw `err.message` on HTTP 500. Filesystem paths, FFmpeg stderr, or provider error bodies can reach the browser and MCP callers. | Log the full error server-side with a correlation ID. Return a generic message plus that ID. **Done in Phase 1.** |
| R5 | P1 | No CI. All gates above are manual. | Add a GitHub Actions workflow: `npm ci`, `lint`, `test`, `build`, and `test:render` (apt `ffmpeg` on `ubuntu-24.04` includes libflite). Add `docker build` as a separate job. Protect `main`. |
| R6 | P1 | `tsconfig.json` does not set `strict`. The code already passes strict mode, so enabling it now costs nothing and prevents regressions. | Add `"strict": true`. Consider `noUncheckedIndexedAccess` next. |
| R7 | P1 | Test depth is thin. The 19 unit tests are server- and utility-focused. There are no React component tests and no browser E2E, and the prototype acceptance run above is entirely manual. | Automate the acceptance run with Playwright: sign in, open Topic 013, render, reload, verify QA. Add tests for R1–R3 when fixing them. **Done in Phase 1.** |
| R8 | P2 | Two lockfiles: `bun.lock` and `package-lock.json`. Docker and the docs use npm. | Delete `bun.lock`, or document why it exists. **Done in Phase 1.** |
| R9 | P2 | The runtime image copies all of `node_modules` (dev dependencies included) plus `src/`, and compiles TypeScript at startup through `tsx`. | Bundle the server (esbuild or `tsc`) into `dist-server/`, run plain `node`, and install with `npm ci --omit=dev` in the runtime stage. |
| R10 | P2 | About 24 MB of binaries are committed. The 4096×4096 brand PNG appears in both `background/` and `public/assets/aistudio/` (10.4 MB served to browsers). | Serve a downscaled logo (512 px is enough). Move source-resolution media to Git LFS or release assets before history grows. |
| R11 | P2 | No `README.md` or `LICENSE` at the repo root, so the GitHub landing page is blank. | Add a short README that points to this checklist and the three design documents. Record a license decision for the collective. |
| R12 | P2 | Documentation drift. HANDOFF.md §1–2 still says Compose mounts `./data` (it now uses the `studio-data` named volume) and lists P2.1 (headless renderer) as future work, although it shipped. Its verification command list omits `adminProviders.test.ts` and `headlessRenderer.test.ts`. | Mark P2.1 done, fix the mount description, and point the command list at `npm test`. **Done in Phase 1.** |
| R13 | P2 | Model IDs are hard-coded in the provider layer (`gemini-4-hydrogen`, `gemini-3.8-flash-lite-tts`, Runway Gen-4.5, Veo 3.1 Fast). | Move them to Admin settings or env with defaults, and include them in the live-provider verification below. |

### Live provider check — 2026-12-15

A first live run used a **free-tier** Gemini key, driven over stdio MCP on a new topic (Topic 001, Rule of 72, rapid format). It did not get past Stage 2. `pull_next_topic` worked. `generate_script` failed three times:

| Model | Result |
| --- | --- |
| `gemini-4-hydrogen` (text default at the time) | HTTP 503 "high demand" on every attempt; the pipeline waited 116–260 s before failing |
| `gemini-3.8-flash` (via `GEMINI_TEXT_MODEL`) | Answered a one-word probe in 73–118 s, then returned 503 inside the pipeline |
| `gemini-4-carbon`, `gemini-4-neon` | HTTP 429: the free-tier quota is 0 (carbon: 0 requests per day) |
| `gemini-4-argon` | HTTP 404: no longer available to new users |
| `gemini-3.8-flash-lite-tts` (TTS default) | Works, 1.9 s |

Follow-ups:

- [x] Text default changed to `gemini-4-carbon` ([SU] decision, 2026-12-15). Carbon has no free-tier quota, so the default requires a paid-tier key; free-tier operators must pick another model in Admin.
- [x] Re-run Milestone A's live-generation items with a billing-enabled (paid-tier) Gemini key. See the next section.

### Live end-to-end episode — 2026-12-15 (paid tier, `gemini-4-carbon`)

Topic 001 "The Rule of 72", rapid format, driven entirely over stdio MCP. Every stage passed.

| Stage | Time | Result |
| --- | ---: | --- |
| `generate_script` | 15.6 s | 4 stats, 4 bullets, 3 hooks, 5 timed beats. Every figure checked by hand (72÷8 = 9, 72÷0.1 = 720, 72÷24 = 3, Pacioli 1494, ±0.1 yr accuracy at 6–10%). No citations returned. |
| `generate_storyboard` + `run_critic_gate` | 39 s + 21 s | 5 scenes, approved, 3 resolved flags. On-screen figures (`graphicLabels`) filled with topic-correct values. |
| `synthesize_voiceover` | 5.4 s | Gemini TTS, 30.4 s WAV, 24 kHz mono. |
| `render_master_mp4` | 9.8 s | 30.00 s, 1080×1920, 30 fps, H.264/AAC, 5.98 Mbps, 6/6 file checks, −15.4 LUFS integrated. Narration sped up 1.9% to fit. |
| `generate_publish_package` | 39.5 s | TikTok, YouTube Shorts, Instagram and Facebook metadata. No banned phrases. |

Defects found by the live run, and fixed:

- [x] **Narration truncation.** A saved or generated voiceover longer than the storyboard was cut at the storyboard length (`-t` in `headlessAudio.ts`), silently dropping the closing send trigger and loop CTA. The first live voiceover ran 33.3 s against 30 s. Narration is now sped up to fit, up to 15%; past that the render fails with an actionable 422. The render result reports `narrationTiming`, and Stage 4 says when narration was sped up.
- [x] **Sample figures on every topic.** Five templates drew hard-coded Topic 013 text ("CARD NETWORK", "BNPL: UP TO 6%", "4× PAY", "$BILLIONS"), so the Rule of 72 master showed BNPL fees. Templates now draw per-scene `graphicLabels`, which the storyboard model fills and the critic verifies. Scenes missing required labels fall back to a callout of their own kinetic text. Stage 3 has an "On-screen figures" editor. Older workspaces get the Topic 013 labels restored on load, for exact sample scenes only.
- [x] **Missing glyphs.** → ↑ ↻ ≈ rendered as empty boxes because headless fallback fonts lacked them. Font stacks now include DejaVu Sans / DejaVu Sans Mono (installed in the Docker image).

Still open from this run:

- [x] Publishing copy overstates precision (Phase 5 added a claim lint; the sign-off and its publish gate were removed 2026-12-24): "reveals exactly how many years" and "the exact years", for an approximation. Add an editorial claims review before publishing, and have the Stage 5 prompt and critic flag absolute claims.
- [x] A changed storyboard keeps the old saved voiceover (fixed in Phase 4: stale narration is refused, `NARRATION_STALE`); the renderer reused stale narration until it was regenerated by hand. Invalidate the voiceover (and approvals) when scene voiceover text changes.
- [x] Headless masters use DejaVu, not the brand fonts (fixed in Phase 5: OFL fonts bundled in `public/fonts` and registered with a load proof) (JetBrains Mono, Bricolage Grotesque, DM Sans). Bundle the OFL font files and register them for preview parity.
- [x] Add retry with backoff and a clear operator message for provider 503/429 responses. Root cause: Interactions calls ignore the client's `httpOptions.retryOptions` and use the SDK's own loop, which by default makes 4 retries, retries 429s and timeouts, and honors Retry-After. Even Admin's "one attempt" checks were retrying. Every Interactions call now passes `geminiRequestOptions()` ([server/geminiPolicy.ts](server/geminiPolicy.ts)):
  - Generation retries only 500/502/503/504, `GEMINI_RETRY_ATTEMPTS` times in total (default 3), with 2–8 s backoff.
  - Retry-After is capped at 8 s.
  - Quota errors and timed-out attempts fail at once.
  - Admin checks make exactly one request.
- [x] Show the provider error category in Stage 2 and in MCP results, not the raw text.
  - Studio routes return `{error, category, retryable}`. Categories: `overloaded`, `no_quota`, `rate_limited`, `model_unavailable`, `rejected`, `timed_out`, `failed`.
  - MCP tool failures come back as `isError` results with the same body, instead of JSON-RPC internal errors.
  - Messages name the model and the next step.
  - Provider auth failures return 502, so they never read as a studio sign-in failure.
  - Wrapped SDK errors no longer pass through as "safe" because they carry a numeric `statusCode`. Our own errors are now marked explicitly.

### Runway key check — 2026-12-15

- [x] The key is valid (`GET /v1/organization` returns 200). `gen4.5` and `veo3.1_fast` are enabled at 1 concurrent generation and 50 per day.
- [ ] **The API credit balance is 0.** Runway API credits are prepaid in the developer portal, separately from any Runway app subscription. Scene clips cannot generate until credits are added. Once they are, run one live clip from Stage 3 (Topic 001, scene 2) through to download.
- [x] An out-of-credits response used to surface as "Runway returned HTTP 400". It now returns 402 with "Runway has no API credits left. Add credits to the Runway developer account, then try again." Verified live through the studio's scene-clip path; no credits were charged at zero balance.

### Path to completion

Items marked ↑ are already tracked in sections 1–5 above. They are repeated here only to put them in milestone order.

**Milestone A — Supervised local pilot (remaining)**

- [x] R1: Remove the silent reseed on a corrupt workspace and keep rolling backups. Damaged files now return HTTP 503 and are preserved; saves keep throttled copies in `DATA_DIR/backups/`.
- [x] R6: Enable `strict` in `tsconfig.json`.
- [x] R5: Add CI (`.github/workflows/ci.yml`: lint, test, build, render, Docker build).
- [ ] Protect `main` and require the CI checks. Blocked: GitHub offers branch protection on private repositories only on a paid plan (API returns 403 on the current free plan). Until then, merge only after CI is green.
- [ ] ↑ Exercise workspace import/export and one newly created topic end to end with a live Gemini key.
- [ ] ↑ Verify a Gemini voiceover through browser playback, the saved WAV, and a rendered master.
- [ ] Run the prototype acceptance run above on a second machine from a fresh clone. Confirm the README/runbook alone is sufficient. (Phase 6: passed from a git-bundle clone in an isolated second machine, 06-FRESH-CLONE-RUN.md; GitHub-clone proof pending 06-15.)

**Milestone B — Shared beta exit (all P0 gates in BETA_READINESS.md plus the following)**

- [x] R2: Require `If-Match` and schema-validate workspace writes.
  - A missing `If-Match` returns 428. Bodies are checked against a Zod schema ([src/utils/workspaceSchema.ts](src/utils/workspaceSchema.ts)); invalid ones return 400 naming up to five fields, and the file is left untouched.
  - Fields filled from model output stay bounded strings, not enums. For example, the live critic returned "Retention Rules", which is outside the TypeScript union.
  - Unknown top-level keys are dropped rather than rejected, so an older browser copy can still save.
  - Validated against the seed, the live-pilot workspace and its backups, and real browser saves including an on-screen figure edit. The studio now shows the server's reason when a save is rejected.
- [x] R3: Configure `trust proxy` correctly and add a per-username limiter.
  - New setting `STUDIO_TRUST_PROXY`: a hop count of 1–5, `loopback`, or proxy IPs/CIDRs ([server/trustProxy.ts](server/trustProxy.ts)).
  - `true`, `*` and zero-length prefixes are refused at startup.
  - A non-local origin refuses to start without the setting, because the server speaks plain HTTP, so an HTTPS origin implies a proxy.
  - Limits: 8 failures per client address and 20 per account in 15 minutes. Only attempts on the real account name count toward the account limit, so made-up usernames cannot fill memory or lock the account.
  - Trade-off: a distributed guess can lock the real admin out for up to 15 minutes. That is accepted over unlimited guessing, because a correct password that bypassed the account limit would make it useless. Recovery: wait out the window, or restart the server (limits are in memory).
  - IPv6 clients count per /64, so rotating addresses inside one network doesn't reset the limit. The limiter keeps at most 10,000 entries and never evicts the account counter.
  - The hop count must equal the real number of proxies. A higher value lets a client pick its own address through `X-Forwarded-For`, and the code cannot detect that.
- [x] Security review follow-ups (PR #3):
  - Unclassified errors (fs, network, parser, FFmpeg stderr with temp paths) now return a fixed 500 message, with the detail in the server log. Model-parse failures are categorized `failed` with a retry hint.
  - Imported bundles are checked against the same schema at import time, and the reason is shown in a notice on every stage. Previously a bad bundle failed every autosave afterwards, and import errors on Stage 1 were never shown.
  - The schema chunk loads only on import, so the main bundle size is unchanged.
  - Covered by HTTP tests through a real Express listener: per-client isolation behind a proxy, spoofed `X-Forwarded-For` without one, and the account limit.
- [x] R4: Return generic 500 messages with correlation IDs and add structured server logs.
  - Correlation IDs on every error response and in the UI; pino JSON logs with redaction; provider-call logging.
- [x] R7: Automate the acceptance run with Playwright in CI.
  - `npm run test:e2e` (Playwright) runs sign-in → Topic 013 → render → reload → six passing checks plus failure paths; CI job `E2E acceptance (Playwright)`.
- [x] ↑ Named accounts and roles. Built in Phase 3: default `admin/admin` removed (dev seed only outside production), PostgreSQL-backed sessions with expiry and revocation, audit of secret changes and reveals (HANDOFF.md, Accounts and roles). **Production rollout is pending** the operator runbook (HANDOFF.md, Phase 3 rollout runbook); not yet applied to www.mustangmation.com.
- [x] ↑ Hold `STUDIO_SETTINGS_KEY` outside the data volume. Built in Phase 3: external key with production boot guards, `settings:rotate-key`, `backup:create` / `backup:restore` with a daily timer unit (HANDOFF.md, Settings key and Backup and restore). **Production rollout is pending**; the restore drill is run during that rollout.
- [ ] ↑ Replace whole-workspace writes with transactional storage (SQLite or PostgreSQL per HANDOFF P2.4) and a migration from `workspace.json`.
- [ ] ↑ Put renders, clips, and TTS behind a durable job queue with progress, retry, cancellation, deduplication, and restart recovery. The in-memory `activeRenders`, scene-clip locks, and sessions do not survive a restart.
- [ ] ↑ Produce one new rapid episode and one new cross-post episode from a blank topic with live providers. Include cited research, editorial sign-off, caption review, and measured loudness, safe-zone, and first-word timing on the actual file.
- [x] ↑ Verify a custom host bind mount with the target deployment UID. (Phase 6, 06-FRESH-CLONE-RUN.md)
- [ ] ↑ Complete the keyboard and screen-reader pass and a 3–5 editor usability run.

**Milestone C — Production automation (HANDOFF P2.2–P2.5)**

- [ ] ↑ YouTube: unlisted upload, claim check, explicit approval, publish. (Adapters built in 29c2bb0; live verification pending.)
- [ ] ↑ TikTok draft/upload and Meta Reels container publishing, with encrypted OAuth tokens and minimal scopes. (Adapters built in 29c2bb0; live verification pending.)
- [ ] ↑ Analytics collectors and the T+48h snapshot scheduler, with `AUTO_APPLY_FEEDBACK` off by default.
- [ ] ↑ Outbound MCP client for grounded research and editorial sync, after trust boundaries are verified.
- [ ] R9: Ship a compiled, dev-dependency-free runtime image.
- [x] R11: Add a root README. A license decision is still open.
- [x] R13: Gemini text and voice models are configurable in Admin (with model listing and a per-model test) or through `GEMINI_TEXT_MODEL` and `GEMINI_TTS_MODEL`. Runway and OpenAI model IDs are still fixed.
- [x] R8: Single npm lockfile (bun.lock removed; CI guard).
- [x] R12: Doc drift fixed for commit 29c2bb0.
- [ ] R10: LFS or downscaled assets.

## Open product questions (Phase 5)

- [ ] Ratify the claim lint word list (D-20); it is a starting list, not an editorial policy.
- [ ] Caption words per line is measured and capped at 7, but the 5-word minimum is reported, not gated (D-21). Decide whether it should gate.
- [ ] Re-run QA treats pre-Phase 5 font use as not assessed; decide whether such masters need a fresh render instead.
- [ ] Preview audio in the word-timing editor uses the master mix; decide whether it needs a voice-only track.
- [ ] Operator-run grounding spike: confirm Gemini returns `url_citation` annotations in JSON mode and replace the synthetic fixture `server/testSupport/fixtures/grounding/interaction-json.json`.
