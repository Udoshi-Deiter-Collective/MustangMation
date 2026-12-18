---
phase: 04-durable-jobs-artifact-provenance
part: 1 of 3 (durable job core, migration, locks)
reviewed: 2026-12-18T09:26:50Z
depth: standard
files_reviewed: 21
files_reviewed_list:
  - deploy/postgres/provision.sql
  - scripts/db-provision-rehearsal.ts
  - server/db/locks.ts
  - server/db/migrate.ts
  - server/db/migrations/0005_jobs_provenance.sql
  - server/jobs/config.ts
  - server/jobs/errors.ts
  - server/jobs/handlers/index.ts
  - server/jobs/handlers/render.ts
  - server/jobs/handlers/sceneClip.ts
  - server/jobs/handlers/tts.ts
  - server/jobs/recovery.ts
  - server/jobs/repository.ts
  - server/jobs/retryPolicy.ts
  - server/jobs/routes.ts
  - server/jobs/runtime.ts
  - server/jobs/service.ts
  - server/jobs/types.ts
  - server/jobs/views.ts
  - server/testSupport/jobProcessFixture.ts
  - server/testSupport/studioProcess.ts
findings:
  critical: 1
  warning: 9
  info: 9
  total: 19
status: issues_found
---

# Phase 4: Code Review Report (Part 1: durable job core, migration, locks)

**Reviewed:** 2026-12-18T09:26:50Z
**Depth:** standard
**Files Reviewed:** 21
**Status:** issues_found

## Summary

The SQL layer is solid. All lease-holder writes are fenced on `locked_by = instanceId and state = 'running'`. Claims are serialized under `JOB_CLAIM_LOCK` with `FOR UPDATE SKIP LOCKED`. The partial unique index on active fingerprints gives a real database guarantee for D-05. Every query is parameterized, and the only `sql.unsafe` input is a constant. The new studio tables follow the least-privilege grant model, and approvals are append-only both by grant and by trigger. File I/O in the handlers goes through `assertSafeTopicCode`, `resolveArtifactFilePath` and `resolveConfinedPath`. User-facing error text is either curated or generic, so nothing leaks.

The weak points are the lifecycle edges: recovery, shutdown, cancellation and the gap between submit and run.

- **Recovery runs only once, at boot, and only on leases that have already expired.** The restart integration test waits for the lease to lapse before it restarts, which hides this. In production, a crash followed by a fast restart, or a failed DB write when recording an outcome, leaves jobs `running` forever.
- **A job that has a cancel request and is then requeued (by shutdown or recovery) can never be claimed again.**
- **Handlers re-read narration, voice and provider routing at run time** instead of using the values fingerprinted at submit. This can produce a duplicate paid voiceover. It also makes the restart rules rely on a `paid` flag that may not match the work that actually ran.
- **Several paths can spend money twice:**
  - spend is persisted lazily during a render's `narration` step;
  - `retry` asks for confirmation only on `interrupted` jobs;
  - a timeout on the paid Runway submit is treated as a pre-spend, retryable error.

## Critical Issues

### CR-01: Lease recovery runs once at boot and only on expired leases, so crashed or unrecorded jobs stay `running` indefinitely

**File:** `server/jobs/recovery.ts:39-64` (called only from `server.ts:84-87`); `server/jobs/runtime.ts:259-265`; `server/jobs/repository.ts:242`
**Issue:** `recoverJobs` is called only once, at boot, before `runtime.start()`, and `expiredLeases` selects only rows with `locked_until < now()`. Nothing calls recovery again. Three concrete failures follow:

1. **Fast crash-restart (JOB-03 violation).** Suppose the process is SIGKILLed or OOM-killed mid-render, and systemd restarts it within the 30 s lease (`JOB_LEASE_SECONDS` default). Boot recovery finds nothing, because the lease has not lapsed yet. The job stays `state='running'` with a dead `locked_by` until some later restart happens more than 30 s after a crash. `server/jobs/restart.integration.ts:58-59` explicitly waits for the lease to lapse before restarting ("Startup recovery only sees expired leases"), so the test hides this path.
2. **Outcome write failure.** If `completeJob`, `failJob` or `requeueJob` throws (a DB blip, or a pool timeout under load), `runtime.ts:263-264` logs "recovery will handle the lease". No recovery will run until the next restart.
3. **Knock-on blocking.**
   - `claimJobs` counts every `state='running'` row toward the global per-kind limit (`repository.ts:242`), so two stuck renders block all renders in the studio (render concurrency is 2).
   - The `serial_key` exclusion (`repository.ts:248`) wedges that topic's render, TTS or clip queue.
   - `enqueueJob` deduplicates every resubmission onto the stuck job (`repository.ts:113-116`).
   - `cancel` only sets `cancel_requested_at`. `cancelLocal` is a no-op on this instance, so the job never finishes.

