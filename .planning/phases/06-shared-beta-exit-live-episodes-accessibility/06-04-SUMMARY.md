---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 04
subsystem: provider-resilience
tags: [fault-injection, gemini, drill, scratch-instance, EPIS-05]
requires: []
provides:
  - startFaultServer (loopback Gemini stand-in)
  - assertNoProviderEndpointOverride (production refuses GOOGLE_GEMINI_BASE_URL / GOOGLE_VERTEX_BASE_URL)
  - scratch-instance CLI (start | stop | status) reusable by 06-12, 06-13, 06-14
  - provider-drill CLI (fault | live | report) and drillReport renderer
affects: [06-12, 06-13, 06-14]
tech-stack:
  added: []
  patterns: [SDK env override instead of a product fault hook, /proc/<pid>/environ check before signalling]
key-files:
  created:
    - server/testSupport/faultServer.ts
    - server/providerFault.test.ts
    - server/scratchInstance.ts
    - server/scratchInstance.test.ts
    - server/drillReport.ts
    - server/drillReport.test.ts
    - scripts/scratch-instance.ts
    - scripts/provider-drill.ts
  modified:
    - server/auth/startupGuards.ts
    - server/auth/startupGuards.test.ts
    - server.ts
key-decisions:
  - "No new production code path for fault injection: the drill uses the Gemini SDK's own GOOGLE_GEMINI_BASE_URL override, and production now refuses to start with it set (checked before getSql())."
  - "Drill expectations were not loosened: mismatches are recorded as findings."
requirements-completed: [EPIS-05]
duration: ~75 min
completed: 2026-12-19
---

# Phase 6 Plan 04: Provider fault-injection drill Summary

Free fault leg of the EPIS-05 drill runs end to end against a scratch instance; production refuses the SDK base-URL override; the fault leg found two real defects (see Drill findings). The live leg was not run (no keys, no paid calls, as instructed).

## Commits
- 89de574 feat(06-04): fault server and production refusal of Gemini base-URL override
- b0b623a feat(06-04): scratch studio instance tool with production-safety guards
- 430e73e feat(06-04): provider drill CLI, report renderer and fault-leg run

## What was built
- `server/testSupport/faultServer.ts`: 503/429/500/502/504/hang steps; records method, path (no query), and `hadApiKey` only.
- `assertNoProviderEndpointOverride` in `server/auth/startupGuards.ts`, called in `createApp()` before `getSql()`. Verified: `NODE_ENV=production GOOGLE_GEMINI_BASE_URL=... node --import tsx server.ts` exits 1 with "GOOGLE_GEMINI_BASE_URL is set".
- `server/scratchInstance.ts` + `scripts/scratch-instance.ts`: start/stop/status on `mustangmation_e2e_*` DB, temp data dir, free port (3100 refused). Stop reads `/proc/<pid>/environ` and checks PORT and DATA_DIR before any signal. `--reuse` disables dev-seeded accounts so a development-mode instance can restart in production mode. Repo `.env` is never read (`DOTENV_CONFIG_PATH=/dev/null`).
- `server/drillReport.ts` + `scripts/provider-drill.ts`: six fault cases, live leg (refuses unless all fault cases passed; free connectivity probe first; exactly two paid operations), report renderer with "Not exercised" list.
- Tests: providerFault (adapter classification: 503 overloaded after GEMINI_RETRY_ATTEMPTS requests, TTS 503/429 single request, paid timeout non-retryable), startupGuards, scratchInstance, drillReport. `npm test` 1137/1137, `npm run lint` and `npm run build` pass.

## Fault-leg run (kylo-ren, scratch instance, development mode, no keys)

| Case | Result | HTTP/job | Category | Retryable | Fault requests | Attempts | Spent | Elapsed |
|---|---|---|---|---|---|---|---|---|
| text-503 | PASS | 503 | overloaded | true | 3 | - | - | 6 s |
| text-429 | PASS | 429 | rate_limited | true | 1 | - | - | 0 s |
| text-timeout | FAIL | 504 | timed_out | true | 1 | - | - | 90 s |
| tts-503 | PASS | job failed | overloaded | true | 3 | 3 | no | 4 s |
| tts-429 | PASS | job failed | rate_limited | true | 3 | 3 | no | 4 s |
| tts-timeout | FAIL | job still running after 150 s (then cancelled by the harness) | - | - | 1 | 1 | no | 150 s |

## Drill findings (for the 06-13 checkpoint)
1. **A hung Gemini TTS call in a job never times out (real defect, not fixed here).** `runStage4TtsSynthesis` passes `signal` in the SDK request options when run as a job, and `@google/genai` ignores `timeout_ms` whenever an explicit `signal` is present (node_modules/@google/genai/dist/node/index.mjs ~line 21631). The job stayed `running` until the connection was closed (420 s in one run, when the harness gave up) and then logged category `failed`, reason `time_cap`, not `timed_out`. Expected: failed within ~90 s, retryable false, one attempt. The text path (no signal) does time out at 90 s. Fix direction: combine the job signal with `AbortSignal.timeout(90_000)` in the request options and make `paidGeminiError` distinguish a timeout abort from a user cancel (it currently treats any `signal.aborted` as a cancel). Left unfixed because it changes paid-call semantics and the plan says to report, not loosen.
2. **text-timeout provider-call log category is `failed`, not `timed_out`.** The HTTP response is correct (504, timed_out, retryable), but the `provider call` log line (and so any ledger counting by category) records `failed` because `categorizeProviderFailure` does not recognize the SDK's timeout error class.
3. The job view exposes no failure category, only `error.code`; the drill takes TTS category from the provider-call log.

## Deviations from Plan
- [Rule 3] The `--routing studio` option sets only voiceover/captions/sceneClips to studio (script/storyboard/publishing have no studio choice). Routing is written by direct SQL merge into `studio.admin_settings` in the scratch DB, not through the app's writer.
- [Rule 3] `pollJob` returns the non-terminal state after 150 s (and cancels the job) instead of throwing, so a hung job is recorded as a finding rather than aborting the run.
- drill-fault.json shows the two failures above; the CLI exited 1 as designed. `drill-fault.json` lived in the scratch state dir, which was deleted at cleanup; the case table above is the record.

## Not done
- Live leg (`provider-drill live`) and a rendered report were not run: no keys and no paid calls were allowed. The routing snapshot from the plan is for 06-13.

## Cleanup / production safety
Scratch instances `plan0604` and `plan0604-drill` were stopped and their databases and temp dirs removed. PID on :3100 (10513) unchanged; no `mustangmation_e2e_*` databases remain. The production checkout, `mustangmation` DB and :3100 were not touched.

## Self-Check: PASSED
Created files exist; commits 89de574, b0b623a, 430e73e present; lint, test (1137 pass) and build green.

## Post-wave fix (orchestrator, 7fe3fe0)
Drill findings 1 and 2 are fixed:
- **Finding 1, hung TTS job.** The job's TTS request now carries a 90 s deadline (`AbortSignal.any`). `paidGeminiError(..., timedOut)` maps that deadline to a paid timeout: spent, not retried, `possiblyAccepted`.
- **Finding 2, wrong log category.** `categorizeProviderFailure` now recognises the SDK's timeout classes by constructor name. Job cancels still log as `failed`.

The fault leg was re-run on scratch label `w1fix` and passed 6/6. `tts-timeout` now fails at 90 s. The scratch instance was stopped and cleaned up, and the prod :3100 PID was unchanged.
