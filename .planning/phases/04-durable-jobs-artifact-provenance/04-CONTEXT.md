# Phase 4: Durable Jobs & Artifact Provenance - Context

**Gathered:** 2026-12-17
**Status:** Ready for planning

<domain>
## Phase Boundary

Long-running work becomes durable, observable jobs that survive restarts and never double-spend, and every artifact carries provenance so stale inputs can never reach a master. Requirements: JOB-01 through JOB-07 and PROV-01 through PROV-03.

In scope:
- Master renders (headless FFmpeg), TTS/voiceover synthesis (Gemini, ElevenLabs, flite) and scene clips (Runway, Veo) run as jobs in PostgreSQL. Each job has an ID, a status, progress and cancellation, and the UI and MCP can both see it.
- Restart recovery, duplicate suppression, bounded retries and a load test.
- Provenance records that tie each master to its storyboard, voiceover and caption revisions.
- An approval chain that runs storyboard → voiceover → master, with selective invalidation.
- A stale-narration refusal.
- A scheduled retention purge.

Out of scope, because other phases own it:
- Editorial claim review, citations and editorial sign-off before publish (Phase 5). Phase 5 plugs into the approval model built here.
- Measured file QA beyond the existing six checks (Phase 5).
- Publishing, analytics and the feedback loop (later phases).
- Spend caps and cost budgets. Phase 3 D-15 still holds: there are no caps, and every call is attributed.

</domain>

<decisions>
## Implementation Decisions

### Job engine & restarts
- **D-01: Jobs run inside the web process.** A worker loop in `mustangmation.service` claims jobs from a new PostgreSQL jobs table with `FOR UPDATE SKIP LOCKED`, as Phase 2 D-01 anticipated. No new service or unit is deployed. Keep the worker behind a clean module boundary (enqueue API, worker runner, job-kind handlers) so it can later be split into a separate process without redesign. Claims use a lease (`locked_until` plus a heartbeat), so a second instance or a restarted one never runs the same job twice.
- **D-02: Concurrency is limited per kind, and the limits are env-tunable.** Defaults are about 2 master renders, 4 TTS jobs and 4 clip pollers at once. Extra jobs wait in the queue and show their position. The defaults must be safe for kylo-ren, which also runs other services. The per-topic `activeRenders` and clip `locks` sets held in memory are replaced by database-backed guarantees.
- **D-03: After a restart, resume where it is safe, otherwise fail.**
  - Local work (FFmpeg render, flite TTS) is re-run from scratch automatically.
  - Paid work that already holds a provider task ID (a Runway or Veo clip) resumes polling that task and never resubmits.
  - Paid work that was mid-call with no task ID or result is marked failed with an actionable "interrupted, retry?" message. It is never resubmitted automatically, so nothing is paid for twice.
  - No orphaned locks or in-progress idempotency rows may survive recovery (JOB-03).
- **D-04: The browser learns about progress by polling.** While a job is active, the UI polls a job endpoint about every 2 s, only while the tab is visible, reusing the Phase 2 refresh pattern. MCP gets job tools (`get_job`, `cancel_job`, and a list call). Nothing needs to change in Apache. SSE is not used.

### Duplicates, retries, spend
- **D-05: Two submissions are the same job when their input fingerprints match.**
  - The fingerprint is a stable hash of: job kind, topic, and the exact inputs. Inputs include narration text for all scenes, voice, provider, model, storyboard revision, format, clip prompt and scene, and anything else that changes the output.
  - A submission whose fingerprint matches a queued or running job returns that job. If the matching job succeeded and its artifact is still on disk, the submission returns that result. This holds across users, tabs and MCP, and does not depend on client Idempotency-Keys (JOB-04).
  - If the earlier artifact has been purged or deleted, the submission runs as a new job.
  - The Phase 2 per-user Idempotency-Key middleware stays for request replay. The job fingerprint is what prevents a second paid call.
