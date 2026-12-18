---
phase: 04-durable-jobs-artifact-provenance
part: 2 of 3 (server: provenance, approvals, retention, routes/authorization, MCP tools, renderer/provider changes)
reviewed: 2026-12-18T09:28:03Z
depth: standard
diff_base: d8ec51ad3ba286bb199d2414b7f925e73f42b364^
files_reviewed: 25
files_reviewed_list:
  - .env.example
  - .github/workflows/ci.yml
  - package.json
  - server/auth/routePolicy.ts
  - server/geminiPolicy.ts
  - server/headlessAudio.ts
  - server/headlessRenderer.ts
  - server/mcpServer.ts
  - server/mediaEngine.ts
  - server/pipelineRoutes.ts
  - server/pipelineService.ts
  - server/provenance/adoption.ts
  - server/provenance/approvals.ts
  - server/provenance/artifacts.ts
  - server/provenance/chain.ts
  - server/provenance/revisions.ts
  - server/provenance/routes.ts
  - server/providerClient.ts
  - server/providerLog.ts
  - server/registerRoutes.ts
  - server/retention.ts
  - server/routeRecording.ts
  - server/sceneClips.ts
  - server.ts
findings:
  critical: 1
  warning: 10
  info: 7
  total: 18
status: issues_found
---

# Phase 4: Code Review Report (Part 2: server)

**Reviewed:** 2026-12-18T09:28:03Z
**Depth:** standard
**Files Reviewed:** 25
**Status:** issues_found

## Summary

I reviewed the Phase 4 server changes since `d8ec51a^`: provenance, approvals, adoption, retention, the compatibility routes, MCP job tools, and the renderer and provider plumbing. I read `server/jobs/*` and the render and TTS handlers only for context. Findings are reported only against the files in scope.

What holds up:
- **Route policy.** Every new route (`/api/topics/:topicId/provenance`, `/approvals`, and `/api/jobs*`) has an `editor` entry. Unlisted routes still default to non-public.
- **MCP tool roles.** `MCP_TOOL_ROLES` covers all four new tools.
- **MCP auth.** The constant-time bearer auth in `registerRoutes.ts` is unchanged; the diff adds only two route registrations.
- **No shell interpolation.** FFmpeg and flite still run through `spawn` or `execFile` with argv arrays.
- **Confined file I/O.** Retention resolves every path through `resolveArtifactFilePath`, `assertSafeTopicCode` and `assertSafeFilename`, uses `lstat` and skips symlinks.
- **Retention row selection.** It never selects an active, published or live-job pending row, and it deletes files only after the commit.
- **Selective invalidation.** For caption, visual and narration edits it matches D-13: a caption edit resets only the master, and a narration edit resets the voiceover and master.

The main problems:
1. **Per-topic adoption creates false approval records.** It writes a "migrated" storyboard approval into the append-only `studio.approvals` table the first time any new topic is approved. Those rows can never be removed.
2. **The fixed browser-transcode filename collides with versioned rows.** Over time this lets retention delete the run's current master.
3. **Several paths can still pay twice:** provider timeouts are classified as retryable, the inline render TTS stacks SDK retries on top of job retries, and the compatibility TTS route maps a cancelled or interrupted job to a transient 500.
4. **The approval route records an artifact version it did not check.**
5. **A fresh master can show as out of date straight after rendering.** This happens whenever the voiceover provider changed, which makes the next render a second paid one.

## Critical Issues

### CR-01: Per-topic adoption writes permanent false "migrated" approvals for new topics, and an approval with no recorded approver satisfies the render gate

**File:** `server/provenance/adoption.ts:158-167`, `server/provenance/adoption.ts:203-215`, `server/provenance/chain.ts:117-121`, `server/provenance/chain.ts:134`
**Issue:** `computeProvenance` (on every GET `/api/topics/:id/provenance` and before every approval) and `render.prepare` both call `adoptTopicIfNeeded`. For any topic with zero `artifact_versions` rows, it runs `adoptTopic`. If `run.stage3.verificationStatus === 'approved'` and the topic has no approval rows, `adoptTopic` inserts a `source='migrated'` row labelled "Approved before approvals were tracked".

That is the normal UI flow for every new topic's first storyboard approval (`src/App.tsx` ~1112-1136):
1. `upsertRun` sets `verificationStatus: 'approved'` in the workspace.
2. `sync.flush()` saves it.
3. `fetchTopicProvenance` triggers adoption, which inserts the migrated row.
4. Only then does `approveStageApi` insert the real `source='user'` row.

