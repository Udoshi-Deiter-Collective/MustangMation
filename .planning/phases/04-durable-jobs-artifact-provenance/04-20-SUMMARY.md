---
phase: 04-durable-jobs-artifact-provenance
plan: 20
subsystem: docs
tags: [docs, jobs, provenance, retention, mcp, runbook]
requires: [04-14, 04-16, 04-17]
provides:
  - Phase 4 environment variables in .env.example
  - Job, approval and MCP contracts in HANDOFF.md
  - Jobs operations, Retention and Phase 4 rollout additions (not executed)
  - Durable jobs, Provenance and approvals, Retention architecture sections
affects: [HANDOFF.md, APPLICATION_ARCHITECTURE.md, .env.example, README.md]
key-files:
  modified: [.env.example, HANDOFF.md, APPLICATION_ARCHITECTURE.md, README.md]
requirements-completed: [JOB-01, JOB-03, JOB-05, JOB-06, JOB-07, PROV-01]
completed: 2026-12-18
---
# Phase 4 Plan 20: Phase 4 documentation Summary

Documentation-only: 21 job and retention env vars (values checked against `server/jobs/config.ts`), the job/approval REST routes and error codes, the MCP tool changes including the stdio-mode note, operator runbooks, architecture sections, and a "Phase 4 additions (not executed)" rollout list. No production action was taken.

## Commits
- dcb2954: .env.example, HANDOFF.md, README.md
- 05b5915: APPLICATION_ARCHITECTURE.md

## Documented as built (differs from plan text)
- Submit body uses `topicId` (not `topicCode`) and `then: 'render'`; response is `{ job, deduplicated, chained }`; list is `{ active, recent, olderCursor }` with `?before=` and `?topicId=`; approvals body is `{ stage, revision }`.
- `JobView.cancelledBy`; `/api/pipeline/tts` returns versioned `savedFilename` and falls back to the synchronous path when no live topic matches; scene-clip refresh no longer calls the provider.
- MCP: `waitSeconds` default 300, max 900, clips default 0; stdio returns the queued job and needs a web process with `JOB_WORKER_ENABLED=true` on the same database.
- Retention audit `bytesFreed` is 0; Gemini TTS is not abortable mid-call; raw Gemini PCM is saved as-is with null duration (noted in code summaries, only the abort limit is in the runbook).
- Config clamps (e.g. `RETENTION_JOB_DAYS` min 7) follow code.

## Deviations from Plan
- Worktree was on an older base; reset to 139c377 before work (no commits lost).
- The new test commands are described generically: `server/retention.test.ts`, the job load/restart tests and `e2e/jobs.spec.ts` are being added by parallel plans 04-18/04-19, so HANDOFF names only files that exist plus "as they are added".

## Verification
Plan grep checks pass; `npm run lint` clean; `npm test` 803 pass / 0 fail; `npm run build` OK. `VITE_` count in `.env.example` unchanged (2).

## Known Stubs
None.

## Self-Check: PASSED
