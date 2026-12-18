---
phase: 04-durable-jobs-artifact-provenance
part: 1 of 3 (durable job core, migration, locks)
fixed_at: 2026-12-18T15:05:36Z
review_path: .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW-part1-jobs.md
iteration: 1
findings_in_scope: 10
fixed: 10
skipped: 0
status: all_fixed
---

# Phase 4: Code Review Fix Report (Part 1: durable job core)

**Fixed at:** 2026-12-18T15:05:36Z
**Source review:** .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW-part1-jobs.md
**Iteration:** 1
**Scope:** critical_warning (CR-01, WR-01..WR-09)

**Summary:**
- Findings in scope: 10
- Fixed: 10
- Skipped: 0

**Gates (run from the repo root after the last commit):**

| Gate | Result |
|------|--------|
| `npm run lint` | green |
| `npm test` | 832 / 832 pass (baseline 810; 22 new tests) |
| `npm run build` | green |
| `npm run test:render` | 15 / 15 pass, including the restart (JOB-03) and load (JOB-06) integration tests |

No live provider calls were made. Every test uses the existing fakes and fixtures against host PostgreSQL 17 scratch databases (`server/db/testDb.ts`). Each regression test was also run against the pre-fix code to confirm it failed there.

**Cross-part duplicates fixed here, including the server side:** P1 WR-02 = P2 WR-04, P1 WR-03 = P2 WR-06, P1 WR-08 = P2 WR-05. Part 2 can mark these as already fixed.

## Fixed Issues

### CR-01: Lease recovery ran once at boot and only on expired leases

**Status:** fixed: requires human verification (lifecycle logic)
**Commit:** d1f80a5
**Files modified:** `server/jobs/runtime.ts`, `server/jobs/recovery.ts`, `server/jobs/repository.ts`, `server/jobs/config.ts`, `.env.example`, `server/jobs/restart.integration.ts`, `server/jobs/runtime.test.ts`, `server/jobs/repository.test.ts`, `server/jobs/config.test.ts`
**Applied fix:**
- Each worker now runs a periodic expired-lease sweep. It reuses `recoverJobs`, which is advisory-locked and fenced on `locked_until < now()`. The interval is `JOB_RECOVERY_INTERVAL_SECONDS`, default 10 s.
- The sweep skips jobs this instance is still running, so it never touches a live lease.
- A running row whose lease has lapsed no longer holds a per-kind concurrency slot.
- The restart test now starts the next process before the SIGKILL instead of waiting for the lease to lapse. It asserts that the dead lease is released within lease + sweep + 4 s.

### WR-01: A job requeued while a cancel was pending was never claimed again

**Status:** fixed
**Commit:** df5cdc7
**Files modified:** `server/jobs/recovery.ts`, `server/jobs/runtime.ts`, `server/jobs/repository.ts`, plus tests in `recovery.test.ts`, `runtime.test.ts`, `repository.test.ts`
**Applied fix:**
- Shutdown settlement and recovery now apply a pending cancel before the restart rules. They ask the provider to stop any accepted task, outside the recovery transaction.
- `requeueJob` turns a cancel-requested row into `cancelled` in SQL, which closes the race.
- Recovery also finishes queued rows that were already stranded with a cancel request.

### WR-02: Handlers re-derived inputs and paid routing at run time (= P2 WR-04)

**Status:** fixed: requires human verification (input-equivalence logic)
**Commit:** e2b363d
**Files modified:** `server/jobs/handlers/tts.ts`, `server/jobs/handlers/render.ts`, `server/headlessRenderer.ts`, `server/pipelineService.ts`, `server/provenance/chain.ts`, `server/provenance/adoption.ts`, plus tests in `ttsHandler.test.ts`, `handlers/render.integration.ts`, `provenance/chain.test.ts`
**Applied fix:**
- **TTS:** `run()` recomputes the job fingerprint and refuses with `NARRATION_STALE` before any provider call if it changed. The frozen provider is passed to `runStage4TtsSynthesis`, which now accepts a `provider` override.
- **Render:** `prepare()` freezes the voiceover and caption routing and the awaited voiceover. `run()` recomputes the fingerprint and checks that the awaited voiceover is the active one; on any difference it refuses with `RUN_CHANGED`. It renders with the frozen routing, which is passed into `renderHeadlessMaster`. Jobs queued before this change have no frozen routing and fall back to the old behaviour.
- **P2 WR-04:** `currentMasterInputs` and legacy adoption now use the routed voiceover provider, not the previous master's provider.

### WR-03: Spend was persisted lazily, so a crash after the render's paid narration reran it (= P2 WR-06)

**Status:** fixed
**Commit:** a75df5a
**Files modified:** `server/idempotencySpend.ts`, `server/jobs/runtime.ts`, `server/headlessRenderer.ts`, `server/jobs/handlers/render.ts`, plus tests in `runtime.test.ts`, `recovery.test.ts`
**Applied fix:**
- `SpendState.onSpent` fires once, on the first `markIdempotencySpent()`, and the runtime writes `spent_at` immediately. The write is shared and can be retried.
- The renderer awaits `markSpent` after the paid narration and caption calls. Its inline TTS uses `purpose: 'job'`, so Gemini SDK retries no longer stack on top of job retries.
- `settleForShutdown` takes the in-memory spend state into account, including in the grace-expired branch.
- `render.recover` reruns a paid render only from `queued`, or from `narration` when the voice is free (`params.paidVoice === false`).

### WR-04: A claim in flight during shutdown started jobs after stop()

