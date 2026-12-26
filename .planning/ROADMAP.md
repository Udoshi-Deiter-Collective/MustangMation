# Roadmap: Mustangmation Studio

## Overview

Mustangmation is a working single-operator prototype. This roadmap takes it to an invited multi-editor shared beta (Phases 1-6, Milestone B, exit gate = live episode acceptance), then to production publishing and analytics (Phases 7-8, Milestone C). Order follows the source docs: cheap verification foundations first (observability, Playwright), then transactional storage before anything that needs durable state (accounts, jobs, provenance), then editorial/QA integrity, then the live-episode beta exit gate, then publishing and analytics on authorized live accounts. GitHub Actions CI stays the merge gate; branch protection is out of scope.

## Phases

- [x] **Phase 1: Observability, Acceptance Harness & Housekeeping** - Correlation IDs, structured logs, Playwright acceptance in CI, request limits, single lockfile, doc drift fixed (completed 2026-12-17)
- [x] **Phase 2: Transactional Storage** - Relational database replaces whole-workspace JSON writes, with lossless migration and concurrency safety (completed 2026-12-17)
- [x] **Phase 3: Identity, Secrets & Access Control** - Named accounts, persisted sessions, roles, audit trail, external key, rotation, backup/restore (completed 2026-12-17)
- [x] **Phase 4: Durable Jobs & Artifact Provenance** - Renders, clips and TTS as durable cancellable jobs; stale narration and approvals invalidated by upstream edits (completed 2026-12-18)
- [x] **Phase 5: Editorial Integrity & Measured File QA** - Cited research, claims review and sign-off; QA measured on the actual master; word-level captions; brand font parity (completed 2026-12-19)
- [ ] **Phase 6: Shared Beta Exit - Live Episodes & Accessibility** - Live-provider episodes, fresh-clone and bind-mount verification, keyboard/screen-reader pass, usability run
- [ ] **Phase 7: Live Publishing** - In-app OAuth, YouTube unlisted-first with claim check, approval-gated publishing, adapters live-verified
- [ ] **Phase 8: Analytics, Feedback Loop & Production Runtime** - Per-post collectors, T+48h snapshots, reviewable feedback, compiled runtime image, asset cleanup

## Phase Details

### Phase 1: Observability, Acceptance Harness & Housekeeping
**Goal**: Editors and operators can trace any failure to its server-side cause, and every pull request is gated by an automated end-to-end acceptance run.
**Depends on**: Nothing (first phase)
**Requirements**: OBS-01, OBS-02, OBS-03, OBS-04, TEST-01, TEST-02, TEST-03, OPS-02, OPS-03, OPS-05
**Success Criteria** (what must be TRUE):
  1. When any API or MCP call fails, the editor sees a correlation ID in the UI and an operator can search the logs for that ID and find the full error detail
  2. Server logs are structured JSON with timestamp, level, correlation ID, route/tool, user and duration, and contain no credentials or tokens
  3. Provider calls log provider, model, task ID, category and latency
  4. The Playwright test signs in, renders Topic 013, reloads and sees six passing file checks, and a failing input shows a clear UI failure message; both run on every pull request in CI
  5. Oversized request bodies and uploads are rejected with documented limits, the repo has one npm lockfile, and HANDOFF/DEVELOPMENT_CHECKLIST/APPLICATION_ARCHITECTURE reflect commit 29c2bb0
**Plans**: 8 plans
**UI hint**: yes

Plans:
- [x] 01-01-PLAN.md — Server logging + correlation core: pino logger with redaction, AsyncLocalStorage context, X-Correlation-Id, formatApiError references, request log lines (wave 1)
- [x] 01-02-PLAN.md — MCP correlation (HTTP + stdio) and provider-call logging at every provider seam (wave 2)
- [x] 01-03-PLAN.md — Request/upload limits module with JSON 413s and real-listener tests (wave 2)
- [x] 01-04-PLAN.md — Client StudioApiError, consolidated error parsing, ErrorReference chip and toast support (wave 1)
- [x] 01-05-PLAN.md — Pipeline-stage error references, render/publish blocker explanations, Stage 4 test selectors (wave 2)
- [x] 01-06-PLAN.md — Admin, catalogue, clips, sign-in and upload error references (wave 2)
- [x] 01-07-PLAN.md — Playwright harness: config, acceptance, failure-path and migrated visual specs (wave 3)
- [x] 01-08-PLAN.md — CI e2e job, single-lockfile guard, bun.lock removal, targeted doc fixes (wave 4)

