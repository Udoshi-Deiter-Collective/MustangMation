---
phase: 04-durable-jobs-artifact-provenance
verified: 2026-12-18T19:10:00Z
status: gaps_found
score: 6/7 must-haves verified (5/5 roadmap success criteria; goal truth "never double-spends" partial)
overrides_applied: 0
re_verification:
  previous_status: gaps_found
  previous_score: "5/5 criteria (verifier) overridden to gaps_found by orchestrator addendum"
  gaps_closed:
    - "P1 CR-01: lease recovery at boot only (SC2 orphaned locks)"
    - "P2/P3 CR-01: fabricated migrated approvals; render gate accepted an approval with no approver"
    - "P3 CR-02: stale master could be published to platforms"
    - "P1 WR-02 / P2 WR-04: handlers re-derived inputs and paid routing at run time"
    - "P1 WR-03 / P2 WR-06: spend persisted lazily; inline render TTS stacked SDK retries"
    - "P1 WR-05: failed paid job retried without confirmation or audit"
    - "P1 WR-08 / P2 WR-05: providerFetch paid timeout treated as retryable"
    - "P2 WR-08: compat TTS route released Idempotency-Key on cancelled/interrupted"
    - "P3 WR-07: voiceover New take could be sent twice"
    - "P3 WR-01: no re-approve affordance after the ledger flags re-approval"
  gaps_remaining: []
  regressions: []
  new_gaps:
    - "Gemini SDK timeout on a paid job is still auto-retried (same class as P1 WR-08 / P2 WR-05, on the path the fix did not cover)"
gaps:
  - truth: "Goal: long-running work never double-spends (D-07: a paid call that may have been accepted is never auto-resubmitted)"
    status: partial
    reason: >-
      The WR-08 / P2 WR-05 fix made a paid-request timeout count as spent and non-retryable, but only inside
      providerFetch (Runway, Veo-via-Runway, ElevenLabs, Deepgram). Gemini TTS goes through the Google SDK, not
      providerFetch. classifyGeminiFailure maps any timeout to {category: 'timed_out', retryable: true}; geminiError
      carries that through without possiblyAccepted and without markIdempotencySpent(). The job runtime then sees
      spent=false + retryable=true and auto-retries the paid synthesis up to JOB_RETRY_MAX_ATTEMPTS (default 3).
      Spot-check on HEAD: classifyJobFailure(geminiError(RequestTimeoutError)) -> retryable true; decideRetry(spent=false)
      -> {retry: true, reason: 'retryable'}. Affects the tts job and the inline narration inside a render whenever Admin
      routes voiceover to Gemini (default routing is 'studio', so the default path is unaffected).
    artifacts:
      - path: "server/geminiPolicy.ts"
        issue: "lines 69-72: timeout classified retryable: true with no possiblyAccepted"
      - path: "server/providerClient.ts"
        issue: "lines 534-541: geminiError passes retryable through; never marks spend for a paid post-send timeout"
      - path: "server/pipelineService.ts"
        issue: "line 513: Gemini TTS interaction .catch(geminiError) is the paid call used by tts.ts:183 and headlessRenderer.ts:203-206 (purpose 'job')"
      - path: "server/jobs/retryPolicy.ts"
        issue: "lines 42-48 and 87-92: provider error retryable flag + spent=false -> auto-retry"
    missing:
      - "When a Gemini TTS call made with purpose 'job' (or any paid Gemini synthesis) fails with timed_out, call markIdempotencySpent() and rethrow as retryable: false, possiblyAccepted: true with the same 'may have accepted this request' copy providerFetch uses"
      - "Regression test: a paid tts job whose synthesize rejects with a Gemini RequestTimeoutError ends failed with spent_at set, is not requeued, and a retry requires confirmPaid (mirror sceneClipHandler/providerFetch WR-08 tests)"
