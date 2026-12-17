---
phase: 02-transactional-storage
status: all_in_scope_fixed
fixed_at: 2026-12-17
head: 8da73d4
---

# Phase 2 Review Fix — consolidated

Details per finding: 02-REVIEW-FIX-SERVER.md (22 fixed) and 02-REVIEW-FIX-CLIENT.md (15 fixed). No finding judged invalid.

- CR-1 (feed cursor skip): fixed client-side (1670fe4); batch writes never advance the cursor. Regression: unit test + live two-editor e2e without reload (fails with bug reintroduced).
- CR-2 (key released on disconnect): fixed (0cb2c33, 089f02a); key lives for handler lifetime; post-payment failures replay instead of re-paying. Route-level replay-once tests on 11 paid routes + client-abort + spent-5xx (stub providers).
- CR-3 (whole-item rollback): fixed (eae9f0a); only the rejected write's fields roll back.

## Merged gates (8da73d4)
lint 0 errors · vite build OK · npm test 385/385 ×2 (real PG 17) · test:render 5/5 · provisioning rehearsal 26 PASS / 0 FAIL · Playwright 17/17 · concurrent-editors 4/4 ×2 more · no leftover test DBs/roles.

## Deferred (Info)
A-IN-01, A-IN-02, A-IN-04, B-IN-02, B-IN-03, B-IN-04, B-IN-08, B-IN-11, C-IN-02, C-IN-05, C-IN-07.

## Operator-relevant changes (kylo-ren cutover)
- Migration 0002 added (idempotency owner column) — build refuses to start until `npm run db:migrate` applies it.
- provision.sql now reads passwords via `\getenv` → requires psql ≥ 15 on the provisioning host.
- Browser outbox storage moved to `mustangmation_studio_outbox_v3:<page>`; old pending_v2/drafts_v1 keys migrated once.
- Known limitation: MCP EDIT_CONFLICT retry regenerates (re-pays); documented in code.