This breaks the core value that a topic can always go from topic to MP4 without losing work, and the JOB-03 requirement that no orphaned locks survive recovery.
**Fix:** Run recovery periodically from the runtime, not just at boot. Make the claim count ignore dead leases.
```ts
// runtime.ts: inside start()
const recoveryTimer = setInterval(() => {
  void recoverJobs(sql, handlers, { leaseSeconds: config.leaseSeconds })
    .catch((err: unknown) => getLogger().warn({ err }, 'periodic job recovery failed'));
}, config.leaseSeconds * 1000);
recoveryTimer.unref();   // clear it in stop()

// repository.ts:242: count only live leases toward the per-kind limit
select count(*) as n from studio.jobs
 where state = 'running' and kind = ${opts.kind} and locked_until >= now()
```
`recoverJobs` already uses `pg_try_advisory_xact_lock`, so running it on several instances at once is safe. Add a restart test that restarts immediately after SIGKILL, without waiting for the lease to lapse.

## Warnings

### WR-01: A job requeued while a cancel is pending is never claimed again (stuck `queued`)

**File:** `server/jobs/repository.ts:247` (claim filter), `server/jobs/repository.ts:371-392` (`requeueJob`); callers `server/jobs/runtime.ts:104-112, 204-208, 305-311` and `server/jobs/recovery.ts:49-56`
**Issue:** `claimJobs` skips rows with `cancel_requested_at is not null`. `requeueJob` puts a row back to `queued` without checking or clearing `cancel_requested_at`. Concrete scenarios:
- A user cancels a running job, and SIGTERM arrives before the heartbeat notices. `abort` keeps the first reason, so the reason is `shutdown`, and `settleForShutdown` requeues the job.
- A user cancels a job on a crashed instance. Recovery then resumes or reruns it (`recovery.ts:53`).

In both cases the job sits in `queued` with `cancelRequested: true` forever. It keeps the active-fingerprint slot, so every resubmission deduplicates onto it. For a Runway clip, the provider task is never cancelled (D-11).
**Fix:** In `settleForShutdown` and `recoverJobs`, check cancellation before applying the restart rules:
```ts
if (row.cancelRequestedAt) {
  if (row.providerTaskId) await handler?.cancelProvider?.(row);
  await failJob(db, row.id, instanceIdOrNull,
    { code: 'CANCELLED', message: `Cancelled by ${row.cancelRequestedBy ?? 'a user'}.`, status: null, retryable: false, correlationId }, 'cancelled');
  return;
}
```
Or make `requeueJob` itself set `state = case when cancel_requested_at is not null then 'cancelled' else 'queued' end`, along with the matching `finished_at` and error columns.

### WR-02: Handlers re-derive inputs and paid routing at run time instead of using what was fingerprinted at submit