Consequences:
- **Permanent false history.** Every topic created after the upgrade gets a false pre-upgrade approval. `studio.approvals` is append-only (update, delete and truncate triggers), so these rows can never be corrected, not even by the owner.
- **Unattributed approvals pass the gate.** If step 4 fails (network, 409 `APPROVAL_STALE`, the tab closes), the migrated row with `approved_by = null` stands as a valid approval. `isStoryboardApproved` passes, so a master can be rendered with no named approver (D-13/D-18).
- **Same gap without any approval row.** Before adoption runs, `storyboardGate` treats "no row + status approved" as approved (`legacy: true`). Any editor workspace PATCH that sets `stage3.verificationStatus = 'approved'` therefore satisfies the gate without a recorded approval. The MCP `save_storyboard` path (`mcpServer.ts:1375-1393`) only logs a failed `grantApproval`, so it falls into the same gap.

**Fix:** Mint migrated approvals only during the one-time boot adoption, and stop honouring the "no row" legacy branch after that:
```ts
// adoption.ts: give adoptTopic a flag, only true from adoptLegacyArtifacts
async function adoptTopic(tx, topic, run, dataDir, opts: { migrateApproval: boolean }) {
  ...
  if (opts.migrateApproval && run.stage3?.verificationStatus === 'approved' && scenes.length > 0) { ... }
}
// adoptTopicIfNeeded: only for topics that existed before the marker (e.g. imported workspaces)
//   -> compare the topic/run created_at against studio_meta 'provenance_adopted_at', or pass migrateApproval: false

// chain.ts storyboardGate: after adoption has completed, no row means not approved
if (!row) return { approved: false, legacy: false };
```
Also make the MCP `save_storyboard` approval fail closed: return `isError` when `grantApproval` fails, so the agent retries.

## Warnings

### WR-01: The browser-transcode master keeps a fixed filename, so versioning silently fails and retention later deletes the current master

**File:** `server/mediaEngine.ts:251-255` (`transcodeMasterMp4` → `finalizeMasterArtifact` without `filename`), `server/routeRecording.ts:61-77`, `server/provenance/artifacts.ts:363-367`, `server/retention.ts:96-104`
**Issue:** `/api/media/transcode` still writes a passing master to the fixed name `VID_<code>_1080x1920_30fps_master.mp4`. That is also the name legacy studio renders used, so adoption registers it as v1. `recordImportedMasterVersion` reserves a version with that explicit filename. `artifact_versions_file_key` is unique on `(topic_code, filename)` and includes purged rows, so the second transcode for a topic always fails with 409. `recordImportedVersion` swallows the error and logs it.

Scenario:
1. A legacy master is adopted as v1 (active).
2. A Phase 4 render activates v2, and v1 becomes `superseded`.
3. A browser transcode overwrites `..._master.mp4` on disk, and the run's `stage4.masterRender` now points to it.
4. The version insert hits the 409 and is swallowed.
5. v1's `superseded_at` is already more than 30 days old, so the next daily purge deletes the file the run currently references.

Provenance meanwhile reports v2 as the active master, so the approval chain refers to a different file from the one the run and the publish UI use. The current UI no longer calls `transcodeServerMp4Master`, but the route is live for editors and API clients.
**Fix:** Give imported masters versioned names, for example by passing `filename: versionFilename('master', code, reserved.version)` after reserving first, or `VID_<code>_browser_<uuid>.mp4`. Reserve the version *before* the rename into the topic directory. Then a collision cannot overwrite a file that another row owns.

### WR-02: The approval route records an artifact version it never checked

**File:** `server/provenance/routes.ts:60-92`
**Issue:** The revision check uses the voiceover and master that `computeProvenance` saw (line 60). Lines 86 and 90 then re-read `activeVersion(...)` separately. If a TTS or render job activates a new version between the two reads, the approval row is written with the *old* revision but `artifact_version_id` and `details.versionId` for the *new* version. The approval will not stand, because the revision no longer matches. But the append-only record and the audit event say the editor approved a version they never saw. `reasonsFor` (`chain.ts:177`, `chain.ts:184`) then reports misleading reasons.
**Fix:** Take the version from the same snapshot that was validated:
```ts
const versionId = stage === 'voiceover' ? current.narration.activeVoiceoverVersionId
  : stage === 'master' ? /* expose masterVersionId on TopicProvenance */ current.masterVersionId : null;
```
Alternatively, re-check `voiceoverApprovalRevision(vo, run)` or `masterApprovalRevision(master)` against `revision` after the re-read and return 409 `APPROVAL_STALE` on a mismatch.