human_verification:
  - test: "UAT 3-10 in 04-HUMAN-UAT.md: render survives reload; SIGKILL+immediate restart during a render releases the job within ~45 s; tray cancel with focus handling; duplicate submit joins the running job; another editor cannot cancel; approval chain names the approver; narration edit stale alert and Regenerate-then-render; stale master cannot be published (Stage 5, per-platform, Catalogue quick publish, Mark published)"
    expected: "As written in 04-HUMAN-UAT.md checklist items 3-10"
    why_human: "Operator-observed behaviour on a real restarted process and real browser; automated equivalents (restart.integration.ts, e2e/jobs.spec.ts, e2e/approvals.spec.ts) pass but the checklist was deferred to a human by the user"
  - test: "UAT 11: visual and screen-reader pass against 04-UI-SPEC.md (indicator, tray, inline panels, cancel/paid-retry/New take alertdialogs, approval chain, stale-narration alert)"
    expected: "Dark theme tokens, 40 px targets (Download 32 px row action), job start/finish announced once each, dialogs announced as alert dialogs"
    why_human: "Visual fidelity and assistive-technology behaviour are not verifiable by grep or Playwright assertions"
  - test: "Decisions to confirm from 04-REVIEW-FIX.md: legacy shared MCP token can no longer approve (403 APPROVER_REQUIRED); paid render in flight at a crash is interrupted, not rerun; Gemini PCM wrapped as little-endian WAV (listen to first real Gemini take); WR-06 pin takeover by another editor's job"
    expected: "Developer accepts or reverses each behaviour change"
    why_human: "Product/policy decisions, not code defects"
  - test: "Production rollout on kylo-ren after the Phase 3 PR #14 D-24 runbook: apply 0005 and 0006 as the owner role, set JOB_RECOVERY_INTERVAL_SECONDS / JOB_MAX_RECOVERIES if non-default, then one cancel, one restart-during-render, one duplicate submit on the real host"
    expected: "assertSchemaCurrent passes; jobs resume or fail cleanly; no second provider call"
    why_human: "Environment step on the production host; never run by an agent"
---

# Phase 4: Durable Jobs and Artifact Provenance Verification Report

**Phase Goal:** Long-running work survives restarts and never double-spends, and stale artifacts can never reach a master.
**Verified:** 2026-12-18T19:10:00Z (HEAD 81b865f, branch `feature/phase-04-durable-jobs`)
**Status:** gaps_found (one narrow double-spend path; all three review criticals and all six named double-spend warnings are fixed)
**Re-verification:** Yes, after the 30-commit code-review fix pass (f5740e3..daa3e83)

## Re-verification: What Changed Since gaps_found

The orchestrator addendum set gaps_found for three critical defects and six double-spend warnings. Each one was re-checked against the code on HEAD, not the fix report:

- **All three criticals are closed.** The failure scenario in each review finding can no longer happen. Evidence is in the next table.
- **All six named double-spend warnings are closed.**
- **P3 WR-01 is closed.** The re-approve affordance exists, and the render gate follows the ledger.
- **One new gap, of the same class as WR-08.** The paid-timeout fix lives only inside `providerFetch`. The Gemini TTS path does not go through `providerFetch`, so a paid Gemini timeout is still auto-retried. The review missed this because P2 WR-05 assumed that "the Gemini path does not retry timeouts". That holds only for SDK-level retries. The job runtime still retries, because `geminiError` reports the timeout as retryable.

## Critical Defects: Re-checked on HEAD

| ID | Failure scenario from review | Now | Evidence (file:line) | Covering test |
|----|------------------------------|-----|----------------------|---------------|
| P1 CR-01 | A restart inside the 30 s lease leaves the job `running` forever; it holds a concurrency slot and wedges the serial queue | CLOSED | `runtime.ts:119-142`: the periodic `scheduleSweep`/`sweep` calls `recoverJobs` every `recoveryIntervalMs` (`config.ts:43`, default 10 s) and is started in `start()` at `runtime.ts:365`. `excludeIds` holds the instance's own live runs. `recovery.ts:85-125`: under the advisory lock, it takes expired leases only. `repository.ts:244-246`: claim counts only `locked_until >= now()`, so a dead lease holds no slot. A lost outcome write (`runtime.ts:342-346`) is also healed: `finalize` drops the run, and the sweep requeues it once the lease lapses. | `restart.integration.ts` (starts the replacement before SIGKILL and asserts healing in under lease + sweep + 4 s, `:42-77`); `runtime.test.ts:305` ("…still-live lease is recovered once the lease lapses (CR-01)"); `runtime.test.ts:328`; `repository.test.ts:186` |
| P2 CR-01 / P3 CR-01 | Per-topic adoption mints a `migrated` approval on every first UI approval. A bare `verificationStatus: 'approved'` opens the render gate with no named approver. | CLOSED | `adoption.ts:181`: the migrated insert is gated on `opts.migrateApproval`. Only marker-guarded boot adoption passes `true` (`adoption.ts:204-213`); per-topic `adoptTopicIfNeeded` passes `false` (`:235`). Import-only path: `adoption.ts:248-261`, called inside the admin import tx (`workspaceImport.ts:61`). Gate: `chain.ts:126-131`, where no row means not approved, and a row needs `approved_by` or `source='migrated'`. `approvals.ts:67-75` refuses a principal with no person behind it (403 `APPROVER_REQUIRED`). MCP `save_storyboard` approve commits with the save or not at all (`mcpServer.ts:1378-1408`). The client makes no optimistic write (`App.tsx:639-674`). The only `insert into studio.approvals` sites are these three. | `chain.test.ts:219`, `:237`; `adoption.test.ts:189`, `:200`; `approvals.test.ts:29`; `routes.test.ts:110`, `:131`; `mcpServer.test.ts:1032` |
| P3 CR-02 | "Publish to all" and per-platform publish ignore `masterCurrent`; no server check | CLOSED | `publishGate.ts`: a studio render must be the active master with `masterCurrent === true` and QA not failed. Both publish routes call it before any platform call (`pipelineRoutes.ts:615`, `:640`). These are the only callers of `publishEpisodeTo*`, and MCP has no publish-to-platform tool. Client fails closed: `productionRun.ts:224` `masterPublishState`, used by `Stage5PublisherMonitor.tsx:130`, `CatalogueQuickPublishButton.tsx:21` and Mark published (`App.tsx:1259-1261`). | `pipelineRoutes.test.ts:349` (409 and no platform call); `publishGate.test.ts:49`, `:70`; `productionRun.test.ts:139`, `:151` |

