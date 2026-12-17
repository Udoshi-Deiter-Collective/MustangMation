---
phase: 02-transactional-storage
status: issues_found
reviewed_at: 2026-12-17
base: 2120d43
head: 3253713
areas: [A storage core, B server/MCP, C client/e2e]
raw_counts: { critical: 5, warning: 18, info: 27 }
unique_counts: { critical: 3, warning: 18 }
---

# Phase 2 Code Review — consolidated index

Full findings live in 02-REVIEW-A.md, 02-REVIEW-B.md, 02-REVIEW-C.md. Duplicates are merged below.

## Critical (unique)
| ID | Also | Summary |
|----|------|---------|
| CR-1 | A-CR-01, C-CR-01 | Batch response cursor = global max(change_seq); client adopts it as feed cursor → other editors' changes since last poll are never seen (breaks D-08). |
| CR-2 | A-CR-02, B-CR-01 | `res.once('close')` releases in-progress idempotency key while handler still runs → same-key retry re-runs paid provider / double publish. |
| CR-3 | C-CR-02 | Rejected write / whole-batch 4xx reverts the entire item to baseline → concurrent edits to other fields lost without a draft. |

## Warnings (unique)
Server/storage: A-WR-01 (takeover fencing, heartbeat doesn't extend expiry, sweep deletes in-progress), A-WR-02 = B-IN-10 (pre-import snapshot outside lock), A-WR-03 = B-IN-06 (admin settings migration outside FIRST_START_LOCK; renames un-imported file), A-WR-04 (runtime role can write schema_migrations / setval sequences), B-WR-01 (post-payment 5xx releases key), B-WR-02 (import compact/expand applied to error replays), B-WR-03 (MCP EDIT_CONFLICT/isError results stored under key), B-WR-04 (no route-level replay-once / abort test), B-WR-05 = A-IN-06 (backup needs 2 connections → deadlock at pool max 1), B-WR-06 (settings refresh unordered/inconsistent), B-WR-07 (dotenv banner on mcp-stdio stdout; pre-existing).
Client: C-WR-01 (self-conflict when typing during in-flight save), C-WR-02 (setWorkspace from stale render state), C-WR-03 (only in-flight batch persisted; no beforeunload), C-WR-04 (storage keys shared across tabs), C-WR-05 (draft cap/notice loss), C-WR-06 (publish key deleted on 409 IN_PROGRESS; per-component keys), C-WR-07 (sync errors swallowed; non-JSON snapshot → infinite loading).

## Resolution
See 02-REVIEW-FIX.md.