- **D-06: A deliberate fresh take needs an explicit "New take" action.** It is a separate control in the UI and `force: true` on MCP. It bypasses fingerprint dedup, shows the cost warning, and is recorded in the audit trail with the user. Repeated plain clicks still dedupe.
- **D-07: Paid calls auto-retry only before money is spent.**
  - Failures before the provider accepted the work are auto-retried: connection errors, 429, and 5xx on submit.
  - Once a provider has accepted or charged for the work (a task ID was issued or audio was returned), the job never auto-resubmits. It resumes polling or fails with an actionable message.
  - Local work retries within the same bounds.
- **D-08: Retries are bounded.**
  - Up to 3 attempts, with exponential backoff and jitter from about 5 s to 60 s and a total cap of about 2 minutes. Retry-After on a 429 is honoured. The bounds are env-tunable.
  - Non-retryable failures stop immediately with the existing classified, actionable message: quota exhausted (`no_quota`), auth rejected, model unavailable, validation, and stale input (D-15).
  - Reuse and extend `geminiPolicy` classification. `providerFetch` currently never retries, so it gains the same policy for the pre-spend phase only.

### Job visibility & cancel
- **D-09: Jobs are shown in two places.**
  - Inline: each Stage 4 control (TTS, render, scene clip) shows its own job's status and progress.
  - In a tray: a TopBar "Jobs" indicator opens a tray of active and recent jobs across all topics, with topic, kind, who started it, status, elapsed time and a cancel control.
  - The scene clip "Check clip status" button is replaced by automatic job polling.
- **D-10: Progress shows named steps, plus a percent where it can be measured.** For example, a render shows "Queued (2nd) → Narration → Captions → Encoding 64% → QA checks". The FFmpeg encode reports a real percent from its frame count, and provider-bound steps show elapsed time only. Status values are queued, running, succeeded, failed, cancelled and interrupted, or close equivalents.
- **D-11: Cancelling a paid job that the provider already accepted stops it and discards the result, with a warning that it is still billed.**
  - Ask the provider to cancel where its API supports it, stop polling, and mark the job cancelled.
  - Discard any partial or late result (JOB-02), and clean up temp and partial files.
  - The confirm dialog says the provider may still charge.
- **D-12: The person who started a job, or any admin, can cancel it.** An MCP token acts as its owner. Every cancel is audited, using the Phase 3 audit trail.

### Provenance, approvals, retention
- **D-13: Approvals form a chain: storyboard → voiceover → master.**
  - Each approval is an explicit record of who approved it, when, and which revision.
  - Editing narration text invalidates the voiceover and master approvals. A change that affects only captions or visuals invalidates only the master approval.
  - Invalidation is selective (PROV-03): only approvals that depend on the changed artifact are reset, and the UI shows what needs re-approval and why.
  - Phase 5's editorial sign-off must slot into this same model, so design it to be extensible.
  - Today's `stage3.verificationStatus` and `invalidateDownstreamApproval` behaviour is migrated into the new model, with no regressions for existing runs.
- **D-14: The voiceover is invalidated as a whole.** One fingerprint covers all scene narration plus voice and provider settings. Any change to scene narration makes the whole WAV stale, and re-synthesis redoes all scenes. This matches today's single-WAV pipeline and time-fit logic. Per-scene synthesis is deferred.
- **D-15: The renderer refuses stale narration, and the UI offers a one-click fix (PROV-02).**
  - A render job refuses when the saved voiceover's fingerprint no longer matches the current narration, with a message such as "Narration is out of date — scenes 2 and 5 changed".
  - The UI offers "Regenerate voiceover, then render" as one queued chain. Nothing paid happens without that click.
  - MCP gets the same structured refusal.
  - The check is enforced on the server for every render path. That includes the UI path, which currently sends `topicCode` and the storyboard and skips the `renderWorkspaceMaster` input check.
- **D-16: Previous versions are kept and pruned by policy.**
  - Masters, voiceovers and clips are written as versioned files, not overwritten in place.
  - Each version has a provenance record: kind, topic, fingerprint, storyboard, voiceover and caption revisions it was built from, job ID, the user who started it, provider and model, and timestamps (PROV-01).
  - The current version is marked active. Superseded versions are pruned by retention, and published masters are never pruned.
