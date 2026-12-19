---
phase: 05-editorial-integrity-measured-file-qa
fixed_at: 2026-12-19
review_path: .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW.md
fix_scope: critical_warning
parts:
  - 05-REVIEW-FIX-part1.md
  - 05-REVIEW-FIX-part2.md
  - 05-REVIEW-FIX-part3.md
findings_in_scope: 22
fixed: 23
skipped: 0
iteration: 1
status: all_fixed
---

# Phase 5 Review Fix (combined)

The review flagged 2 critical and 20 warning findings, and all 22 are fixed. A 23rd fix (P1 follow-up) closes a gap that the part-1 fixer found and the part-2 fixer owned. Each fix is its own commit. Per-finding detail is in the part files.

| Part | In scope | Fixed | Notes |
|------|----------|-------|-------|
| 1: claims/provenance server, gate, SSRF | 7 W | 7 | WR-01 (gate trusts only the server version row; adds `MASTER_NOT_RECORDED`). WR-02 (`relatedVideoLink` hashed; revision tag `claims-2`, so **all existing claims sign-offs go stale once**). WR-03 (sign-off current only while no flag is open). WR-06 (adds `TOO_MANY_ACKNOWLEDGEMENTS`). |
| 2: measured QA, captions, render | 2 C + 7 W | 9 + 1 | CR-01: onset now measured on 3–6 kHz with a 10 ms window, pluck rejection, and "not measured" instead of a passing 0. CR-02: proof requires `proof`-role text. WR-05 adds `TIMINGS_NOT_REPRODUCIBLE` (409) for edits against a regenerated paid take. P1 follow-up: Re-run QA takes its source from the version row only. |
| 3: client + e2e | 6 W | 6 | WR-01 (identity-keyed citation edits). WR-02 (per-stat patch merged at write). WR-03 (duplicate URL). WR-04 (no stale stage4 write-back). WR-05 (sign-off disabled until the sync queue drains). WR-06 (`claims.spec` owns its own topic and is retry-safe). |

Also fixed: the pre-existing date-boundary bug in `server/auth/audit.test.ts`. The test now takes "today" from the database session.

## Needs human verification

- **Gate trust logic.** Check P1 WR-01 and WR-03.
- **Client state handling.** Check P3 WR-01, WR-02, WR-04 and WR-05.
- **Onset thresholds.** They were tuned on flite narration plus the studio bed across 35 masters. Confirm them on a real paid-voice master.
- **`TIMINGS_NOT_REPRODUCIBLE`.** It currently shows as a generic error toast.

## Gates after merge

| Check | Result |
|-------|--------|
| `npm run lint` | clean |
| `npm test` | 1123/1123 |
| `npm run build` | OK |
| `npm run test:render` | 35 pass, 1 skip (flite) |
| `npm run test:e2e` | 39/39 |
