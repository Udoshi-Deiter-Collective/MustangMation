---
phase: 04-durable-jobs-artifact-provenance
part: 2 of 3 (server: provenance, approvals, routes, pipeline, retention)
fixed_at: 2026-12-18T16:10:00Z
review_path: .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW-part2-server.md
iteration: 1
findings_in_scope: 11
fixed: 11
skipped: 0
status: all_fixed
---

# Phase 4: Code Review Fix Report (Part 2: server)

**Fixed at:** 2026-12-18T16:10:00Z
**Source review:** .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW-part2-server.md
**Iteration:** 1
**Scope:** critical_warning (CR-01, WR-01..WR-10), plus the cross-part fixes P3 CR-01, P3 WR-02 and P3 CR-02

**Summary:**
- Findings in scope: 11
- Fixed: 11 (8 with new commits, 3 already fixed by Part 1)
- Skipped: 0

**Gates (run from the repo root after the last commit, 7600805):**

| Gate | Result |
|------|--------|
| `npm run lint` | green |
| `npm test` | 852 / 852 pass (Part 1 ended at 832; 20 new tests) |
| `npm run build` | green |
| `npm run test:render` | 15 / 15 pass |
| `npx playwright test` (`npm run test:e2e`) | 33 / 33 pass |

No live provider calls were made. All tests use the existing fakes and host PostgreSQL 17 scratch databases (`server/db/testDb.ts`). The new regression tests for CR-01, WR-01, WR-02, WR-03, WR-07, WR-08, WR-09 and WR-10 were checked to fail against the pre-fix code (by restoring the pre-fix source, or by construction where the pre-fix route rejected the new input outright).

## Fixed Issues

| ID | Status | Commit | Files | Fix |
|----|--------|--------|-------|-----|
| CR-01 | fixed: requires human verification | 3e15461 | `server/provenance/adoption.ts`, `chain.ts`, `approvals.ts`, `routes.ts`, `server/db/workspaceImport.ts`, `server/db/workspaceRepository.ts`, `server/mcpServer.ts`, `src/App.tsx`, `src/components/Stage3Animator.tsx`, tests | Approvals come only from attributed ledger rows. Migrated rows are minted only at boot adoption or admin import. The gate ignores the bare workspace field. |
| WR-01 | fixed | ed10ccf | `server/pipelineRoutes.ts`, `server/mediaEngine.ts`, `server/provenance/artifacts.ts`, `server/routeRecording.ts`, tests | The transcode reserves a versioned master name before it writes the file, and filename collisions are no longer swallowed. |
| WR-02 | fixed: requires human verification | 7e2cda7 | `server/provenance/routes.ts`, `src/types/provenance.ts`, `src/hooks/useTopicProvenance.ts`, tests | The approval route re-reads and locks the active version inside its own transaction and recomputes the revision. It takes an optional `versionId` and returns 409 on any mismatch. |
| WR-03 | fixed | 0ca86fd | `server/provenance/routes.ts`, tests | The storyboard status write and the approval row now commit in one transaction, through the `applyWriteBatch` `onCommit` hook. |
| WR-04 | already_fixed | e2b363d (Part 1 WR-02) | — | Verified. `currentMasterInputs` and adoption use the routed provider. Render freezes its routing and computes `input_revision` from it. |
| WR-05 | already_fixed | ea5671a (Part 1 WR-08) | — | Verified. Paid `providerFetch` timeouts or resets are non-retryable and marked `possiblyAccepted`. This covers the Runway `text_to_video` submit and ElevenLabs TTS and STT. |
| WR-06 | already_fixed | a75df5a (Part 1 WR-03) | — | Verified. The inline render TTS uses `purpose: 'job'` and awaits `markSpent` after narration and captions. |
| WR-07 | fixed | 80ae536 | `server/pipelineService.ts`, `server/providerClient.ts`, `server/jobs/handlers/tts.ts`, `server/headlessRenderer.ts`, tests | Gemini L16/PCM is wrapped in a WAV header with the stated rate and channels. Audio that is not a readable WAV is never saved or activated. |
| WR-08 | fixed | 0293e1d | `server/pipelineRoutes.ts`, tests | Cancelled and interrupted jobs return a terminal 409. A paid, accepted job is marked spent, so a failure is stored for the key. A 202 is stored as a job pointer that is re-read on replay. |
| WR-09 | fixed | df83762 | `server/mcpServer.ts`, tests | `waitSeconds` is left out of the MCP job idempotency hash. `force` deliberately stays in it. |
| WR-10 | fixed | 7600805 | `server/retention.ts`, `server/pipelineRoutes.ts`, tests | Admin delete marks versions purged and audits it before removing files. It refuses with 409 when the topic has a published master or a live job. |