- **D-17: Retention is enforced by a daily purge (JOB-07).**
  - Failed and QA-failed artifacts, and cancelled partial files, are deleted after 7 days.
  - Superseded artifacts are deleted after 30 days: non-active, unpublished masters, voiceovers and clips.
  - Job records are deleted after 90 days.
  - Active and published artifacts are never purged.
  - All periods are env-tunable. The purge runs daily, is logged and audited, and is safe with several instances: use an advisory lock, following the backup scheduler pattern.
- **D-18: Any editor may approve, and the approval is recorded.** This matches Phase 3: editors do all production work and can publish. Each approval records who, when and which revision, and is audited. Self-approval is allowed.

### Claude's Discretion
- **Job tables:** schema details, the status enum, step and progress encoding, and lease and heartbeat intervals. This needs a new forward-only migration, `0005_*`, with app-role grants that follow `provision.sql` and the least-privilege model.
- **API shape:** whether existing synchronous endpoints such as `POST /api/media/render-headless`, `/api/pipeline/tts` and scene clips become submit-and-return-job (202 with a job) or keep a compatibility wait mode. Existing callers and the Playwright and render tests must keep working, or be migrated in the same phase. MCP tools may offer `wait_seconds` so agents can block briefly and then receive a job ID.
- **Existing artifacts:** existing on-disk masters, WAVs and clips should be adopted on first start as version 1 with "legacy, provenance unknown" records. They must not be deleted or treated as stale silently.
- **Load test (JOB-06):** set the target from measured render cost on kylo-ren-class hardware, for example 10 concurrent submissions including deliberate timeouts with no crash, no leaked FFmpeg processes and no leaked temp directories. It must run in CI without paid providers, using flite and local templates.
- **Fingerprint:** the exact composition, and how storyboard and caption "revisions" are derived. Phase 2 has only a per-run `version`, so a content hash of the relevant fields may be needed instead.
- **Shutdown:** graceful shutdown on SIGTERM. Stop claiming, let short jobs finish within a bound, and mark the rest so recovery handles them.
- **Job routes:** route-policy entries for every new job route (editor access, with cancel restricted per D-12) and MCP_TOOL_ROLES entries for the new tools. Routing stays case-sensitive (Phase 3 fix).

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Scope and requirements
- `.planning/ROADMAP.md` §Phase 4: goal and the 5 success criteria
- `.planning/REQUIREMENTS.md`: JOB-01..JOB-07, PROV-01..PROV-03
- `.planning/PROJECT.md`: constraints (cost: no duplicate paid calls on retry; security invariants)

### Domain and security rules
- `HANDOFF.md` §5 Domain rules: durations, 1080×1920/30 fps/H.264/AAC, silence and speech timing, safe zones
- `HANDOFF.md` §6 Security invariants: no shell interpolation; `resolveConfinedPath`, `assertSafeTopicCode` and `assertSafeFilename` for all file I/O; secrets server-side only
- `HANDOFF.md` storage operations and the Phase 3 rollout runbook. Phase 4 adds migration 0005, and its rollout follows the Phase 3 rollout on kylo-ren.

### Prior decisions that constrain this phase
- `.planning/phases/02-transactional-storage/02-CONTEXT.md`: D-01 (PG; SKIP LOCKED for jobs), D-02 (least-privilege app role, migrations as owner), D-05..D-09 (per-item versions and conflict rules; MCP follows the same rules)
- `.planning/phases/03-identity-secrets-access-control/03-CONTEXT.md`: D-12..D-16 (roles, editors do all production work, no spend caps, attribution, MCP per-user tokens), and the audit trail and route policy