### WR-03: The storyboard approval writes the run and the approval row in separate transactions

**File:** `server/provenance/routes.ts:75-98`
**Issue:** `applyWriteBatch` commits `verificationStatus = 'approved'`, then `grantApproval` runs in its own transaction. If `grantApproval` or its audit insert fails (it is designed to fail closed), the run stays approved with no matching row. For a first approval, the "no row" legacy branch in `storyboardGate` then treats the topic as approved (see CR-01). The request returns an error, but the gate is open.
**Fix:** Run both writes in one `sql.begin` transaction: `applyWriteBatch` already supports a transaction handle in the repository layer. Otherwise, write the approval row first and the run status second, so a failure leaves the gate closed.

### WR-04: The master's current input is derived from the previous render, so a fresh master can be out of date immediately and force a second paid render

**File:** `server/provenance/chain.ts:70`
**Issue:** With no voiceover version, `currentMasterInputs` uses `run.stage4.masterRender.voiceoverProvider` as the local provider. The render handler computes and stores `input_revision` from the run loaded *before* the render, which still holds the previous master's provider. The render then writes the new `masterRender` with `voiceoverProvider = routing.voiceover`.

If the Admin voiceover routing changed since the last render (for example studio → elevenlabs), the new master's `input_revision` no longer matches what `computeProvenance` computes afterwards. The result:
- `masterCurrent = false` and "Render a current master first" right after a successful paid render.
- The next submit gets a different fingerprint, so it is not deduplicated and pays again (inline TTS plus captions).

**Fix:** Derive the local provider from the settings the render will actually use, not from the last artifact:
```ts
: { local: { provider: currentVoiceoverSettings(run).provider } },
```
Apply the same derivation in `adoption.ts:127` (`render.voiceoverProvider ?? 'studio'`) so adopted legacy masters stay consistent.

### WR-05: `providerFetch` treats a 90-second timeout on a paid POST as "unreachable, retryable", which can double-charge

**File:** `server/providerClient.ts:335-342`
**Issue:** Any `fetch` rejection that is not a caller abort, including the internal `AbortSignal.timeout(90000)`, becomes `{ category: 'unreachable', retryable: true }`. A timeout fires after the request was sent. ElevenLabs may already have synthesized and billed, or Runway may already have created a task. The job runtime will auto-retry because `spent` is still false. D-07 limits auto-retry to failures *before* the provider accepted the work. The Gemini path does not retry timeouts (per `.env.example`), so the two providers behave differently.
**Fix:** Separate a timeout from a connect failure:
```ts
} catch (err) {
  if (signal?.aborted) throw ...JOB_CANCELLED;
  const name = (err as Error)?.name;
  if (name === 'TimeoutError') throw providerError(504, `${label} did not answer in time. It may still have processed the request.`, { category: 'timed_out', retryable: false });
  throw providerError(502, `${label} could not be reached. Try again.`, { category: 'unreachable', retryable: true });
}
```
Alternatively, let callers pass `{ idempotentRequest: false }` for paid POSTs so a timeout is classified as non-retryable.

### WR-06: The inline paid TTS inside a render stacks SDK retries on job retries, and its spend is only persisted on the next heartbeat

**File:** `server/headlessRenderer.ts:193-198`
**Issue:** When there is no voiceover version and routing is Gemini or ElevenLabs, the render synthesizes narration inline. It calls `runStage4TtsSynthesis` without `purpose: 'job'`, so Gemini uses `geminiRequestOptions('generate')`, which allows up to 3 SDK attempts. Combined with the job's 3 pre-spend attempts, that is up to 9 provider calls. `geminiPolicy.ts:20` added the `'job'` purpose specifically to prevent this.

`markIdempotencySpent()` only flips in-memory state. The job runtime writes `spent_at` on the next heartbeat (up to `JOB_HEARTBEAT_SECONDS`). If the process dies in that window, `render.recover` sees `spentAt === null` with `step === 'narration'` and reruns the job, paying for narration again.
**Fix:** Pass `purpose: 'job'` (the renderer only runs inside a job now). Expose a `markSpent` callback in `HeadlessRenderOptions` (wired to `ctx.markSpent()`) and `await` it right after the paid synthesis and transcription, instead of relying on `markIdempotencySpent()` alone.