**File:** `server/jobs/handlers/tts.ts:142-150` (compare `prepare` at `:81-102`); `server/jobs/handlers/render.ts:136-145` (and the renderer's own `getProductionSettings()`); the restart rules depend on `job.paid` (`tts.ts:212-216`, `render.ts:128-130`, `recovery.ts:18-23`)
**Issue:** `prepare` fingerprints narration, voice settings and routing, and sets `paid` and `provider`. `run` then reloads the current narration and the current `settingsFor(current)` / admin routing. Three bugs follow:
- **Duplicate paid voiceover.** TTS job J1 is queued for narration A. The editor changes narration to B, sees "voiceover out of date" and clicks regenerate. J2 is created with fp(B), because J1 holds fp(A). J1 actually synthesizes B, and then J2 synthesizes B again: two paid calls for identical input, which D-05 forbids.
- **`paid` no longer matches the work.** An admin switches voiceover or captions routing from `studio` to a paid provider while a job is queued. The job keeps `paid=false`, but the paid call happens anyway. After a crash, `recover` returns `rerun` because `!job.paid`, and the paid call is made again (D-03).
- **Dedup and provenance mismatch.** For renders, `artifact_versions.fingerprint` is the submit-time `job.fingerprint`, but the revisions are computed at run time. `reuseSucceeded` can then hand a master built from state B to a later submission for state A.

**Fix:** Freeze the inputs in `params` at prepare time, recompute them at the start of `run`, and refuse before any provider call if they differ:
```ts
// tts prepare: params: { voice, durationSec, voiceoverFingerprint: fp, provider: settings.provider, model: settings.model }
// tts run, before setStep('synthesizing'):
if (voiceoverFingerprint(scenes, settings) !== job.params.voiceoverFingerprint) {
  throw jobError(409, 'NARRATION_STALE', 'The narration changed after this voiceover was queued.');
}
```
For renders, store `inputRevision` and the routing in `params`, compare them in `run`, and pass the frozen routing into `renderHeadlessMaster` rather than letting it re-read admin settings.

### WR-03: Spend is persisted lazily, so a crash after the render's paid narration call reruns it

**File:** `server/jobs/handlers/render.ts:128-130`; `server/jobs/runtime.ts:134-139, 234-249, 104-112, 305-311`
**Issue:** Inside a render, the paid voiceover call happens in step `narration`. `headlessRenderer.ts:194-195` calls `markIdempotencySpent()`, which only flips the in-memory `spend.spent`. `spent_at` reaches the DB on the next heartbeat (up to `heartbeatSeconds`, 5 s by default) or in `handleError`. Meanwhile `renderMasterAudio` (FFmpeg) is still running in step `narration`.
- If the process crashes in that window, recovery sees `paid && spentAt === null && step === 'narration'`. `render.recover` returns `rerun`, and the paid TTS is made again.
- The grace-expired branch of `stop()` (`runtime.ts:305-311`) calls `settleForShutdown` without persisting `r.spend` first, so it has the same blind spot.

**Fix:** Persist spend eagerly, and make the restart rules use the in-memory state when it is available:
```ts
// SpendState gains an optional callback the runtime supplies:
const spend: SpendState = { spent: false, onSpent: () => { void persistSpend(); } };
// markIdempotencySpent(): if (state && !state.spent) { state.spent = true; state.onSpent?.(); }

// stop(): before settleForShutdown
if (r.spend.spent) await markJobSpent(sql, r.job.id, instanceId).catch(() => undefined);
```
Also narrow `render.recover` so a paid render reruns only from `queued`: `job.spentAt === null && job.step === 'queued'`.

### WR-04: A claim in flight during shutdown starts jobs after `stop()` has taken its snapshot

**File:** `server/jobs/runtime.ts:83-87, 114, 292-297`
**Issue:** `tick()` may be waiting on `claimJobs` when SIGTERM arrives. `stop()` sets `stopped`, snapshots `runs` and aborts that snapshot. The claim then resolves and `startRun` launches the newly claimed jobs; `startRun` never checks `stopped`. These runs are never aborted or settled. They may start a paid call just before `process.exit(0)`, and they leave live leases behind, which then hit CR-01.
**Fix:** After `claimJobs` returns, check `stopped` and hand the jobs straight back:
```ts
const claimed = await claimJobs(...);
if (stopped) {
  for (const job of claimed) await requeueJob(sql, job.id, instanceId, { delayMs: 0, step: job.step });
  return;
}
```
Also have `stop()` await any in-flight `tick` promise before taking its `runs` snapshot.

### WR-05: Retrying a failed paid job skips the cost confirmation and the audit when money was already spent

**File:** `server/jobs/service.ts:187-200`
**Issue:** `needsConfirm` is true only for `state === 'interrupted'`. A `failed` paid job with `spent_at` set gets no confirmation, no `job.retried` audit row, and a second paid call. Examples: a TTS whose audio came back but whose save or `RUN_CHANGED` write failed (`tts.ts:152` marks it spent), or a Runway submit that returned an unusable task id (`sceneClip.ts:130-132`). D-06 and D-07 require a deliberate, warned and audited action before paying again.
**Fix:**
```ts
const needsConfirm = old.paid && old.providerTaskId === null
  && (old.state === 'interrupted' || old.spentAt !== null);
```

### WR-06: "Voiceover, then render" enqueues the paid TTS before validating the render

**File:** `server/jobs/service.ts:133-148`
**Issue:** `submit` enqueues the TTS job first and then calls the render `prepare`, which still runs `validateStoryboard` and `isStoryboardApproved` (`render.ts:71-73`). If the storyboard is not approved or not valid, the API returns 400. The paid TTS job is already queued and will run and charge, while the client is told the submission failed.
**Fix:** Run the render `prepare` before `enqueueWith(handler, job, ...)` for the TTS job. The `afterVoiceover` fingerprint is already known from `job.fingerprint`. Enqueue the render only after the TTS job has been created or deduplicated.

### WR-07: Deduplicating onto a superseded voiceover or clip reports success without making it current

**File:** `server/jobs/handlers/tts.ts:105-116`; `server/jobs/handlers/sceneClip.ts:98-108`; `server/jobs/handlers/render.ts:120-126`
**Issue:** `reuseSucceeded` accepts `status === 'superseded'`. Scenario: voice Kore produces v1; voice Puck produces v2, now active; the editor switches back to Kore and submits. The response is `deduplicated: 'succeeded'` with v1. But `stage4.tts*`, the active voiceover version and the clip metadata (`.clips/scene-N.json`) still point to v2. The next render then uses Puck, and narration-stale checks run against v2. The user is told they got Kore, but the master is built with Puck.
**Fix:** For `tts` and `scene_clip`, either accept only `status === 'active'` for reuse, or reactivate the superseded version on reuse (`activateVersion` plus `recordOnRun` / `writeClipMetadata`), which is free. Masters can keep accepting superseded versions for read-only download, but the UI should not present a superseded master as the current one.

### WR-08: A timeout on the paid Runway submit is classified as pre-spend and retryable, so the clip can be resubmitted and paid for twice

**File:** `server/jobs/handlers/sceneClip.ts:114-127` (relies on `providerFetch` in `server/providerClient.ts:335-342`)
**Issue:** `providerFetch` turns every fetch rejection, including its own 90 s `AbortSignal.timeout`, into `providerError(502, …, { category: 'unreachable', retryable: true })`. A POST to `text_to_video` that Runway accepted but answered slowly is retried by `decideRetry`, because `spend.spent` is still false. The retry submits a new task, so the clip is paid for twice. D-07 allows auto-retry only for "connection errors" before the provider accepted the work; a read timeout after the request was sent does not qualify.
**Fix:** In `submit`, treat a non-connect failure of the POST as possibly spent:
```ts
try { /* providerFetch POST */ }
catch (err) {
  if ((err as { category?: string }).category === 'unreachable' && !ctx.signal.aborted) {
    await ctx.markSpent();   // may have been accepted: never auto-resubmit
    throw providerError(502, 'Runway may have accepted this clip before the connection failed. Retry only if no clip appears.',
      { category: 'failed', retryable: false });
  }
  throw err;
}
```
A better fix is for `providerFetch` to tell connect-phase errors (ECONNREFUSED, ENOTFOUND) apart from post-send timeouts or resets. That belongs to the Part 2 reviewer. Note also that the Gemini SDK `retryOptions` (`providerClient.ts:48`) retries 5xx inside a single paid TTS call.

### WR-09: Recovery reruns without limit, so a job that crashes the process crash-loops the studio

**File:** `server/jobs/recovery.ts:49-56`; `server/jobs/repository.ts:263` (`attempt = attempt + 1`, no cap)
**Issue:** Recovery requeues local (`rerun`) jobs without checking `attempt` against `max_attempts`, and the claim increments `attempt` without limit. A render input that crashes the Node process, such as a native canvas fault or OOM on a pathological storyboard, is rerun on every boot. Each systemd restart then takes the studio down for every editor again.
**Fix:** In `recoverJobs` (and `settleForShutdown`), fail the job when `job.attempt >= job.maxAttempts`, with an actionable message such as "This job stopped the studio N times and was not restarted".

## Info

### IN-01: `completeJob` accepts a late result after a cancel was requested

**File:** `server/jobs/repository.ts:328-338`
**Issue:** If the handler finishes between `requestCancel` and the next heartbeat, the job is marked `succeeded` even though the user cancelled it. JOB-02 and D-11 say late results are discarded.
**Fix:** Add `and cancel_requested_at is null` to the fence, and on 0 rows let the runtime take the cancel path. Alternatively, decide explicitly to keep finished work and document that.

### IN-02: Specific stale-input and not-found messages are replaced with generic text

**File:** `server/jobs/retryPolicy.ts:50-52, 56-58`
**Issue:** A run-time `NARRATION_STALE` from `render.ts:77` ("Narration is out of date: scenes 2 and 5 changed") becomes the generic `staleMessage`, and `details.changedScenes` is dropped. D-15 asks for the scene-level message on every path. A 404 "No production run found" becomes "The job failed. Details are in the server log."
**Fix:** Keep `JobServiceError` messages, since they are authored server-side, and persist `details` (for example in `result` or a new `error_details` column).

### IN-03: `setProviderTask` ignores a failed fenced write, so the task id can be lost

**File:** `server/jobs/runtime.ts:169-173`
**Issue:** If `recordProviderTask` returns `false` because the lease was lost, the paid task id is never stored, and the handler keeps polling a job it no longer owns.
**Fix:** Throw `LeaseLostError` when the write returns false. Also consider writing `provider_task_id` with an id-only fence (`where id = $1 and provider_task_id is null`), so a paid task id is never dropped.

### IN-04: Retry-resume of a clip whose Runway task ended `FAILED` fails again immediately

**File:** `server/jobs/service.ts:193`
**Issue:** `resume` is chosen whenever `providerTaskId` is set. For a task Runway rejected, the retry polls the same failed task and fails at once, so the user's only way out is "New take".
**Fix:** Resume only when the earlier failure was a poll or download failure (for example, `errorCode` is not `PROVIDER_FAILED` with category `rejected`). Otherwise return a message pointing to New take.

### IN-05: The total retry cap counts run time, so long jobs are never retried

**File:** `server/jobs/retryPolicy.ts:91`; `server/jobs/config.ts:43`
**Issue:** `firstAttemptAt` is the claim time. A render that times out at 180 s (`TIMED_OUT`, marked retryable) is already past the 120 s cap, so it is never retried. The same holds for any `LOCAL_FAILED` render that ran longer than 2 minutes.
**Fix:** Measure the cap as the sum of backoff delays only, or document that the cap includes execution time.

### IN-06: Local FFmpeg renders report `providerAccepted: true`

**File:** `server/jobs/views.ts:414` (spend marker set by `headlessRenderer.ts:240`)
**Issue:** The runtime records `spent_at` for every finished master, including free local renders. `providerAccepted` then makes the UI show the "provider may still charge" cancel warning for jobs that cost nothing.
**Fix:** Derive `providerAccepted` from `record.paid && (providerTaskId !== null || spentAt !== null)`.

### IN-07: Topic validation is inconsistent across the handlers' `prepare` functions

**File:** `server/jobs/handlers/sceneClip.ts:76-79`; `server/jobs/handlers/tts.ts:91`
**Issue:**
- The clip handler derives `topicCode` from `formatTopicCode(topicId)`, while render and TTS use the stored `topic.topicCode`. If the two ever differ, clips land under a different directory and serial key.
- The clip handler does not check that the topic exists and is not deleted. When there is no run, any scene with an explicit prompt queues a paid clip.
- TTS does not call `assertSafeTopicCode`, so a bad code surfaces as a CHECK-constraint 500 instead of a 400.

**Fix:** Load the topic in the clip `prepare`, reject deleted or missing topics, use `assertSafeTopicCode(topic.topicCode)` everywhere, and require a run with that scene before queuing paid work.

### IN-08: The provision rehearsal cannot tell a revoked grant from the trigger

**File:** `scripts/db-provision-rehearsal.ts:134-136`; `server/db/migrations/0005_jobs_provenance.sql:116`
**Issue:** `append_only_guard` raises SQLSTATE `42501`, the same code as a privilege error. If the `revoke update, delete, truncate on studio.approvals` grant ever regressed, the rehearsal would still pass.
**Fix:** In the rehearsal, also assert through `has_table_privilege(app, 'studio.approvals', 'UPDATE') = false` (and the same for DELETE and TRUNCATE), or give the trigger a distinct errcode or message and check for it.

### IN-09: Test and view attribution details

**File:** `server/jobs/views.ts:422-424`; `server/testSupport/studioProcess.ts:87` (`detached: true`)
**Issue:**
- `cancelledBy.userId` is inferred by comparing display labels, so two users with the same display name are misattributed.
- Spawning the studio `detached` means that if the test runner dies, the server process group is orphaned. It keeps holding a scratch database connection and port, which can make later runs flaky.

**Fix:** Store `cancel_requested_by_user uuid` alongside the label. In the test helper, kill the group from a `process.on('exit')` hook.

---

_Reviewed: 2026-12-18T09:26:50Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