### Phase 2: Transactional Storage
**Goal**: Studio data lives in a relational database where concurrent editors and MCP clients never lose each other's updates.
**Depends on**: Phase 1
**Requirements**: DATA-01, DATA-02, DATA-03, DATA-04, DATA-05, DATA-06
**Success Criteria** (what must be TRUE):
  1. On first start with an existing `workspace.json` (current or older format, or a backup), all topics, runs, artifacts and receipts appear in the database with no loss and the original file preserved
  2. Two editors and an MCP client writing simultaneously all keep their changes (concurrency tests pass)
  3. Retrying a write with the same idempotency key creates no duplicate records
  4. Workspace export then import round-trips losslessly against the database
  5. Stored credentials and OAuth tokens are AES-256-GCM encrypted at rest
**Plans**: 15 plans

Plans:
- [x] 02-01-PLAN.md — PostgreSQL foundation: postgres.js, SQL migrations + runner (xact-locked), studio schema, scratch-DB harness + test-run pool guard, env, CI services (wave 1)
- [x] 02-02-PLAN.md — Shared per-item write contract, field model, three-way merge, workspace diff (wave 1)
- [x] 02-03-PLAN.md — Workspace repository, change feed, id reservation, receipts/artifacts, concurrency tests on real PG (wave 2)
- [x] 02-04-PLAN.md — Idempotency keys: storage, heartbeat, Express middleware, MCP wrapper (wave 2)
- [x] 02-05-PLAN.md — Admin settings and encrypted credentials in PostgreSQL with one-time file migration (wave 2)
- [x] 02-06-PLAN.md — Browser sync engine, idempotent requests, drafts, background refresh, view state (wave 2)
- [x] 02-07-PLAN.md — First-start migration, Export/Import core, backup writer, db:import CLI (wave 3)
- [x] 02-08-PLAN.md — Client components: reserved ids, functional updates, idempotent publish (wave 3)
- [x] 02-09-PLAN.md — Workspace HTTP endpoints, boot order, health, shutdown, scheduled backups (wave 4)
- [x] 02-10-PLAN.md — Idempotent pipeline/media/publish routes, receipt + artifact recording, TTS replay hooks (wave 5)
- [x] 02-11-PLAN.md — MCP (pipeline + zero-API authoring tools) and renderer on the repository with merge + idempotency (wave 4)
- [x] 02-12-PLAN.md — useWorkspaceSync hook, App/StudioWorkspace cutover, per-browser view state (wave 4)
- [x] 02-13-PLAN.md — Conflict drafts panel, server-side Export/Import UI with replace-all confirmation (wave 5)
- [x] 02-14-PLAN.md — Per-run e2e databases, acceptance + two-editor specs, legacy storage removal (wave 6)
- [x] 02-15-PLAN.md — Compose Postgres, least-privilege provisioning + rehearsal, docs, kylo-ren cutover checkpoint (wave 6)

### Phase 3: Identity, Secrets & Access Control
**Goal**: Only invited, named users can use the studio, with roles enforced on the server and secrets protected, rotatable and recoverable.
**Depends on**: Phase 2
**Requirements**: AUTH-01, AUTH-02, AUTH-03, AUTH-04, AUTH-05, AUTH-06, AUTH-07, SEC-01, SEC-02, SEC-03, SEC-04
**Success Criteria** (what must be TRUE):
  1. Admin creates named editor and admin accounts; the deployment refuses to start with `admin/admin` outside local development
  2. A signed-in user stays signed in across a server restart until idle or absolute expiry, and an admin revoking sessions or disabling an account takes effect on the next request
  3. An editor cannot reach Admin settings, credential reveal or publishing configuration, and every credential save, removal and reveal appears in an append-only audit trail without the value
  4. Production refuses to start without an external `STUDIO_SETTINGS_KEY`; the key can be rotated without losing credentials; a documented backup restored into a clean volume reproduces workspace and credentials
  5. A locked-out admin can recover via the documented local CLI, and tests confirm no path returns a credential value or another user's private data
