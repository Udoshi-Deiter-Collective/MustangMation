---
phase: 04-durable-jobs-artifact-provenance
verified: 2026-12-18T00:00:00Z
status: gaps_found
score: 5/5 roadmap success criteria verified (automated); 10/10 requirement IDs accounted for
overrides_applied: 0
human_verification:
  - test: "Visual and accessibility pass on the jobs UI (tray, progress bar, cancel/paid-retry/New take dialogs, approval chain, stale-narration alert)"
    expected: "Matches 04-UI-SPEC.md; screen-reader milestone announcements at 25/50/75/100%; tray 400px; re-approval reasons readable"
    why_human: "Visual fidelity and assistive-tech behavior are not verifiable by grep or Playwright assertions."
  - test: "Phase 4 rollout on kylo-ren: apply migration 0005 as the owner role after the Phase 3 (PR #14) D-24 runbook, then start the studio and run one cancel, one restart-during-render, one duplicate submit"
    expected: "assertSchemaCurrent passes, jobs resume or fail cleanly, no second provider call"
    why_human: "Production is still on Phase 2 and 0005 exists only on test DBs. This is an environment step, not a code gap."
---

# Phase 4: Durable Jobs and Artifact Provenance Verification Report

**Phase Goal:** Long-running work survives restarts and never double-spends, and stale artifacts can never reach a master.
**Status:** gaps_found (set by the orchestrator after code review; see the addendum. The verifier's own pass reported human_needed with no code gaps.)
**Re-verification:** No, initial verification

## Success Criteria

| # | Criterion | Status | Evidence |
|---|-----------|--------|----------|
| 1 | Renders, clips, TTS show ID/status/progress in UI and MCP; cancel discards partial artifact | VERIFIED | `server/jobs/{service,routes,views}.ts`; handlers `render.ts`, `tts.ts`, `sceneClip.ts` honor abort (`ctx.signal`) and clean up partial files or versions; MCP tools `get_job`, `list_jobs`, `cancel_job` plus job-backed submit tools (04-17); UI `JobStatusPanel`, `JobsTray`, `JobControlPanel`, wired in `App.tsx`, `TopBar`, Stage 3 and 4; `e2e/jobs.spec.ts` |
| 2 | After restart, jobs resume or fail cleanly without orphaned locks; duplicate submit returns existing job, no second paid call | VERIFIED | `server.ts` runs `recoverJobs` at boot before starting the runtime and stops the runtime before closing SQL; fenced lease writes in `repository.ts`; one active job per fingerprint plus result reuse; `restart.integration.ts` and `dedup.test.ts` |
| 3 | Bounded backoff for retryable failures, actionable stop for non-retryable; load test does not crash server | VERIFIED | `retryPolicy.ts` (`classifyJobFailure`, `decideRetry`, `backoffDelayMs`) used in `runtime.ts`; `load.integration.ts` is part of `npm run test:render` (14/14 per orchestrator) |
| 4 | Editing voiceover text invalidates saved voiceover; renderer refuses stale narration | VERIFIED | Content-hash revisions (`provenance/revisions.ts`); `render.ts` calls `narrationCheck` and throws 409 `NARRATION_STALE` with changed scenes; the check also runs at job submission (service tests and `pipelineRoutes.test.ts`) |
| 5 | Master records storyboard/voiceover/caption revisions; upstream edit invalidates only dependents; UI shows re-approval; expired drafts and failed artifacts purged on schedule | VERIFIED | `provenance/chain.ts` (`computeProvenance`, `masterApprovalRevision`), append-only `studio.approvals` (migration 0005 plus `approvalsAppendOnly.test.ts`); `ApprovalChain`/`StaleNarrationAlert` used in Stage 3 and 4; `server/retention.ts` scheduler started in `server.ts` and gated on `workerEnabled`; `e2e/approvals.spec.ts` |

## Requirements Coverage

All 10 IDs are declared across the 22 plans and match REQUIREMENTS.md. No orphans. REQUIREMENTS.md checkboxes still read "Pending", so the orchestrator should flip them on merge.

| ID | Status | Primary evidence |
|----|--------|------------------|
| JOB-01 | SATISFIED | service, routes, MCP tools, UI panels, 04-22 (engines reachable only via handlers) |
| JOB-02 | SATISFIED | cancel route and MCP `cancel_job`, abort-aware handlers, e2e |
| JOB-03 | SATISFIED | recovery.ts, restart.integration.ts |
| JOB-04 | SATISFIED | fingerprint uniqueness, reuseSucceeded, dedup.test.ts, MCP idempotency |
| JOB-05 | SATISFIED | retryPolicy.ts and runtime wiring, failure copy |
| JOB-06 | SATISFIED | load.integration.ts |
| JOB-07 | SATISFIED | retention.ts and scheduler |
| PROV-01 | SATISFIED | artifact_versions, master version records, master-currency publish blocker |
| PROV-02 | SATISFIED | revisions plus narrationCheck refusal |
| PROV-03 | SATISFIED | chain.ts dependent-only invalidation, approvals API, UI |

## Behavioral Checks

- `npx tsx --test server/jobs/*.test.ts server/provenance/*.test.ts server/retention.test.ts`: 124/124 pass (re-run by verifier).
- Orchestrator evidence relied on: lint clean, `npm test` 810/810, build ok, `test:render` 14/14 (twice), `test:e2e` 33/33 (twice).

## Assessment of Open Items

| Item | Disposition |
|------|-------------|
| Lease recovery only at startup (04-19) | Accepted limitation. The pilot is single-instance, and a crashed instance's jobs recover on restart, which is what SC2 specifies. Must be addressed before any multi-instance deployment. Record as a follow-up. |
| Gemini TTS raw PCM under .wav name, durationSec null; call not abortable (04-11/04-12) | Accepted limitation. Cancel still discards the version after the call returns; the paid call is already spent either way. Follow-up: wrap PCM in a WAV header. |
| Retention audit bytesFreed 0 (04-14) | Accepted, cosmetic. Purge itself works. Follow-up to fix. |
| `/api/pipeline/tts` sync fallback when topicCode matches no topic (04-16/04-22) | Accepted. Topic-less callers have no job context; documented. Low risk of double-spend since no topic means no stored artifact. |
| Re-imported same-filename masters unversioned (04-16) | Accepted limitation (logged, not thrown). Edge case, not on the main path. |
| Critic gate saves storyboard as draft; only explicit approve approves (04-21) | Intended behavior, aligned with PROV-03 explicit approvals. |
| cancelledBy.userId null unless canceller is starter (04-15) | Accepted. The display label is preserved in the audit trail. |
| Production on Phase 2, migration 0005 unapplied outside test DBs | Rollout dependency, covered by human verification item 2. Not a code gap. |

## Anti-Patterns

No blockers found in the targeted scan. The legacy synchronous TTS path is the only remaining non-job route to a paid call, and it is deliberate.

## Gaps Summary

No gaps against the roadmap success criteria. Status is `human_needed` solely because UI visual/accessibility review and the production rollout remain for a human.

---

_Verified: 2026-12-18_
_Verifier: Claude (gsd-verifier)_


## Orchestrator Addendum: Code Review Contradicts Criteria 2 and 5 and the Goal

The verifier traced each requirement to the code and tests. The parallel code review (`04-REVIEW.md`, three parts) found defects that the tests do not exercise:

- **Criterion 2 (no orphaned locks after a restart): NOT MET.** Recovery runs only at boot, over expired leases (P1 CR-01). A restart within the lease window (30 s by default) leaves jobs `running` for good, and they block the per-kind limit and the topic's serial queue. `restart.integration.ts` waits for the lease to lapse first, so it does not catch this.
- **Goal, "never double-spends": NOT MET.** Several paths can repeat a paid provider call:
  - a timeout on a paid submit is treated as retryable (P1 WR-08 / P2 WR-05);
  - a `failed` paid job is retried with no confirmation (P1 WR-05);
  - spend is recorded late, on the next heartbeat (P1 WR-03 / P2 WR-06);
  - a compat route releases the Idempotency-Key on cancel (P2 WR-08);
  - run-time settings drift away from the fingerprint (P1 WR-02 / P2 WR-04);
  - voiceover "New take" can be sent twice (P3 WR-07).
- **Criterion 5 and PROV-03 (approvals): PARTIAL.**
  - A legacy approval is fabricated, and the client writes approval before the server does (P2 CR-01 / P3 CR-01).
  - There is no re-approve affordance after a narration edit (P3 WR-01).
- **Goal, "stale artifacts can never reach a master": PARTIAL.** Publishing to the platforms is not gated on `masterCurrent` (P3 CR-02).

Suggested next step: `/gsd-code-review-fix 4`, covering the critical findings and the double-spend warnings at a minimum, then re-run verification. The human-verification items above still apply after the fixes.