## Double-Spend Warnings: Re-checked on HEAD

| ID | Now | Evidence (file:line) | Covering test |
|----|-----|----------------------|---------------|
| P1 WR-02 / P2 WR-04 (run-time drift from the fingerprint) | CLOSED | TTS: `prepare` freezes the provider (`tts.ts:84-106`). `run` recomputes the fingerprint and throws `NARRATION_STALE` before any provider call (`tts.ts:175-180`). The fingerprint covers narration, provider, model, voice, style and voiceId (`revisions.ts:58-70`). Render: routing and the awaited voiceover are frozen in `prepare` (`render.ts:121-140`), and `run` refuses `RUN_CHANGED` on any difference (`render.ts:176-185`). The frozen routing is passed to the renderer (`render.ts:209`; `headlessRenderer.ts:197`). `currentMasterInputs` uses the routed provider. | `ttsHandler.test.ts`, `handlers/render.integration.ts`, `chain.test.ts:288` |
| P1 WR-03 / P2 WR-06 (lazy spend; SDK retries stacked) | CLOSED | `idempotencySpend.ts:30-35`: `onSpent` fires on the first spend. The runtime writes `spent_at` immediately (`runtime.ts:186-211`, `:254-257`). The renderer awaits `markSpent` after paid narration and captions (`headlessRenderer.ts:203-207`, `:233-234`) with `purpose: 'job'`, so the SDK does not retry (`geminiPolicy.ts:21`). Shutdown honours in-memory spend (`runtime.ts:151-170`). `render.recover` reruns a paid render only from queued, or from narration when the voice is free (`render.ts:159-164`). | `runtime.test.ts:369`, `:392`; `recovery.test.ts:156` |
| P1 WR-05 (failed paid job retried silently) | CLOSED | `service.ts:194`: `needsConfirm` covers interrupted, `spentAt !== null` and an unresumed task id. A missing `confirmPaid` gets 409 `JOB_RETRY_CONFIRM_REQUIRED`, and a `job.retried` audit row is written in the enqueue tx (`:205-215`). | `service.test.ts:247` |
| P1 WR-08 / P2 WR-05 (paid timeout retried) | CLOSED for `providerFetch` (see the new gap for Gemini) | `providerClient.ts:376-391`: a paid timeout, reset or cancel after send runs `markIdempotencySpent()` and throws non-retryable with `possiblyAccepted`. The Runway submit awaits `markSpent` (`sceneClip.ts:149-158`). Veo goes through Runway. | `providerFetch.test.ts`, `sceneClipHandler.test.ts` |
| P2 WR-08 (compat route releases the key) | CLOSED | `pipelineRoutes.ts:90-105`: cancelled and interrupted return a terminal 409. Paid and accepted failures run `markIdempotencySpent()`, so the key is stored. A 202 is stored as `jobRef` and re-read on replay (`:206-217`). | `pipelineRoutes.test.ts:397` |
| P3 WR-07 (New take sent twice) | CLOSED | A per-topic `ttsSubmitLock` (`App.tsx:209`, `:451-469`; `inFlightLock.ts`) tracks the new job before releasing. `requestVoiceover` keeps the controls busy (`Stage4VideoProducer.tsx:319-327`). New take awaits (`:1037`), and `JobControlPanel.confirmTake` stays busy until the server answers (`JobControlPanel.tsx:78-90`). | `inFlightLock.test.ts` |