### CR-01: Fabricated migrated approvals and the "no row" legacy gate (with P3 CR-01)

**Commit:** 3e15461
**Applied fix:**

Server:
- **Adoption.** `adoptTopic` takes `migrateApproval`, and only the one-time boot adoption (`adoptLegacyArtifacts`, marker-guarded) passes `true`. The per-topic `adoptTopicIfNeeded` runs on every provenance GET and render prepare, and it now never mints an approval.
- **Imports.** A new `adoptImportedApprovals` runs inside the admin workspace import transaction, for `POST /api/workspace/import` and `npm run db:import`. It writes one `source='migrated'` row, labelled "Approved in an imported workspace", for each run the file marks approved, unless the topic's latest storyboard row already has that revision. Without this, an older `workspace.json` restored after the Phase 4 upgrade would lose its approvals, which breaks the CLAUDE.md compatibility constraint. Imports are admin-only and audited (`workspace.imported`).
- **Gate.** `storyboardGate` now requires a ledger row for the current revision that names an approver (`approved_by` is not null) or is a migrated row. No row means not approved, whatever `stage3.verificationStatus` says. This covers `isStoryboardApproved`, which every render prepare uses, as well as the provenance chain.
- **Approver required.** `grantApproval` refuses a principal with no person behind it (null or the shared service token) with `403 APPROVER_REQUIRED`. A row the gate would ignore is therefore never written. `grantApprovalIn` writes on the caller's transaction.
- **MCP `save_storyboard`.** With `verificationStatus: 'approved'`, the save and the approval now commit in one transaction. If the approval fails, nothing is saved and the call returns `isError`. The tool description now says a personal token is needed.
- **Critic flags.** The approval route now resolves critic flags atomically with its status write, so the client no longer needs its optimistic write.

Client:
- **No optimistic approval.** `onApproveStoryboard` (`src/App.tsx`) no longer writes `verificationStatus: 'approved'` or resolves flags locally. It flushes, approves the revision on screen for this topic, then refreshes the sync and the provenance, so nothing is left to roll back on failure. It only creates `stage4` if it is missing.
- **Display.** `Stage3Animator` shows "approved" only when the workspace status and the topic's ledger node agree. The approve button therefore comes back when either one says otherwise, which also removes the P3 WR-01 dead end for this button.

Tests:
- The render harnesses (`render.integration.ts`, `headlessRenderer.integration.ts`) now run boot adoption, as `server.ts` does. The MCP fixture topic gets an attributed approval.
- New regression tests cover reads that mint no row, unattributed rows, the per-topic adoption no-mint, import carry-over and idempotency, a route approval on an already-"approved" run, the person-less refusal, and MCP fail-closed.

**Human verification:** the gate is logic. Please confirm that refusing approvals from the shared legacy MCP service token is acceptable. Agents that approve storyboards through `save_storyboard` now need a personal MCP token. They can still save drafts with the legacy token.

### WR-01: Browser-transcode fixed filename

**Commit:** ed10ccf
**Applied fix:**
- `/api/media/transcode` reserves the master version (`reserveVersion`, `provider='browser-transcode'`) before any file is written. It passes `filename`, the reserved `versionFilename` name, and `failedFilename` (`..._vN_failed.mp4`) to `transcodeMasterMp4` and on to `finalizeMasterArtifact`, so the master is renamed straight into a name no other row owns.
- `settleImportedMasterVersion` activates or fails the reserved version and lets errors propagate. A failed transcode cancels the reservation.
- `recordImportedVersion` now rethrows a file-name collision (409) instead of logging it. Other bookkeeping failures for uploads are still only logged, because the uploaded file is already in place.