### WR-07: Gemini TTS audio is saved as `.wav` whatever its MIME type, and a non-WAV voiceover is still activated

**File:** `server/pipelineService.ts:509-520`, `server/headlessRenderer.ts:197`
**Issue:** The Gemini path returns `audio.data` as-is, with `mimeType: audio.mime_type || 'audio/wav'`. Gemini TTS has historically returned headerless 16-bit PCM (`audio/L16;codec=pcm;rate=24000`). In that case:
- The TTS job writes raw PCM into `VID_<code>_voiceover_vN.wav`, records `mimeType: 'audio/L16...'`, only logs "voiceover is not a readable WAV", and **activates** the version.
- The next render passes that file to `ffmpeg -i` in `fitVoiceover` (`headlessAudio.ts:37`). FFmpeg cannot probe headerless PCM, so the render fails with a generic local error.
- The inline path (`headlessRenderer.ts:197`) has the same problem.

The voiceover is paid for. D-15's "Regenerate voiceover, then render" chain would pay for a voiceover the renderer cannot use, and the chain shows it as current and approvable. The ElevenLabs path is correct, because it wraps PCM with `pcmToWav`. This existed before Phase 4, but Phase 4 now promotes such a file to the active, approvable voiceover.
**Fix:** Normalize in `runStage4TtsSynthesis`:
```ts
const mime = (audio.mime_type ?? '').toLowerCase();
const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
const raw = Buffer.from(audio.data, 'base64');
const wav = /l16|pcm/.test(mime) || raw.subarray(0, 4).toString() !== 'RIFF' ? pcmToWav(raw, rate) : raw;
return { provider, audioBase64: wav.toString('base64'), mimeType: 'audio/wav', ... };
```
In the TTS handler, fail the version (do not activate it) when `wavDurationSec` returns null.

### WR-08: The compatibility TTS route turns cancelled or interrupted jobs into transient 5xx responses, so a same-key retry starts a new paid job

**File:** `server/pipelineRoutes.ts:77-89`, `server/pipelineRoutes.ts:183-203`
**Issue:** `sendJobOutcome` uses `job.error?.status ?? 500`. Cancelled and interrupted jobs usually have no HTTP status, so they become 500. A failed paid job may carry 502 or 504. The `idempotent('pipeline.tts')` middleware treats 5xx as transient, and the route never calls `markIdempotencySpent()` on the job path. So the key is released, and a client retry with the same Idempotency-Key submits a new job. Fingerprint deduplication only matches queued, running or succeeded jobs, so that new job makes a new paid call. D-03 forbids exactly this: an interrupted paid job must never be resubmitted automatically.

Separately, a 202 `{ job }` is non-transient and below 300, so it is stored under the key. A same-key retry within the 24-hour TTL replays the stale queued snapshot instead of the result.
**Fix:**
- Map cancelled to 409, and interrupted to 409 with `retryable: false`.
- When `job.paid && job.spentAt`, call `markIdempotencySpent()` before responding, so failures are stored.
- Do not store 202: release the key, or store a pointer to the job and make `expand` re-resolve it to the job's current outcome.

### WR-09: The MCP job-tool idempotency hash includes `waitSeconds` and `force`, contradicting the documented retry behaviour

**File:** `server/mcpServer.ts:898-910`
**Issue:** The comment says "Waiting is not stored, so … a retry just re-follows the same job". But `runIdempotentTool(..., args, ...)` hashes every argument except `idempotencyKey`, including `waitSeconds`. Picture an agent whose `render_master_mp4` call with `waitSeconds: 300` timed out on the client side. It retries with the same key and `waitSeconds: 0` to get the job ID. That retry gets an idempotency key-reuse error instead of the job.
**Fix:** Hash only the submission inputs:
```ts
const { waitSeconds: _w, ...submitArgs } = args;
const submitted = await runIdempotentTool<Submitted>('mcp.' + toolName, idempotencyKey, submitArgs, ...);
```

### WR-10: The admin "delete topic artifacts" route leaves active and published version rows pointing at deleted files

**File:** `server/pipelineRoutes.ts:412-421` (unchanged, but Phase 4 breaks it)
**Issue:** `deleteTopicArtifacts` removes the whole topic directory, but `studio.artifact_versions` keeps `active` rows. After a delete:
- `narrationCheck` reports the voiceover as current and approvable.
- Render jobs pass a missing `voiceoverPath` to FFmpeg and fail with a generic local error.
- Approvals stay valid for files that no longer exist.
- `adoptTopicIfNeeded` never re-runs, because `n > 0`.

