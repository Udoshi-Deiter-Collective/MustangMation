---
phase: 04-durable-jobs-artifact-provenance
reviewed: 2026-12-18
depth: standard
files_reviewed: 82
parts:
  - 04-REVIEW-part1-jobs.md
  - 04-REVIEW-part2-server.md
  - 04-REVIEW-part3-client.md
findings:
  critical: 4
  warning: 30
  info: 26
  total: 60
status: issues_found
---

# Phase 4 Code Review (combined)

Phase 4 touched 81 source files, which is too many for one reviewer at standard depth, so three reviewers each took a part. Full findings, with file:line references and failure scenarios, are in the part files. This index groups the findings that matter most for the phase goal: *long-running work survives restarts and never double-spends, and stale artifacts can never reach a master.*

Part 3's list also includes the UI-SPEC as a contract reference, which is why the parts add up to 82.

Part 2's CR-01 and Part 3's CR-01 describe the same defect from opposite sides, the server and the client. The counts above keep both, so there are three distinct critical defects.

## Critical

| ID | Area | Defect | Goal impact |
|----|------|--------|-------------|
| P1 CR-01 | `server/jobs/recovery.ts`, `runtime.ts`, `repository.ts` | Recovery runs only once, at boot, and only over leases that have already expired. A restart within the 30 s lease, which a typical systemd restart is, leaves in-flight jobs `running` for good. A stuck job counts against the per-kind limit and blocks the topic's serial queue. The restart test hides this by waiting for the lease to lapse before starting the next process. | Breaks success criterion 2 (no orphaned locks after a restart). |
| P2 CR-01 / P3 CR-01 | `server/provenance/adoption.ts`, `chain.ts`; `src/App.tsx` | The client writes `verificationStatus: 'approved'` before the server approval. Provenance adoption then inserts a permanent "Approved before approvals were tracked" row on every new topic's first approval. `storyboardGate` also accepts the legacy status with no approval row, so a failed approval or a plain workspace edit opens the render gate with no named approver. | Undermines PROV-03 and the integrity of the append-only approvals ledger. |
| P3 CR-02 | `src/components/Stage5PublisherMonitor.tsx` | Only "Mark published" is gated on `masterCurrent`. "Publish to all" and the per-platform publish actions are not, and no server-side check was found on the publish routes. | A stale master can reach the platforms. |

## Double-spend warnings (goal: never double-spends)

- **P1 WR-02 / P2 WR-04:** handlers re-read the narration and the provider/paid settings at run time instead of using the fingerprinted values. A provider switch can make a fresh master look stale, and the next render pays again.
- **P1 WR-03 / P2 WR-06:** the paid TTS inside a render is recorded as spent only on the next heartbeat, and the inline call skips `purpose: 'job'`. A crash in that window reruns the paid call, and retries can reach 9 calls.
- **P1 WR-05:** `retry()` confirms cost and writes an audit row only for `interrupted` jobs. A `failed` job that already paid is retried silently.
- **P1 WR-08 / P2 WR-05:** `providerFetch` classifies a 90 s timeout as unreachable and retryable. A paid Runway or ElevenLabs submit the provider may already have accepted is then retried and paid for again.
- **P2 WR-08:** a compat route turns a cancelled or interrupted job into a 500, which releases the Idempotency-Key. A same-key retry then starts a new paid job, which D-03 forbids.
- **P3 WR-07:** voiceover "New take" isn't awaited, so a second confirm sends another paid request.

## Other notable warnings

- **P1 WR-01:** a cancel request plus a shutdown or recovery requeue leaves a job queued forever.
- **P1 WR-04:** a claim still in flight at shutdown launches jobs that `stop()` never releases.
- **P1 WR-06:** voiceover-then-render queues the paid TTS before it validates the render.
- **P1 WR-07:** a dedup match on a superseded version reports success without making that version current.
- **P1 WR-09:** jobs are rerun after a crash with no attempt limit, so a job that crashes the process causes a crash loop.
- **P2 WR-01:** `/api/media/transcode` writes a fixed master filename. A second transcode collides on the unique filename and the error is swallowed, so retention can later delete the master the run points to.
- **P2 WR-02 / P3 WR-02:** an approval can record a version or revision the editor never saw.
- **P2 WR-03:** storyboard approval writes the run and the approval row in two separate transactions.
- **P2 WR-07:** Gemini audio is saved as `.wav` whatever its MIME type. Headerless PCM then becomes the active voiceover and breaks the next render.
- **P2 WR-10:** the admin "delete topic artifacts" route leaves active and published version rows pointing at files that no longer exist.
- **P3 WR-01:** after a narration edit, no approve button appears anywhere, so a topic that needs re-approval can't be re-approved.
- **P3 WR-03 to WR-06, WR-08 to WR-11:**
  - provenance leaks across a topic switch;
  - autopilot skips the voiceover;
  - an old voiceover's audio survives a new take;
  - a dedup hit outside the 24 h window has no visible panel;
  - poller and tray state bugs;
  - a focus trap in the tray dialogs;
  - new buttons missing the `btn` class and the 40 px target.

## What held up

- **Server foundations:** lease fencing on writes, serialized claims, the dedup unique index, parameterized SQL, least-privilege grants and confined file I/O.
- **Routes and auth:** route policy entries on every new route and MCP tool, constant-time MCP auth, and no shell interpolation.
- **Retention:** it never selects active, published or live-job rows, and it deletes files only after the commit.
- **Invalidation:** invalidates only the dependents, per D-13.
- **Client:** a single-chain poller with visibility pause; paid retry of interrupted jobs requires `confirmPaid`; no `VITE_*` secrets.