### WR-02: Approval records a version it did not check (with P3 WR-02)

**Commit:** 7e2cda7
**Applied fix:**
- **Voiceover and master.** The route re-reads the active version inside the approval's transaction and locks it with `FOR SHARE`, so activation cannot supersede it until commit. It recomputes `voiceoverApprovalRevision` or `masterApprovalRevision` from that version and records that version's id. A different revision, a version that is no longer active, or a mismatched optional `versionId` returns `409 APPROVAL_STALE` and writes no row.
- **Storyboard.** The route re-checks the revision against the run it is about to write.
- **Client.** The approve request (`ApprovalRequest.versionId`) sends the on-screen revision and, for voiceover and master, the on-screen version id, and only for the topic on screen. The storyboard approval sends the on-screen revision (part of the CR-01 commit).
- **Policy.** No new route. The new optional body field goes through the existing `editor` policy entry for `POST /api/topics/:topicId/approvals`.

### WR-03: Run update and approval in separate transactions

**Commit:** 0ca86fd
**Applied fix:** `applyWriteBatch` gained an `onCommit(tx, results)` hook that runs on the batch's transaction. It is skipped when an atomic batch aborts. The storyboard approval writes `grantApprovalIn` there, so a failed row or audit insert rolls the status back. The regression test forces the audit insert to fail and checks that the run is still `draft`.

### WR-07: Gemini audio saved as `.wav` whatever its MIME type

**Commit:** 80ae536
**Applied fix:**
- **Normalization.** `normalizeTtsAudio` keeps RIFF/WAVE as it is. It wraps L16 or PCM, or a missing MIME type (Gemini documents 24 kHz mono PCM as its output), with `pcmToWav(pcm, rate, channels)`, and `pcmToWav` gained a channel count. Any other declared type passes through with its own MIME type.
- **TTS handler.** If `wavDurationSec` cannot read the audio, the handler throws a non-retryable provider error after spend is already marked. No version is reserved or activated, and the paid call is not retried. Every saved take records `durationSec`.
- **Inline render narration.** The same check applies there.

Gemini PCM is treated as little-endian, which is how Google's own samples write it, rather than the RFC 2586 network byte order for `audio/L16`.

### WR-08: Compat TTS cancelled/interrupted → 5xx

**Commit:** 0293e1d
**Applied fix:**
- **Terminal states.** `sendJobOutcome` maps cancelled and interrupted jobs to 409 with `retryable: false`. The failed-job body is unchanged.
- **Spent failures are stored.** When `job.paid && job.providerAccepted`, the route calls `markIdempotencySpent()` before responding, so a 5xx failure is stored, not released.
- **202 replay.** `/api/pipeline/tts` stores a 202 `{ job }` as `{ jobRef }`. A same-key replay re-reads the job's current view through `service().get`, so it never replays a stale queued snapshot and never submits again.
- **Limit.** The replay status stays 202. The body is the job's current state, which the client follows.

### WR-09: MCP idempotency hash includes `waitSeconds`

**Commit:** df83762
**Applied fix:**
- **Why `waitSeconds` comes out.** HANDOFF §MCP, the 04-17 plan ("a retried MCP call with the same idempotencyKey returns the same job") and the code comment all say waiting is not part of the submission. A same-key retry with a different wait now gets the same job.
- **Why `force` stays in.** The tool description says it makes a new, paid take that is recorded in the audit trail. Hashing it means reusing a key across `force` is refused rather than silently replaying a non-forced job.

### WR-10: Admin delete leaves live rows pointing at deleted files

**Commit:** 7600805
**Applied fix:**
- **Order.** `DELETE /api/media/artifacts/:topicCode`, which stays admin-only under its existing policy entry, calls `markTopicArtifactsDeleted` first.
- **Soft mark.** In one transaction it locks the topic's non-purged versions and soft-marks them `purged` with `purged_at`. Rows are kept and nothing is deleted from the database. It audits the change as `retention.purged` with `reason: 'admin_delete'` and the admin as actor. Only after the commit is the directory removed.
- **Refusals.** It refuses with `409 ARTIFACTS_PUBLISHED` when a published master exists, because published masters are never purged (D-17). It refuses with `409 JOBS_ACTIVE` when a job is queued or running. Nothing changes in either case.
- **Response.** The response gains `versionsPurged`.