The only way out is to pay for a new voiceover.
**Fix:** In the same operation, mark every non-purged version for the topic `purged` with `purged_at = now()`, and audit it. Alternatively, refuse with 409 when published versions exist. Order the database update before the `rmSync`, following retention's rule that a live row must never point at a deleted file.

## Info

### IN-01: `providerFetch` marks client errors (400/404/422) as retryable 502s

**File:** `server/providerClient.ts:352-359`
**Issue:** Every non-OK status other than 401, 402, 403 and 429 becomes `{ statusCode: 502, category: 'failed', retryable: true }`. Provider validation errors, such as a bad ElevenLabs voice ID or an over-long Runway prompt, are therefore retried three times with backoff, although D-08 says validation is non-retryable.
**Fix:** For 400–499, return `providerError(502, ..., { category: 'validation', retryable: false })`. Keep 500–599 retryable.

### IN-02: Scene clip status hard-codes the provider, and the scene range is inconsistent

**File:** `server/pipelineRoutes.ts:303-325`
**Issue:** `clipStatus` reports `provider: 'runway'` for pending and failed jobs even when the job targets Veo (it does not select `provider`). `sceneOf` accepts 1–100, while the DB check, `identity()` and adoption allow 1–32, so scenes 33–100 reach the service before they are rejected.
**Fix:** Select `provider` from the job row, and cap `sceneOf` at 32.

### IN-03: The retention audit records planned counts, not what was deleted

**File:** `server/retention.ts:115-122`, `server/retention.ts:29`
**Issue:** The audit event records `filesDeleted = candidates.length` and `bytesFreed: 0` before any file is removed. The real figures appear only in the info log. Also, `TOPIC_DIR_RE` allows 24-character codes, while `assertSafeTopicCode` and the DB allow 48, so the temp sweep skips longer codes.
**Fix:** Label the audit fields `versionsPurged` or `plannedFiles`, or write a second best-effort audit with the actual counts. Align the regex to `{1,48}`.

### IN-04: Every provenance GET does write-side adoption work under a global lock

**File:** `server/provenance/adoption.ts:146-155`, `server/provenance/adoption.ts:203-215`
**Issue:** For topics with no versions, every GET `/provenance` takes the global `PROVENANCE_ADOPTION_LOCK`, which serializes all topics, and rescans `.clips/`. If a legacy resume job finishes without creating a version, the next GET inserts another resume job (paid=true, spent_at=now), because `on conflict do nothing` only matches active fingerprints. `report.resumeJobs` also counts inserts that did nothing.
**Fix:** Use a per-topic lock key, for example `pg_advisory_xact_lock(LOCK, topicId)`. Record a per-topic "adopted" marker so the scan runs once. Count `returning id` rows only.

### IN-05: Unused `viewer` option and `Principal` import in the chain module

**File:** `server/provenance/chain.ts:16`, `server/provenance/chain.ts:131`
**Issue:** `opts.viewer` is accepted but never read.
**Fix:** Remove it, or use it if per-viewer fields were intended.

### IN-06: The compatibility and MCP wait defaults can exceed reverse-proxy timeouts

**File:** `.env.example:164-166` (defaults in `server/jobs/config.ts`)
**Issue:** `JOB_COMPAT_WAIT_SECONDS` and `MCP_JOB_WAIT_SECONDS` default to 300 s. Apache's `Timeout`/`ProxyTimeout` (60 s by default upstream, 300 s on Ubuntu) can cut the request first. Clients would then see a 502 or 504 instead of the designed 202 with a job.
**Fix:** Default both to about 50 s, below common proxy timeouts, and say in `.env.example` that the value must stay under the proxy timeout.

### IN-07: Uploaded and transcoded masters can never pass master approval

**File:** `server/provenance/artifacts.ts:496-508`, `server/provenance/chain.ts:149`
**Issue:** `recordImportedMasterVersion` stores `input_revision = null`, so `masterCurrent` is always false and master approval stays blocked with "Render a current master first". Activating the upload also supersedes an approved studio master. This may be intended (provenance unknown), but neither the code nor HANDOFF says so.
**Fix:** Document it as intended, or add an explicit "approve external master" path that records `source: 'external-upload'` in the approval details.

---

_Reviewed: 2026-12-18T09:28:03Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
