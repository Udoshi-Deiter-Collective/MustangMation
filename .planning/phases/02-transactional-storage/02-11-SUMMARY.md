---
phase: 02-transactional-storage
plan: 11
subsystem: mcp
tags: [mcp, postgres, idempotency, renderer, stdio]
requires: [02-03, 02-04, 02-07]
provides:
  - DB-backed MCP tools/resources (10 save sites via commitWorkspaceEdit) with optional idempotencyKey on 12 tools
  - DB-backed renderWorkspaceMaster with render-input expectations and render artifact recording
  - stdio MCP boot against the database
key-files:
  modified: [server/mcpServer.ts, server/mcpServer.test.ts, server/headlessRenderer.ts, server/headlessRenderer.integration.ts, mcp-stdio.ts]
requirements-completed: [DATA-03, DATA-04]
completed: 2026-12-16
---

# Phase 2 Plan 11: MCP and renderer on the repository Summary

Every MCP write (6 pipeline tools + 4 PR #9 save_* tools) now reads `readSnapshot` and commits with `commitWorkspaceEdit(sql, snapshot, stripView(...))`; same-field clashes return an `EDIT_CONFLICT` error result (with correlationId and a "Re-read the workspace ... call the tool again" message) and nothing is saved. Mutating tools accept `idempotencyKey` via `runIdempotentTool('mcp.<tool>')`.

## Commits
- renderer: DB-backed `renderWorkspaceMaster` (pre-render stale check, `RENDER_INPUT_FIELDS` expectations, atomic write, `recordRenderArtifact` source `studio-render`)
- MCP + stdio + tests (one commit; tasks 2 and 3 touch the same file and were implemented together)

## Gate results
- `npm run lint`: tsc --noEmit clean
- `npx vite build`: built in 321ms
- `npm test` (real PG): tests 295, pass 295, fail 0
- `npm run test:render` (ffmpeg present): tests 5, pass 5, fail 0
- `grep -c saveWorkspaceToDisk server/mcpServer.ts` = 0; no workspace file-store use left in server/ outside storage
- stdio smoke on scratch DB mustangmation_test_<epoch>_ab12cd34 (migrated via `npm run db:migrate`): initialize, tools/list (14 tools) and list_topics returned; stdout carried exactly 3 JSON-RPC lines, logs on stderr, exit 0. DB dropped; no `mustangmation_%` databases remain.

## Decisions
- MCP builds an in-memory `PipelineWorkspaceState` from the snapshot with throwaway view fields (`activeTopicId` = first topic); never persisted (stripView). Summary resource drops `activeTopicId`.
- Renderer 409 check happens before rendering (caller run vs stored run) and after (only the 5 render-input fields); the artifact row is recorded even when the write-back loses.
- stdio: in-flight calls are awaited before closing the pool on stdin close; boot failure writes to stderr and exits 1; no backup scheduler.
- `mcpTestHooks.beforeCommit` is a test-only seam (empty in production).

## Deviations from Plan
- Worktree started at a3310b7; reset --hard to 7ad7aeb as instructed.
- Tasks 2 and 3 were committed together (same files, shared helper); all Task 3 behaviours have tests.
- tools/list reports 14 tools (plan text said 16); 12 mutating tools carry idempotencyKey as specified.

## Known Stubs
None.

## Self-Check: PASSED