Related warnings checked: P1 WR-01, WR-04, WR-06, WR-07 and WR-09 are present as described. Key sites are `repository.ts:396-407`, `runtime.ts:94-101`, `service.ts:137-150` and `recovery.ts:108-109`. Tests: `repository.test.ts:376`, `runtime.test.ts:424`, `service.test.ts:132`, `recovery.test.ts:120` and `:172`.

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | SC1: renders, clips and TTS show ID, status and progress in the UI and via MCP; cancel discards the partial artifact | VERIFIED | Routes `jobs/routes.ts:36-76`; MCP `get_job`, `list_jobs`, `cancel_job` and the job-backed submit tools (`mcpServer.ts:160-228`); UI `JobStatusPanel`, `JobsTray`, `JobsIndicator`, `JobControlPanel`, `SceneClipControls`; render cancel runs `cancelVersion` (`render.ts:258`); `e2e/jobs.spec.ts` |
| 2 | SC2: after a restart, in-flight jobs resume or fail cleanly with no orphaned locks; a duplicate submission returns the existing job with no second paid call | VERIFIED | CR-01 closed (above); boot recovery `server.ts:86` plus the periodic sweep; recovery limit (0006, `recovery.ts:108-109`); dedup unique index, `reuseSucceeded`, WR-07 reactivation; `restart.integration.ts`, `dedup.test.ts`, `e2e/jobs.spec.ts:179` |
| 3 | SC3: retryable failures back off within bounds; non-retryable ones stop with an actionable message; the load test does not crash the server | VERIFIED | `retryPolicy.ts:76-92` (attempts, jitter, total cap); `load.integration.ts` in `test:render` (15/15 per fixer). See truth 6 for the Gemini classification, which is a double-spend issue, not a bounds issue. |
| 4 | SC4: editing voiceover text invalidates the saved voiceover; the renderer refuses stale narration | VERIFIED | `render.ts:101-103` `NARRATION_STALE` at prepare and again in run (`:173`); TTS run refusal `tts.ts:175-180`; `e2e/approvals.spec.ts:63`, `:83` |
| 5 | SC5: the master records storyboard, voiceover and caption revisions; upstream edits invalidate only dependents; the UI shows re-approval; expired and failed artifacts are purged on schedule | VERIFIED | `render.ts:190-195` reserves the version with `{storyboard, voiceover, captions, visuals, input}` revisions; `chain.ts` dependent-only invalidation; Stage 4 `showStoryboardAction` (`Stage4VideoProducer.tsx:797`) and `renderBlocker` ledger state (`productionRun.ts:193-198`); `retention.ts:97-107`, scheduler `server.ts:120`; `e2e/approvals.spec.ts:116`, `:141` |
| 6 | Goal: never double-spends | PARTIAL | All six named paths closed. **Remaining:** a paid Gemini TTS timeout is auto-retried (see Gaps). |
| 7 | Goal: stale artifacts can never reach a master or a platform | VERIFIED | Render refuses stale narration and changed inputs (`render.ts:99-103`, `:176-185`); the server publish gate (`publishGate.ts`) refuses non-current masters for every caller |

**Score:** 6/7 (5/5 roadmap success criteria; one goal-level truth partial)

### Key Link Verification

| From | To | Via | Status |
|------|----|-----|--------|
| `server.ts` | `runtime.start()` → `scheduleSweep` → `recoverJobs` | periodic timer | WIRED (`runtime.ts:365`, `:135`) |
| publish routes | `assertMasterPublishable` → `computeProvenance.masterCurrent` | await before `publishEpisodeTo*` | WIRED (`pipelineRoutes.ts:615`, `:640`) |
| render prepare/run | `isStoryboardApproved` → `storyboardGate` | ledger row with approver | WIRED (`render.ts:99`, `chain.ts:133-139`) |
| providers | `markIdempotencySpent` → `SpendState.onSpent` → `markJobSpent` | eager write | WIRED (`idempotencySpend.ts:35`, `runtime.ts:186-211`) |
| Gemini TTS (paid) | spend marking on post-send timeout | none | NOT_WIRED (the gap) |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Full unit suite on scratch host-PG17 DBs | `npm test` (`DATABASE_URL` unset; harness `mustangmation_test_*`) | 868/868 pass, 0 fail, 42 s | PASS |
| Gemini paid timeout classification in a job | `tsx` script: `decideRetry(classifyJobFailure(geminiError(RequestTimeoutError)), spent=false)` | `{category:'timed_out', retryable:true, possiblyAccepted:null, decision:{retry:true}}` | FAIL (gap) |
| Fix commits present on branch | `git log f5740e3^..HEAD`, `git cat-file -e` on 17 cited SHAs | 30 `fix(04)` commits; all cited SHAs exist | PASS |

