# Requirements: Mustangmation Studio

**Defined:** 2026-12-16
**Core Value:** An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work.

**Source:** `DEVELOPMENT_CHECKLIST.md` (open items, R1–R13, Milestones A–C), `BETA_READINESS.md` (shared beta gates), `HANDOFF.md` §4–6. Shipped work is listed under Validated in `PROJECT.md` and is not repeated here.

## v1 Requirements

### Observability & Error Handling

- [x] **OBS-01**: Every non-2xx API and MCP error response includes a correlation ID that the editor can see in the UI
- [x] **OBS-02**: The server writes structured JSON log lines (timestamp, level, correlation ID, route/tool, user, duration) with credentials and tokens redacted
- [x] **OBS-03**: An operator can find the full server-side error detail for a correlation ID in the logs
- [x] **OBS-04**: Provider calls log provider, model, task ID, category and latency so usage and failures are traceable

### Automated Acceptance

- [x] **TEST-01**: A Playwright test signs in, opens Topic 013, renders the master, reloads, and asserts the six file checks are visible and passing
- [x] **TEST-02**: The Playwright acceptance test runs in CI on every pull request alongside lint, test, build and render
- [x] **TEST-03**: A Playwright test confirms a failing input (unset manual approval or invalid render) shows a clear failure message in the UI

### Identity & Sessions

- [x] **AUTH-01**: Admin can create named editor and admin accounts with individually hashed passwords
- [x] **AUTH-02**: The deployment refuses to start with the default `admin/admin` credentials outside local development
- [x] **AUTH-03**: Sessions persist across server restarts and expire after a configured idle and absolute lifetime
- [x] **AUTH-04**: Admin can revoke a user's sessions and disable an account, effective on the next request
- [x] **AUTH-05**: Editors cannot access Admin settings, credential reveal, or publishing configuration (role-enforced on the server)
- [x] **AUTH-06**: Credential saves, removals and reveals are recorded in an append-only audit trail with user, time and credential name (never the value)
- [x] **AUTH-07**: An admin who loses access can recover it through a documented local CLI reset path

### Secrets & Backups

- [x] **SEC-01**: In production, the server refuses to start unless `STUDIO_SETTINGS_KEY` is supplied from outside the data volume
- [x] **SEC-02**: Admin can rotate the settings encryption key, re-encrypting every stored credential without loss
- [x] **SEC-03**: A documented backup and restore procedure for data, settings and key is tested end to end (restore into a clean volume reproduces the workspace and credentials)
- [x] **SEC-04**: No browser, MCP, static asset, log or export path returns a credential value or another user's private data (covered by tests)

### Transactional Storage

- [x] **DATA-01**: Topics, runs, render artifacts, publish receipts, telemetry and feedback are stored in a relational database (SQLite or PostgreSQL, chosen in planning) with row-level transactional updates
- [x] **DATA-02**: On first start, an existing `workspace.json` (including older-format workspaces and backups) migrates to the database without data loss, and the original file is preserved
- [x] **DATA-03**: Two editors and an MCP client writing at the same time never lose each other's updates (concurrency tests)
- [x] **DATA-04**: Retrying a write with the same idempotency key does not duplicate records
- [x] **DATA-05**: Workspace export and import still work against the database and round-trip losslessly
- [x] **DATA-06**: OAuth tokens and credentials stored in the database are encrypted at rest (AES-256-GCM)

### Durable Jobs

- [x] **JOB-01**: Renders, scene clips and TTS run as durable jobs with an ID, status and progress that the UI and MCP can poll
- [x] **JOB-02**: The editor can cancel a running job and the partial artifact is discarded
- [x] **JOB-03**: Jobs in progress at a server restart resume or fail cleanly and never leave orphaned locks
- [x] **JOB-04**: A duplicate submission for the same inputs returns the existing job instead of making a second paid provider call
- [x] **JOB-05**: Failed jobs retry with bounded backoff where the failure is retryable, and stop with an actionable message where it is not
- [x] **JOB-06**: Render timeouts and concurrent render requests are handled under load without crashing the server (load test)
- [x] **JOB-07**: Retention policies delete expired drafts and failed artifacts on a schedule