**Plans**: 20 plans

Plans:
- [x] 03-01-PLAN.md — Migration 0003 (users, sessions, links, MCP tokens, OIDC handshakes, append-only audit), provisioning + rehearsal proof (wave 1)
- [x] 03-02-PLAN.md — Auth contracts: shared types, principal context, AccountError catalogue, idempotency/request scoping, scripts, env, jose (wave 1)
- [x] 03-03-PLAN.md — TDD primitives: scrypt passwords + common-password list, tokens, email normalisation, client keys (wave 1)
- [x] 03-04-PLAN.md — Users repository, one-time links, audit writer, test harness (wave 2)
- [x] 03-05-PLAN.md — PostgreSQL sessions and personal MCP tokens (wave 2)
- [x] 03-06-PLAN.md — Client auth layer: session context, events, sign-in rewrite, invite/reset pages (wave 2)
- [x] 03-07-PLAN.md — Login limiter, session middleware, sign-in/out and link routes (wave 3)
- [x] 03-08-PLAN.md — Account self-service and admin user-management routes (wave 3)
- [x] 03-09-PLAN.md — Optional Authentik OIDC sign-in and reauth with PKCE/nonce (wave 3)
- [x] 03-10-PLAN.md — External settings key, startup refusal, fingerprint, transactional key rotation CLI (wave 3)
- [x] 03-11-PLAN.md — Operator CLI (create/reset/list/disable), production startup guards, dev seed (wave 3)
- [x] 03-12-PLAN.md — Central route policy, MCP identity + per-tool roles + audit (wave 3)
- [x] 03-13-PLAN.md — Account settings UI: profile, password, sessions, MCP tokens, account menu (wave 3)
- [x] 03-14-PLAN.md — Admin Users & access and Audit trail UI, reveal step-up (wave 3)
- [x] 03-15-PLAN.md — Server cutover: audited admin routes, installApi pipeline, boot refusals, coverage test (wave 4)
- [x] 03-16-PLAN.md — Client cutover: per-user storage, editor mode, access-denied, reauth return (wave 4)
- [x] 03-17-PLAN.md — Backup/restore tool (pg_dump + data, key excluded) with restore test and CI client (wave 4)
- [x] 03-18-PLAN.md — E2E harness on seeded accounts plus roles/invite/token/SEC-04 specs (wave 5)
- [x] 03-19-PLAN.md — Process-level restart/boot/recovery tests and SEC-04 canary sweep (wave 5)
- [x] 03-20-PLAN.md — Docs, compose, backup timer units, D-24 rollout runbook (not executed) (wave 5)
**UI hint**: yes

### Phase 4: Durable Jobs & Artifact Provenance
**Goal**: Long-running work survives restarts and never double-spends, and stale artifacts can never reach a master.
**Depends on**: Phase 2
**Requirements**: JOB-01, JOB-02, JOB-03, JOB-04, JOB-05, JOB-06, JOB-07, PROV-01, PROV-02, PROV-03
**Success Criteria** (what must be TRUE):
  1. Renders, scene clips and TTS show an ID, status and progress in the UI and via MCP, and the editor can cancel a job, discarding the partial artifact
  2. After a server restart, in-flight jobs resume or fail cleanly with no orphaned locks, and a duplicate submission returns the existing job with no second paid provider call
  3. Retryable failures back off and retry within bounds; non-retryable ones stop with an actionable message; a load test of concurrent and timed-out renders does not crash the server
  4. Editing scene voiceover text invalidates the saved voiceover and the renderer refuses stale narration
  5. Each master records the storyboard, voiceover and caption revisions behind it, and an upstream edit invalidates only dependent approvals, with the UI showing what needs re-approval; expired drafts and failed artifacts are purged on schedule
**Plans**: TBD
**UI hint**: yes