Gates the verifier did not re-run, relied on from the orchestrator and fixer: lint, build, `test:render` (15/15) and e2e (35/35). No live provider calls were made, and neither production (:3100) nor its database was touched.

### Requirements Coverage

| ID | Status | Evidence |
|----|--------|----------|
| JOB-01 | SATISFIED | Job routes, MCP tools, UI panels, polling store |
| JOB-02 | SATISFIED | Cancel route and `cancel_job`; abort-aware handlers; `cancelVersion`; cancel wins over requeue (WR-01) |
| JOB-03 | SATISFIED | Boot recovery plus periodic sweep; dead leases free their slots; recovery limit; `restart.integration.ts` |
| JOB-04 | SATISFIED | Fingerprint uniqueness, frozen inputs (WR-02), superseded-take reactivation (WR-07), compat key retention (P2 WR-08), client in-flight lock (P3 WR-07) |
| JOB-05 | PARTIAL | Bounded backoff and actionable stops verified. A paid Gemini timeout is classed retryable, which breaks the "retry only where retryable" intent under D-07 (gap). |
| JOB-06 | SATISFIED | `load.integration.ts` |
| JOB-07 | SATISFIED | `retention.ts` scheduler; never purges active, published or live-job versions |
| PROV-01 | SATISFIED | Master version revisions; publish gate |
| PROV-02 | SATISFIED | Narration fingerprint; render and TTS refusals |
| PROV-03 | SATISFIED | Dependent-only invalidation; attributed-ledger gate; Stage 4 re-approve action |

No orphaned requirement IDs. REQUIREMENTS.md checkboxes still read Pending, so the orchestrator should flip them on merge.

### Anti-Patterns / Residual Notes (non-blocking)

| File | Line | Note | Severity |
|------|------|------|----------|
| `server/provenance/publishGate.ts` | 34-36, 49-53 | `isExternalRun` trusts `run.origin` / `masterRender.source` from the workspace, so an editor who rewrites `origin` to `external` reduces the gate to the active-filename check. This needs deliberate tampering by an authorized editor, not accidental staleness. | Info |
| `server/jobs/handlers/render.ts` | 176-178 | Jobs queued before frozen routing existed fall back to the current routing. Transitional only. | Info |
| `src/App.tsx` | 484 | Synthetic `stage3` seed with `'approved'` (IN-04, out of scope). The gate ignores it without a ledger row. | Info |

## Gaps Summary

There is one gap, and it is the same root cause as the closed P1 WR-08 / P2 WR-05 finding, on a provider path that fix did not reach.

**The path.** When Admin routes voiceover to Gemini, a TTS job (or a render's inline narration) whose Gemini call hits the 90 s client timeout is auto-retried:
- `geminiPolicy.ts:69-72` classifies the timeout as `retryable: true`.
- `geminiError` (`providerClient.ts:534-541`) never marks spend.
- `decideRetry` (`retryPolicy.ts:87-92`) therefore retries it, up to 3 attempts by default.

Google may have completed and billed the original request. The fix pass's own rule says that a paid request that times out after sending counts as spent and is never auto-retried. D-07 lists auto-retryable failures as "connection errors, 429, and 5xx on submit", and does not list timeouts.

**The blast radius is small:**
- The default voiceover routing is `studio`, which is free.
- Gemini TTS is cheap.
- 90 s TTS timeouts are rare.

It still contradicts "never double-spends".

**The fix is small.** For paid Gemini synthesis with purpose `job`, mark spend on `timed_out` and rethrow it as non-retryable with `possiblyAccepted`. Add a handler-level regression test.

**This may be intentional.** D-07 defines "accepted" as "a task ID was issued or audio was returned", and under that definition a Gemini timeout counts as pre-acceptance. If you rule that this is acceptable, add the following to this file's frontmatter and re-run verification:

```yaml
overrides:
  - must_have: "Goal: long-running work never double-spends (D-07: a paid call that may have been accepted is never auto-resubmitted)"
    reason: "Gemini TTS timeouts are treated as pre-acceptance under D-07's definition (no audio returned); cost exposure is bounded to JOB_RETRY_MAX_ATTEMPTS cheap TTS calls on opt-in Gemini routing"
    accepted_by: "{name}"
    accepted_at: "{ISO timestamp}"
```

With the gap fixed or overridden, status becomes `human_needed` on the four human-verification items in the frontmatter, which are UAT 3-11, the four behaviour-change decisions and the kylo-ren rollout.

---

_Verified: 2026-12-18T19:10:00Z_
_Verifier: Claude (gsd-verifier)_