### Provenance & Invalidation

- [x] **PROV-01**: Each master records the storyboard, voiceover and caption revisions that produced it
- [x] **PROV-02**: Editing scene voiceover text invalidates the saved voiceover, and the renderer refuses stale narration
- [x] **PROV-03**: Upstream edits invalidate only the approvals that depend on the changed artifact, and the UI shows what needs re-approval

### Editorial Integrity

- [x] **EDIT-01**: Stage 2 research returns source citations for each stat, and the editor can view them
- [x] **EDIT-02**: The Stage 5 prompt and the critic flag absolute or over-precise claims (for example "exactly" applied to an approximation) before publishing
- [x] ~~**EDIT-03**: An editor must sign off on research and claims before the publish action is enabled~~ Withdrawn 2026-12-24 (quick 261224-eoe). Publishing needs a current video that passes its measured file checks.

### File QA & Render Parity

- [x] **QA-01**: The file QA measures integrated loudness on the actual master and reports pass/fail against the −14 LUFS target tolerance
- [x] **QA-02**: The file QA verifies the first spoken word starts at or before 0.33 s and the first proof figure appears before 5.0 s on the actual file
- [x] **QA-03**: The file QA verifies text and key visuals stay within safe zones (x 90–990, y 270–1250; captions y 950–1250)
- [x] **QA-04**: Captions are aligned to the narration at word level, and the editor can correct word timings
- [x] **QA-05**: Headless masters and the browser preview render with the bundled brand fonts (JetBrains Mono, Bricolage Grotesque, DM Sans)

### Live Episode Acceptance

- [ ] **EPIS-01**: Workspace import/export and a newly created topic complete end to end with a live Gemini key, including a Gemini voiceover verified by browser playback, the saved WAV and the rendered master
- [ ] **EPIS-02**: One new rapid episode and one new cross-post episode are produced from blank topics with live providers, with cited research, editorial sign-off, caption review and measured QA passing
- [ ] **EPIS-03**: The prototype acceptance run passes on a second machine from a fresh clone using only the README/runbook
- [ ] **EPIS-04**: A custom host bind mount works with the target deployment UID
- [ ] **EPIS-05**: Every enabled provider adapter is exercised through one failure and a successful retry

### Accessibility & Usability

- [ ] **A11Y-01**: Critical paths (sign-in, topic selection, script, storyboard, render, publish) are completable by keyboard only with visible focus and focus restoration
- [ ] **A11Y-02**: Critical paths pass a screen-reader review (labels, live regions for job progress and errors)
- [ ] **A11Y-03**: A 3–5 editor usability run is conducted and its findings are recorded with completion rate and time per task

### One-Action Video

- [ ] **VID-01**: One voiceover take with word-level timings is the only clock: scene start and end times, caption pages and the master length are derived from it, and no narration is taken from generated video
- [ ] **VID-02**: The picture is one continuous pass with its sound removed, either Illustrated (a whole-video model prompted with narration-derived shot times) or Presenter (narration audio plus one 9:16 image); when no connected model covers the narration in one pass, the page says so and offers the alternatives, and clips are never joined
- [ ] **VID-03**: Admin offers one-pass video only; a saved `omni`, `runway`, `veo` or `studio` setting becomes `one-pass` on load, and existing scene-clip files and versions stay listed and downloadable
- [ ] **VID-04**: One Remotion composition, driven by Zod-validated storyboard data, draws the picture, captions, stat graphics, hook title and brand mark, and is the same code in the in-app preview and the server render; the render browser reads only assets the server hands it over loopback, composition props carry no URLs, web security stays on, caches and concurrency are capped, and CI and the Docker image include Chrome Headless Shell with the bundle built once per release
- [ ] **VID-05**: Burned captions are paged by code: 5 to 7 words a page (a final page may be shorter), at most 2 lines, never ending a page on the first word of a sentence, inside x 90-990 and y 950-1250, sized after the brand fonts load; unit tests cover real scripts including Topic 016
- [ ] **VID-06**: The Remotion master is 1080x1920, 30 fps, H.264 yuv420p with AAC at 5.0 Mbps or more, and passes the same eleven file checks as the canvas renderer on the 30 s and 65 s fixtures; the canvas renderer remains selectable
- [ ] **VID-07**: One "Generate video" action shows the total estimated cost, takes one confirmation, and runs narration, picture and render as chained durable jobs; a failed step is retried alone and a paid call is never repeated
- [ ] **VID-08**: Stage 3 and Stage 4 show a free, scrubbable preview with safe-zone and caption-band overlays as soon as narration exists