### Phase 5: Editorial Integrity & Measured File QA
**Goal**: QA verdicts come from measuring the actual file, and research shows its sources. (Publishing no longer depends on a claims sign-off; see criterion 2.)
**Depends on**: Phase 4
**Requirements**: EDIT-01, EDIT-02, EDIT-03, QA-01, QA-02, QA-03, QA-04, QA-05
**Success Criteria** (what must be TRUE):
  1. Stage 2 research shows source citations for each stat, and the critic flags absolute or over-precise claims before publishing
  2. ~~The publish action stays disabled until an editor signs off on research and claims~~ (reversed 2026-12-24, quick 261224-eoe: the sign-off was removed at the product owner's request; sources are optional notes)
  3. File QA reports measured loudness against −14 LUFS, first spoken word at or before 0.33 s, first proof figure before 5.0 s, and safe-zone compliance, all from the rendered file
  4. Captions align at word level and the editor can correct word timings
  5. Headless masters and the browser preview both use the bundled JetBrains Mono, Bricolage Grotesque and DM Sans
**Plans**: 20 plans
**UI hint**: yes

Plans:
- [x] 05-01-PLAN.md — Wave 1: Phase 5 type contracts, bounded workspace schema, deterministic claim lint
- [x] 05-02-PLAN.md — Wave 1: Measured QA engine (FFmpeg parsers/runners) and render text-box recorder
- [x] 05-03-PLAN.md — Wave 1: Bundled brand fonts + tightened CSP; two-pass loudnorm and voiceover lead trim
- [x] 05-04-PLAN.md — Wave 1: flite forced alignment module; flite in Docker image and CI
- [x] 05-05-PLAN.md — Wave 1: SSRF-safe link checker and grounding annotation-to-stat mapping
- [x] 05-06-PLAN.md — Wave 2: Claims ledger stage (migration 0008), claims revision/evaluation, Claims chain node
- [x] 05-07-PLAN.md — Wave 2: Measured QA wired into render, transcode and upload; qaSchema in versions
- [x] 05-08-PLAN.md — Wave 2: Grounded Stage 2, critic and Stage 5 claim flags, MCP editor citations
- [x] 05-16-PLAN.md — Wave 2: Stage 2 per-stat citation editor
- [x] 05-09-PLAN.md — Wave 3: Claims review, link-check, acknowledgement routes and claims sign-off branch
- [x] 05-10-PLAN.md — Wave 3: Publish gate requires current claims over the posted copy and measured QA
- [x] 05-11-PLAN.md — Wave 3: Caption timings in render (flite/provider/estimated), caption revision with edits
- [x] 05-12-PLAN.md — Wave 3: Client claims/QA-aware gating and typed claims/media QA API clients
- [x] 05-13-PLAN.md — Wave 4: Caption-timings API and no-cost Re-run QA route
- [x] 05-14-PLAN.md — Wave 4: Claims sign-off sheet, hook and view helpers
- [x] 05-15-PLAN.md — Wave 4: Stage 4 File QA report, Re-run QA, font-ready previews, acceptance e2e
- [x] 05-17-PLAN.md — Wave 5: App wiring: Claims node action, Stage 5 blockers, claim flag storage, citation callback
- [x] 05-18-PLAN.md — Wave 5: Stage 4 word-timing editor
- [x] 05-19-PLAN.md — Wave 6: Playwright specs for claims, fonts and the four-node chain
- [x] 05-20-PLAN.md — Wave 6: HANDOFF (Phase 4 deployed, Phase 5 rollout), architecture and checklist docs

### Phase 6: Shared Beta Exit - Live Episodes & Accessibility
**Goal**: The shared beta is proven by real episodes with live providers on a clean machine, and critical paths are usable by every editor.
**Depends on**: Phase 3, Phase 4, Phase 5
**Requirements**: EPIS-01, EPIS-02, EPIS-03, EPIS-04, EPIS-05, A11Y-01, A11Y-02, A11Y-03
**Success Criteria** (what must be TRUE):
  1. A newly created topic and workspace import/export complete end to end with a live Gemini key, with voiceover verified by browser playback, the saved WAV and the rendered master
  2. One new rapid and one new cross-post episode from blank topics pass cited research, editorial sign-off, caption review and measured QA with live providers
  3. A second machine passes the acceptance run from a fresh clone using only the README/runbook, and a custom host bind mount works with the target UID
  4. Every enabled provider adapter has been exercised through one failure and a successful retry
  5. Sign-in through publish is completable by keyboard alone and passes a screen-reader review, and a 3-5 editor usability run is recorded with completion rate and time per task
**Early UI groundwork (quick 261220-emb, 2026-12-20)**: keyboard-navigable Stage 1 DataTable, MotionConfig reduced-motion root, upload progress, waveform scrubbing and QA gauges. These help with A11Y-01..03, but the keyboard and screen-reader pass and the usability run are still required.

**Plans:** 11/17 plans executed
Plans:
- [x] 06-01-PLAN.md — Single live announcer and job/toast/approval/claims announcement copy (A11Y-02)
- [x] 06-02-PLAN.md — Shell focus: stage heading focus, document titles, sign-in errors, focus-trap fallback/busy, forced-colors (A11Y-01, A11Y-02)
- [x] 06-03-PLAN.md — Stage 1, sidebar, top bar and Jobs tray names and focus return (A11Y-01, A11Y-02)
- [x] 06-04-PLAN.md — Provider failure drill tooling: fault server, prod refusal of SDK base-URL override, scratch-instance CLI, drill CLI/report (EPIS-05)
- [x] 06-05-PLAN.md — Live run sheet, $10 spend ledger, Orca script and report template (EPIS-01, EPIS-02, A11Y-02)
- [x] 06-06-PLAN.md — Usability protocol, facilitator sheet, USABILITY-RUN template, read-only timeline CLI (A11Y-03)
- [x] 06-07-PLAN.md — Stage 2-5 citation form, word-timing table, Stage 4 heading, Mark published, confirm dialogs (A11Y-01, A11Y-02)
- [x] 06-08-PLAN.md — DATA_DIR startup check, configurable compose UID, bind-mount check script, D-17/D-18 runbook and drop-in (EPIS-04, EPIS-03)
- [x] 06-09-PLAN.md — axe-core CI gate on critical-path scan points, off-path report and backlog (A11Y-02, A11Y-01)
- [x] 06-10-PLAN.md — Fresh-clone second-machine run (DinD) with UID 1000/1001 bind-mount proof and doc fixes (EPIS-03, EPIS-04)
- [x] 06-11-PLAN.md — Keyboard-only critical path and overlay focus-restoration spec (A11Y-01)
- [ ] 06-12-PLAN.md — [checkpoint] Live EPIS-01 import/export round trip on a scratch production-mode instance (EPIS-01)
- [ ] 06-13-PLAN.md — [checkpoint] Provider failure drill: fault leg, approved live retries, drill report (EPIS-05)
- [ ] 06-14-PLAN.md — [checkpoint] Orca screen-reader pass and D-16 triage (A11Y-02)
- [ ] 06-15-PLAN.md — [checkpoint] Deploy gate: merge, deploy, systemd ordering drop-in, GitHub fresh-clone proof (EPIS-02, EPIS-03)
- [ ] 06-16-PLAN.md — [checkpoint] Two production episodes (rapid + cross-post) with server-side evidence (EPIS-02)
- [ ] 06-17-PLAN.md — [checkpoint] 3-5 editor usability run with completion rate and time per task (A11Y-03)
**UI hint**: yes

### Phase 06.1: One-Action Video: narration-first timing, Remotion preview and render (INSERTED)

**Goal:** One button turns an approved storyboard into a finished master: one verbatim narration track sets the timing, one picture pass (illustrated or presenter) follows it, and a Remotion composition, previewable before rendering, adds rule-checked captions, figures and the brand layer.
**Requirements**: VID-01, VID-02, VID-03, VID-04, VID-05, VID-06, VID-07, VID-08
**Depends on:** Phase 6
**Plans:** 22 plans in 9 waves

Plans (listed in execution order; ids 15-21 were added in revision 1 when larger plans were split, so ids are not in wave order):
- [x] 06.1-01-PLAN.md — (wave 1) Requirements VID-01..VID-08 and decisions D-15..D-21 on record; caption pager with real-script tests (VID-05)
- [x] 06.1-02-PLAN.md — (wave 1) Narration timeline; word-timing sources; words stored on the take; one voiceover-job fingerprint helper; paid take saved before timings (VID-01)
- [x] 06.1-03-PLAN.md — (wave 1) One-pass only on the server: setting migrated on load, no joined clips for new masters, integration tests rewritten (VID-03)
- [x] 06.1-04-PLAN.md — (wave 1) Remotion toolchain: pinned packages, bundle build, Chrome in Docker/CI/deploy, licence and telemetry disclosure (VID-04, VID-06)
- [x] 06.1-15-PLAN.md — (wave 1) Scene-clip refusals in the job handler, REST route and MCP tool; dedup tests moved to the whole-video handler (VID-03)
- [x] 06.1-05-PLAN.md — (wave 2) The Remotion composition: props schema, measured layout, picture/caption/stat/title/brand/guide layers (VID-04, VID-05)
- [x] 06.1-06-PLAN.md — (wave 2) Render path on the narration timeline; caption-basis-2; chain and publish gate agree on the clock; timing edits under the timeline basis (VID-01)
- [x] 06.1-07-PLAN.md — (wave 2) Picture path on the timeline: shot times, whole-video-2, sync judgement, catalogue rules, timeline route (VID-01, VID-02)
- [x] 06.1-08-PLAN.md — (wave 2) One-pass only on the client: type narrowed, per-scene controls removed, earlier scene clips listed (VID-03)
- [x] 06.1-16-PLAN.md — (wave 2) Caption pager in the canvas renderer and timing editor; file QA recognises captions by role (VID-05)
- [x] 06.1-09-PLAN.md — (wave 3) Renderer interface and RENDER_ENGINE flag; engine in fingerprints, input revisions and the provenance chain (VID-04, VID-06)
- [x] 06.1-10-PLAN.md — (wave 3) Free preview Player in Stage 3 and Stage 4 with safe-zone and caption-band overlays (VID-04, VID-08)
- [x] 06.1-11-PLAN.md — (wave 3) Picture choice on the server: run fields kept through saves, presenter image upload, render follows the chosen kind (VID-02)
- [x] 06.1-17-PLAN.md — (wave 4) Remotion encoder: temp dir on the data volume, loopback asset server with CORS, caps, one network re-render, QA layout (VID-04, VID-06)
- [x] 06.1-19-PLAN.md — (wave 4) Presenter provider path: catalogue kinds, fal upload/submit with safe cleanup that survives a retry, presenter video job (VID-02)
- [ ] 06.1-12-PLAN.md — (wave 5) Generate-video groundwork: plan and cost model, chain id, transaction enqueue, purchase record with content revision, pending inputs, ended and unusable provider tasks, cost guard (VID-07) — **shipped in reduced form in PR #45: deferred inputs and a confirmed-maximum guard; no `generateVideoPlan.ts` or `chain_id` migration**
- [ ] 06.1-13-PLAN.md — (wave 5) Picture choice per video in Stage 3: Illustrated, Presenter or Drawn graphics, presenter image field (VID-02) — **delivered differently: the choice and presenter upload are in `GenerateVideoPanel` (Stage 4), not Stage 3**
- [ ] 06.1-18-PLAN.md — (wave 5) Parity on the 30 s and 65 s fixtures; Re-run QA for Remotion masters; CI render timeout (VID-06) — **partial: Re-run QA for Remotion masters shipped; no `parity.integration.ts`**
- [ ] 06.1-20-PLAN.md — (wave 6) Generate-video plan and execute: chained jobs, one table for every earlier attempt, grouped by purchase (resume, new, repeat charge), paid narration included; one video per topic at a time, also for direct API and MCP video jobs (VID-07) — **shipped in reduced form: `server/jobs/generateVideo.ts`; the full earlier-attempt table was not checked against the plan**
- [ ] 06.1-14-PLAN.md — (wave 7) The "Generate video" button and confirmation; narration-first purchase rule (VID-01, VID-07) — **delivered differently: a Stage 4 panel (PRs #45, #47), no separate dialog**
- [ ] 06.1-21-PLAN.md — (wave 8) Remotion becomes the default with canvas pinned where tests mean it; one-button e2e; docs (VID-06, VID-07) — **partial: one-button e2e and docs shipped; the code default is still `canvas`, production sets `RENDER_ENGINE=remotion`**
- [ ] 06.1-22-PLAN.md — (wave 9) [checkpoint] First live paid generation (rapid Illustrated + Presenter) and operator-approved production deploy (VID-02, VID-06, VID-07) — **deployed; no `06.1-LIVE-RUN.md`, and no record of a paid Presenter video**

### Phase 7: Live Publishing
**Goal**: Approved masters can be published to YouTube, TikTok, Instagram and Facebook on authorized accounts, safely and with receipts.
**Depends on**: Phase 6
**Requirements**: PUB-01, PUB-02, PUB-03, PUB-04, PUB-05, PUB-06
**Success Criteria** (what must be TRUE):
  1. An admin connects YouTube, TikTok and Meta accounts via an in-app OAuth flow with minimal scopes, without pasting refresh tokens
  2. YouTube uploads go unlisted first and cannot be flipped public until the claim status is checked through official interfaces
  3. No platform publish occurs without an explicit per-operation approval, recorded with the receipt
  4. TikTok supports draft/inbox and audited direct publish and enforces >60.0 s for Creator Rewards posts; Instagram and Facebook Reels show processing status until finished or failed
  5. Each publishing adapter is live-verified on an authorized test account with draft and publication receipts captured
**Early UI groundwork (quick 261220-emb, 2026-12-20)**: `PublishCheckpointDialog` (per-operation approval UI) and `PlatformScopeCards` (scope and connection status UI; since 2026-12-24 part of `PlatformPublishCards`). OAuth flows, the claim check and live adapter verification are still open. The Zernio transport (quick 261220-i8z) is an alternative path to PUB-05 and also needs live verification.
**Plans**: TBD
**UI hint**: yes

### Phase 8: Analytics, Feedback Loop & Production Runtime
**Goal**: Published posts feed measured results back into the studio under human control, and the deployment runs a lean production image.
**Depends on**: Phase 7
**Requirements**: ANLY-01, ANLY-02, ANLY-03, ANLY-04, ANLY-05, OPS-01, OPS-04
**Success Criteria** (what must be TRUE):
  1. Per-post metrics from YouTube Analytics, TikTok and Meta Insights are collected with reach and views stored independently
  2. A T+48h snapshot is scheduled automatically from each publish receipt and retries on failure
  3. Feedback analysis is reviewable before applying, keeps history and applies idempotently; automatic application is off by default (`AUTO_APPLY_FEEDBACK=false`)
  4. The UI clearly distinguishes real telemetry from example/seeded telemetry
  5. The runtime image runs a compiled server bundle on plain `node` with production dependencies only, and the served logo is downscaled with source-resolution media out of regular git history
**Early UI groundwork (quick 261220-emb, 2026-12-20)**: `Stage5TelemetryChart` (48 h trend), `Stage5FeedbackDiff` (review before apply) and `PlaybookMemoryPanel` (learned hooks and templates, with undo). The collectors, the T+48h scheduler, real-vs-seeded labelling and the runtime image are still open. The deploy separation (quick 261220-jdm) is groundwork for OPS-01.
**Plans**: TBD
**UI hint**: yes

## Progress

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Observability, Acceptance Harness & Housekeeping | 8/8 | Complete    | 2026-12-17 |
| 2. Transactional Storage | 15/15 | Complete    | 2026-12-17 |
| 3. Identity, Secrets & Access Control | 20/20 | Complete    | 2026-12-17 |
| 4. Durable Jobs & Artifact Provenance | 22/22 | Complete    | 2026-12-18 |
| 5. Editorial Integrity & Measured File QA | 20/20 | Complete    | 2026-12-19 |
| 6. Shared Beta Exit - Live Episodes & Accessibility | 11/17 | In Progress|  |
| 06.1. One-Action Video | 15/22 | Deployed; scope gaps noted above |  |
| 7. Live Publishing | 0/TBD | Not started | - |
| 8. Analytics, Feedback Loop & Production Runtime | 0/TBD | Not started | - |
