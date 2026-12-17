---
phase: 02-transactional-storage
plan: 02
subsystem: storage
tags: [merge, per-item-writes, optimistic-concurrency, zod]
requires: []
provides:
  - per-item wire contract (src/types/storage.ts)
  - field model, three-way merge, workspace diff (pure, shared by browser/server/MCP)
  - parseItemValue and exported item schemas
affects: [02-03, 02-06, 02-11]
tech-stack:
  added: []
  patterns: [three-way per-field merge, tombstone-aware deletes, bounded LWW allowlist]
key-files:
  created:
    - src/types/storage.ts
    - src/utils/itemFields.ts
    - src/utils/itemFields.test.ts
    - src/utils/itemMerge.ts
    - src/utils/itemMerge.test.ts
    - src/utils/workspaceDiff.ts
    - src/utils/workspaceDiff.test.ts
  modified:
    - src/utils/workspaceSchema.ts
key-decisions:
  - "Exactly four LWW fields (run updatedAt, topic priority/bumpedReason, pillar topicRange), pinned by a test"
  - "Server-owned stage5.receipts is rejected on update and on create; diffWorkspace strips it from run creates"
  - "Field presence is read directly from the stored value (readField), so a writer and the store may use different list modes"
requirements-completed: [DATA-03]
duration: ~20min
completed: 2026-12-16
---

# Phase 2 Plan 02: Per-item write contract and merge Summary

Pure shared TypeScript defining per-item writes and three-way per-field merge (D-05..D-07), tested with 39 new node:test cases.

## Tasks
1. Wire types, item schemas, field model: 01afb51
2. mergeItem / rebaseItem: 7c46796
3. diffWorkspace / applyChanges / stripView: c92d708

## Deviations from Plan
None. Minor choices within discretion: `readField` and `listMode` are exported extras; `create` carrying `stage5.receipts` is rejected (T-02-07), with `diffWorkspace` stripping receipts and embedded audio from run creates so client syncs never trip it. No package.json change was needed (`src/utils/*.test.ts` glob already covers the tests).

## Gate results
- `npm run lint`: `tsc --noEmit` exit 0, no output
- `npx vite build`: `✓ built in 289ms`
- `npm test`: `# tests 180 / # pass 180 / # fail 0`
- `parseWorkspacePayload` behavior unchanged (existing server/storage tests pass)

## Known Stubs
None.

## Self-Check: PASSED