### Existing code to change or reuse
- `server/headlessRenderer.ts`: `renderWorkspaceMaster`, `renderHeadlessMaster`, `activeRenders`, the 180 s FFmpeg kill, and the `RENDER_INPUT_FIELDS` stale check
- `server/headlessAudio.ts`, `server/pipelineService.ts` (`runStage4TtsSynthesis`), and `server/pipelineRoutes.ts`: TTS, render and clip routes
- `server/sceneClips.ts`: Runway task submission and refresh polling, `.clips/scene-N.json`, and the in-memory `locks`
- `server/providerClient.ts` (`providerFetch`) and `server/geminiPolicy.ts`: retry policy and failure classification
- `server/idempotency.ts`, `server/idempotencySpend.ts` and `server/db/idempotency.ts`: per-user request replay and the spend marker
- `server/db/locks.ts`: advisory lock IDs. A new job or purge lock needs a new ID.
- `server/backupScheduler.ts`: the scheduled task and retention pattern to mirror for the purge
- `server/mediaEngine.ts` and `server/storage.ts`: artifact paths, naming and the `_master_failed_<uuid>` convention, plus `studio.render_artifacts`
- `server/mcpServer.ts`: `render_master_mp4`, `synthesize_voiceover`, clip tools, and `runIdempotentTool`
- `server/auth/routePolicy.ts`, `server/auth/audit.ts` and `MCP_TOOL_ROLES`: these must cover the new routes, tools and audited actions
- `src/utils/productionRun.ts` (`invalidateDownstreamApproval`), `src/App.tsx` (storyboard-edit rebuild of stage4), `src/types/pipeline.ts` and `src/types/media.ts`
- `src/components/Stage4VideoProducer.tsx`, `src/components/SceneClipControls.tsx` and `src/components/TopBar.tsx`: inline job status and the Jobs tray
- `.planning/phases/03-identity-secrets-access-control/03-UI-SPEC.md` and `DESIGN.md`: typography scale (12/14/20/32, weights 400/600) and component conventions for the tray

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `studio.idempotency_keys` with an owner fence and a heartbeat lease. This is the model for job leases, recovery and takeover.
- `markIdempotencySpent()`. This is the existing marker for "money has been spent", and D-07's pre-spend versus post-spend retry split follows it.
- `classifyGeminiFailure`. The retryable versus non-retryable classification, with actionable messages, is reused for job failure messages.
- `backupScheduler.ts`. A scheduled task under an advisory lock with retention pruning, which is the template for the daily purge.
- The Phase 2 visible-tab refresh loop and `studioRequest`. These are the basis for job polling.
- The Phase 3 audit trail (`onCommit` audit in the same transaction) and the route policy table, for cancels, approvals, new takes and purges.

### Established Patterns
- Forward-only SQL migrations. The runtime app role has no DDL. Tests run against real PostgreSQL scratch databases (`mustangmation_test_*`).
- Every non-2xx response carries a correlation ID, and logs are pino JSON with secrets scrubbed.
- All file I/O goes through confinement helpers, and FFmpeg runs without a shell.
- Run data is one JSONB `value` per run with a single `version`. Provenance needs content fingerprints, because no per-stage revisions exist.

### Integration Points
- The render, TTS and clip routes and MCP tools change from synchronous awaits to job submission.
- Stage 4 UI controls, plus a new TopBar Jobs indicator and tray.
- Approval UI on the storyboard (Stage 3), voiceover and master (Stage 4), with "needs re-approval" markers.
- Server boot: the worker loop starts, recovery runs, and the purge scheduler starts. Production boot guards from Phase 3 stay intact.

</code_context>

<specifics>
## Specific Ideas

- Example render progress line: "Queued (2nd) → Narration → Captions → Encoding 64% → QA checks".
- Example stale refusal: "Narration is out of date — scenes 2 and 5 changed", with a "Regenerate voiceover, then render" chain button.
- The cancel confirmation for an accepted paid job warns that the provider may still charge.
- "New take" is visibly distinct from a plain retry, shows a cost warning, and is audited.

</specifics>

<deferred>
## Deferred Ideas

- Per-scene voiceover synthesis and partial re-synthesis. This is deferred in favour of whole-voiceover invalidation (D-14) and should be revisited if paid-voice cost becomes material.
- A separate worker process or systemd unit. Deferred (D-01), but the module boundary keeps it possible.
- Server-Sent Events or WebSocket push for job progress. Deferred in favour of polling (D-04).
- Per-user or per-topic spend caps and cost estimates before submit. These remain deferred from Phase 3.
- A four-eyes approval rule, where the approver differs from the author. Not adopted (D-18).

</deferred>

---

*Phase: 04-durable-jobs-artifact-provenance*
*Context gathered: 2026-12-17*