### Publishing

- [ ] **PUB-01**: An admin can connect YouTube, TikTok and Meta accounts through an in-app OAuth authorization flow requesting minimal scopes, without pasting refresh tokens
- [ ] **PUB-02**: YouTube uploads always go unlisted first, and the claim status is checked through official interfaces before a public flip is allowed
- [ ] **PUB-03**: Publishing to any platform requires an explicit per-operation approval by an authorized user, recorded with the receipt
- [ ] **PUB-04**: TikTok supports draft/inbox upload and audited direct publish, and enforces >60.0 s for Creator Rewards–targeted posts
- [ ] **PUB-05**: Instagram and Facebook Reels show processing status until finished or failed
- [ ] **PUB-06**: Each existing publishing adapter is live-verified on an authorized test account, with the draft and publication receipts captured

### Analytics & Feedback

- [ ] **ANLY-01**: Collectors fetch per-post metrics from YouTube Analytics, TikTok and Meta Insights, storing reach and views independently
- [ ] **ANLY-02**: A T+48h snapshot is scheduled automatically from each publish receipt, with retries on failure
- [ ] **ANLY-03**: Feedback analysis is reviewable before it is applied, keeps history, and applies idempotently
- [ ] **ANLY-04**: Automatic feedback application is off by default (`AUTO_APPLY_FEEDBACK=false`) and requires explicit opt-in
- [ ] **ANLY-05**: The UI distinguishes real telemetry from example/seeded telemetry

### Runtime & Housekeeping

- [ ] **OPS-01**: The runtime image runs a compiled server bundle on plain `node` with production dependencies only (R9)
- [x] **OPS-02**: Request body and upload size limits are enforced and documented for every route
- [x] **OPS-03**: The repo has a single lockfile (npm) (R8)
- [ ] **OPS-04**: The served brand logo is downscaled, and source-resolution media moves out of regular git history (R10)
- [x] **OPS-05**: HANDOFF.md, DEVELOPMENT_CHECKLIST.md and APPLICATION_ARCHITECTURE.md reflect shipped state, including commit 29c2bb0 (R12)

## v2 Requirements

Deferred. Tracked but not in the current roadmap.

### Outbound MCP Client (HANDOFF P2.5)

- **MCPC-01**: Studio connects to configured external MCP servers for grounded Stage 2 research with citations
- **MCPC-02**: Studio syncs topic status and publish receipts to an editorial calendar MCP server (Notion, Airtable or Sheets)
- **MCPC-03**: Outbound MCP calls respect tool permission allow-lists, trust boundaries and cancellation

### Scheduler Autonomy

- **AUTO-01**: A daily scheduler pulls the next topic and runs Stages 2 → 4 unattended up to a human approval gate

### Licensing

- **LIC-01**: The collective records a license decision and adds a LICENSE file

## Out of Scope