The admin UI (`AdminPillarsTopicsPanel`) already counts a rejected delete as a failure.

## Cross-part fixes

These defects span the server and the client, so both sides were fixed here. Part 3 can record them as already fixed.

| Part 3 ID | Commit | Client files | Server files |
|-----------|--------|--------------|--------------|
| P3 CR-01 (optimistic approval laundered into a migrated row) | 3e15461 | `src/App.tsx`, `src/components/Stage3Animator.tsx` | `server/provenance/adoption.ts`, `chain.ts`, `approvals.ts`, `routes.ts`, `server/db/workspaceImport.ts`, `server/mcpServer.ts` |
| P3 WR-02 (approving a version the editor never saw) | 3e15461 (storyboard revision on screen), 7e2cda7 (`versionId` and route verification) | `src/App.tsx`, `src/hooks/useTopicProvenance.ts`, `src/types/provenance.ts` | `server/provenance/routes.ts` |
| P3 CR-02 (stale master published) | d2c0f05 | `src/components/Stage5PublisherMonitor.tsx` | `server/provenance/publishGate.ts` (new), `server/pipelineRoutes.ts` |

### P3 CR-02: Stale master published

**Commit:** d2c0f05
**Applied fix:**

Server:
- **Gate.** `assertMasterPublishable` (new file `server/provenance/publishGate.ts`) runs on `POST /api/publish/all` and `POST /api/publish/:platform` before any platform is contacted. Both routes already have `editor` policy entries, and no route was added.
- **Studio renders.** The file must be the topic's active master, provenance must report `masterCurrent === true`, and QA must have passed.
- **External runs.** Uploaded masters have no input provenance (IN-07), so the file only has to be the active upload, or the run's recorded upload when no version row exists.
- **Topic id.** A `topicId` that belongs to another topic code cannot vouch for a file.
- **Refusal.** A refusal is `409 MASTER_NOT_CURRENT` with a clear message. This also covers the Catalogue's quick publish.

Client: Stage 5 "Publish to all" and the four per-platform publish buttons, and their handlers, require this topic's provenance to be loaded and `masterCurrent === true` (or an external run). While provenance is missing or loading they fail closed, with the reason in the button title.

Tests: `publishGate.test.ts` covers current, superseded, caption-stale and borrowed topic ids, plus external uploads. `pipelineRoutes.test.ts` checks the 409 and that no platform is called. The existing route idempotency tests leave the gate open through an injected provider (`assertMasterPublishable` in `PipelineProviders`), so they still test idempotency only.

## Notes for Part 3 and the human reviewer

- **No migration.** No migration was needed, so 0006 is still the latest.
- **No new routes or environment variables.** The new body field (`versionId`) goes through the existing approval route's policy entry.
- **E2E specs.** No e2e spec needed changes. `e2e/approvals.spec.ts` already approves through the UI ("Re-open flag", then "Approve storyboard"), and it passes against the new server-only approval flow.
- **Behaviour changes:**
  - A workspace field `verificationStatus: 'approved'` written by PATCH, an old client or an MCP draft-then-edit no longer approves anything without a ledger row.
  - The shared legacy MCP token cannot approve.
  - `save_storyboard` "approved" rolls the save back if the approval cannot be recorded.
  - Browser transcodes are named `VID_<code>_1080x1920_30fps_master_vN.mp4`.
  - Publish routes return 409 for non-current masters.
  - Admin artifact delete returns 409 for topics with a published master or a live job.
  - Compat TTS returns 409 for cancelled or interrupted jobs.
- **Left for Part 3:** P3 WR-01 for the Stage 4 storyboard action, P3 WR-03 (the provenance hook clearing on topic switch), and everything else in the Part 3 list. The Stage 3 approve button no longer dead-ends, and the publish gate already checks `provenance.topicId`, so a stale topic's provenance cannot enable publishing.
- **The Catalogue's quick publish** has no client-side provenance gate. The server gate refuses stale masters there, and the user sees the server's error toast.

---

_Fixed: 2026-12-18T16:10:00Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
