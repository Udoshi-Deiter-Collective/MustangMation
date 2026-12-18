---
phase: 04-durable-jobs-artifact-provenance
plan: 17
subsystem: mcp
tags: [mcp, jobs, idempotency, approvals]
requires: [04-09, 04-15]
provides:
  - MCP tools render_master_mp4, synthesize_voiceover, generate_scene_clip backed by the job service
  - MCP tools get_job, list_jobs, cancel_job (all 'editor')
  - save_storyboard records an approval with source 'mcp'
affects: [04-20, 04-22]
key-files:
  modified: [server/mcpServer.ts, server/mcpServer.test.ts, server/headlessRenderer.integration.ts]
decisions:
  - "Submission runs inside runIdempotentTool (lockSeconds 30); waiting runs outside it, so a retried key returns the same job and a long wait never holds the key"
  - "Refused submits (4xx, e.g. NARRATION_STALE) are returned as markers and not stored, so the key is released and the agent can fix and retry"
  - "mcp-stdio passes noJobRuntime: job tools never wait there and return the queued job with a message that the web server runs it"
requirements-completed: [JOB-01, JOB-02, JOB-04, PROV-01, PROV-02]
completed: 2026-12-18
---

# Phase 4 Plan 17: MCP on the job service Summary

Agents now start renders, voiceovers and scene clips through the same job service as the UI (same dedup, `force` New take, stale-narration refusal, audit), wait up to `waitSeconds` (default 300, max 900; clips default 0), and follow, list or cancel jobs.

## Commits
- feat(04-17): run MCP render, voiceover and clip tools as durable jobs
- test(04-17): prove the MCP render path through the job runtime with real FFmpeg

## Behaviour
- Render success returns the `MasterRenderResult` fields (filename, report, downloadUrl) plus `jobId` and `artifactVersionId`; isError when a hard QA check fails. Voiceover returns `{ topicCode, voice, filename, downloadUrl, generatedAt, jobId, artifactVersionId }` (absolute `savedPath` removed). Failed/interrupted/cancelled jobs are error results with code and jobId.
- `renderWorkspaceMaster` and `runStage4TtsSynthesis` are no longer referenced by `mcpServer.ts`; `renderWorkspaceMaster` stays exported until 04-22.
- `save_storyboard` with `verificationStatus: 'approved'` calls `grantApproval(source: 'mcp')` after the commit; a failure is logged and reported as `approvalRecorded: false`.
- Bearer auth is untouched (constant-time). Only fakes and local FFmpeg are used; no paid provider calls.

## mcp-stdio note (for 04-20 docs)
mcp-stdio runs no job runtime. In stdio mode job tools skip waiting and return the queued job with the message that mcp-stdio runs no job worker and the studio web server runs it; use `get_job` to follow. If the web server is not running against the same database, the job stays queued.

## Verification
`npm run lint` clean; `npm test` 795/795; `npm run build` ok; `npm run test:render` 13/13 (including the 65-second MCP fixture through a job runtime, asserting `_master_v1` filename, one render_artifacts row and one active master version).

## Deviations from Plan
- The worktree was created from an older base; reset to 857eb84 per instructions (no commits lost).
- `generate_scene_clip` also accepts `force`/`prompt` as in the plan's schema; no deviations otherwise.

## Known Stubs
None.

## Self-Check: PASSED