| Feature | Reason |
|---------|--------|
| Cloud clips (Runway/Veo) in the master assembly | Master stays on deterministic local templates. Clips remain reviewable assets. Runway credits are 0. |
| Public self-serve sign-up | Invited editors only (internal collective studio) |
| Publishing without human approval | Playbook requires explicit approval and the YouTube claim check |
| Licensed or claimable music | Any claim zeroes YouTube Shorts >60 s revenue |
| GitHub branch protection | Blocked on the free plan for private repos. Merge only after CI is green. |
| Mobile-first editing | Desktop studio. Mobile validated only for sign-in and Admin. |

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| OBS-01 | Phase 1 | Complete |
| OBS-02 | Phase 1 | Complete |
| OBS-03 | Phase 1 | Complete |
| OBS-04 | Phase 1 | Complete |
| TEST-01 | Phase 1 | Complete |
| TEST-02 | Phase 1 | Complete |
| TEST-03 | Phase 1 | Complete |
| AUTH-01 | Phase 3 | Complete |
| AUTH-02 | Phase 3 | Complete |
| AUTH-03 | Phase 3 | Complete |
| AUTH-04 | Phase 3 | Complete |
| AUTH-05 | Phase 3 | Complete |
| AUTH-06 | Phase 3 | Complete |
| AUTH-07 | Phase 3 | Complete |
| SEC-01 | Phase 3 | Complete |
| SEC-02 | Phase 3 | Complete |
| SEC-03 | Phase 3 | Complete |
| SEC-04 | Phase 3 | Complete |
| DATA-01 | Phase 2 | Complete |
| DATA-02 | Phase 2 | Complete |
| DATA-03 | Phase 2 | Complete |
| DATA-04 | Phase 2 | Complete |
| DATA-05 | Phase 2 | Complete |
| DATA-06 | Phase 2 | Complete |
| JOB-01 | Phase 4 | Complete |
| JOB-02 | Phase 4 | Complete |
| JOB-03 | Phase 4 | Complete |
| JOB-04 | Phase 4 | Complete |
| JOB-05 | Phase 4 | Complete |
| JOB-06 | Phase 4 | Complete |
| JOB-07 | Phase 4 | Complete |
| PROV-01 | Phase 4 | Complete |
| PROV-02 | Phase 4 | Complete |
| PROV-03 | Phase 4 | Complete |
| EDIT-01 | Phase 5 | Complete |
| EDIT-02 | Phase 5 | Complete |
| EDIT-03 | Phase 5 | Complete |
| QA-01 | Phase 5 | Complete |
| QA-02 | Phase 5 | Complete |
| QA-03 | Phase 5 | Complete |
| QA-04 | Phase 5 | Complete |
| QA-05 | Phase 5 | Complete |
| EPIS-01 | Phase 6 | Pending |
| EPIS-02 | Phase 6 | Pending |
| EPIS-03 | Phase 6 | Pending |
| EPIS-04 | Phase 6 | Pending |
| EPIS-05 | Phase 6 | Pending |
| A11Y-01 | Phase 6 | Pending |
| A11Y-02 | Phase 6 | Pending |
| A11Y-03 | Phase 6 | Pending |
| VID-01 | Phase 6.1 | Pending |
| VID-02 | Phase 6.1 | Pending |
| VID-03 | Phase 6.1 | Pending |
| VID-04 | Phase 6.1 | Pending |
| VID-05 | Phase 6.1 | Pending |
| VID-06 | Phase 6.1 | Pending |
| VID-07 | Phase 6.1 | Pending |
| VID-08 | Phase 6.1 | Pending |
| PUB-01 | Phase 7 | Pending |
| PUB-02 | Phase 7 | Pending |
| PUB-03 | Phase 7 | Pending |
| PUB-04 | Phase 7 | Pending |
| PUB-05 | Phase 7 | Pending |
| PUB-06 | Phase 7 | Pending |
| ANLY-01 | Phase 8 | Pending |
| ANLY-02 | Phase 8 | Pending |
| ANLY-03 | Phase 8 | Pending |
| ANLY-04 | Phase 8 | Pending |
| ANLY-05 | Phase 8 | Pending |
| OPS-01 | Phase 8 | Pending |
| OPS-02 | Phase 1 | Complete |
| OPS-03 | Phase 1 | Complete |
| OPS-04 | Phase 8 | Pending |
| OPS-05 | Phase 1 | Complete |

**Coverage:**
- v1 requirements: 74 total
- Mapped to phases: 74
- Unmapped: 0 ✓

---
*Requirements defined: 2026-12-16*
*Last updated: 2026-12-25 after adding Phase 6.1 (One-Action Video)*