**Status:** fixed
**Commit:** 46b0916
**Files modified:** `server/jobs/runtime.ts`, `server/jobs/repository.ts`, `server/jobs/runtime.test.ts`
**Applied fix:**
- `tick()` checks `stopped` after `claimJobs` returns. If it is set, it requeues the claimed jobs with `undoClaim`, so the attempt count is restored.
- `stop()` waits for in-flight ticks, bounded by the grace period, before it releases anything.

### WR-05: Retrying a failed paid job skipped the cost confirmation and the audit

**Status:** fixed
**Commit:** 320b6f1
**Files modified:** `server/jobs/service.ts`, `server/jobs/service.test.ts`, `src/components/JobsTray.tsx`
**Applied fix:**
- `confirmPaid` and the `job.retried` audit row are now required for any paid retry that submits again in any of these cases:
  - the job was interrupted;
  - `spent_at` is set;
  - it has a provider task id that will not be resumed.
- The Jobs tray now opens the cost confirmation when the server returns `JOB_RETRY_CONFIRM_REQUIRED`. Before, it only did this for interrupted jobs.

### WR-06: "Voiceover, then render" queued the paid TTS before validating the render

**Status:** fixed
**Commit:** cb692e4
**Files modified:** `server/jobs/service.ts`, `server/jobs/service.test.ts`
**Applied fix:** The chained render is prepared, and so validated, before the TTS job is enqueued, using the pending-voiceover fingerprint, which is already known. It is prepared again against the current voiceover only when the TTS job deduplicates onto a succeeded job.

### WR-07: Deduplicating onto a superseded voiceover or clip reported success without making it current

**Status:** fixed
**Commit:** 03ae109
**Files modified:** `server/jobs/handlers/tts.ts`, `server/jobs/handlers/sceneClip.ts`, `server/jobs/ttsHandler.test.ts`, `server/jobs/sceneClipHandler.test.ts`
**Applied fix:**
- **Voiceover reuse on a superseded take:** it now records the take on the run and activates it.
- **Clip reuse on a superseded take:** it now activates the version and rewrites the `.clips` metadata.
- Neither path calls the provider. If reactivation fails, the submission runs as a new job.
- Masters still accept superseded versions for reuse, as the review allows.

### WR-08: A timeout on the paid Runway submit was treated as pre-spend and retryable (= P2 WR-05)

**Status:** fixed
**Commit:** ea5671a
**Files modified:** `server/providerClient.ts`, `server/jobs/handlers/sceneClip.ts`, `server/providerFetch.test.ts`, `server/jobs/sceneClipHandler.test.ts`
**Applied fix:**
- `providerFetch` now separates three kinds of failure:
  - connect-phase failures (DNS, refused connection, TLS handshake) are still `unreachable` and retryable;
  - timeouts are `timed_out`;
  - resets after the request was sent are non-retryable.
- For requests flagged `paid`, a timeout, reset or cancel after sending calls `markIdempotencySpent()` and throws a non-retryable error with `possiblyAccepted`. These requests are the Runway `text_to_video` POST, ElevenLabs TTS and speech-to-text, and Deepgram listen.
- The scene clip submit also awaits `ctx.markSpent()`, so any retry requires `confirmPaid`.
- `providerFetch` gained a `timeoutMs` option, default 90 s.

### WR-09: Recovery reran without limit, so a job that crashed the process crash-looped the studio

**Status:** fixed
**Commit:** 1687f9c
**Files modified:** `server/db/migrations/0006_job_recovery_count.sql` (new), `server/jobs/recovery.ts`, `server/jobs/repository.ts`, `server/jobs/runtime.ts`, `server/jobs/config.ts`, `server.ts`, `.env.example`, `HANDOFF.md`, `server/db/migrate.test.ts`, `server/jobs/config.test.ts`, `server/jobs/recovery.test.ts`, `server/jobs/views.test.ts`
**Applied fix:**
- The new additive migration 0006 adds `studio.jobs.recovery_count integer not null default 0`. Migration 0005 is unchanged.
- Recovery increments the count each time it restarts a job whose instance died.
- When the count reaches `JOB_MAX_RECOVERIES` (default 2, clamp 0..10), the next death fails the job with `RECOVERY_LIMIT`. The message reads: "The studio stopped N times while this job was running, so it was not restarted again. Check the server log before retrying it."
- Graceful SIGTERM requeues are not counted, because they do not indicate a crash.
- HANDOFF's Phase 4 rollout step now mentions 0006.

## Notes for later parts and the human reviewer

- **New files:** `server/db/migrations/0006_job_recovery_count.sql`. Running `npm run db:migrate` as the owner role applies it. Existing table-level grants cover the new column.
- **New environment variables,** both documented in `.env.example`:
  - `JOB_RECOVERY_INTERVAL_SECONDS` (default 10)
  - `JOB_MAX_RECOVERIES` (default 2)
- **Client change:** `src/components/JobsTray.tsx` is a small client change made because of the WR-05 server change. Part 3 owns the rest of the client.
- **Paid-request scope:** the LLM chat POSTs in `providerClient.ts` (script generation) are not flagged `paid`. They are outside the job paths, and Part 2 WR-05 names only Runway and ElevenLabs. Flag them if the same rule should apply there.
- **Behaviour changes:**
  - An unpaid `providerFetch` timeout is now `timed_out` with status 504. Before, it was `unreachable` with 502. Both are retryable.
  - A paid render left in `narration` when the process dies is now interrupted, not rerun, unless its voice is free.

---

_Fixed: 2026-12-18T15:05:36Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
