---
phase: 06-shared-beta-exit-live-episodes-accessibility
fixed_at: 2026-12-19
review: 06-REVIEW.md
findings_in_scope: 22
fixed: 16
deferred: 6
status: all_warnings_fixed
parts:
  - 06-REVIEW-FIX-partA.md
  - 06-REVIEW-FIX-partB.md
---

# Phase 6 Review Fix (combined)

All 9 warnings are fixed. Seven info items are fixed (A-IN-02/03/04/05/06, B-IN-02, B-IN-05), and B-IN-05 only in part. Six info items are deferred, with reasons in the part reports:
- A-IN-01: NODE_ENV guard inversion.
- A-IN-07: tagging cancel errors.
- B-IN-03: deciding between toast and announcer channel.
- B-IN-04.
- B-IN-06.
- the B-IN-05 remainder.

| Finding | Fix |
|---|---|
| A-WR-01 | The scratch tool refuses a real key combined with `--gemini-base-url`, and any non-loopback base URL |
| A-WR-02 | A partial-start failure removes only what that start created; the label stays reusable |
| A-WR-03 | bind-mount-check.sh also requires `/.dockerenv` and hostname `second-machine` |
| A-WR-04 | The live drill leg always stops its keyed scratch instance, in `finally` |
| B-WR-01 | Per-politeness announcement queue: no lost messages; timer-based, so it works in background tabs |
| B-WR-02 | JobsIndicator takes its baseline only after the jobs store loads |
| B-WR-03 | The keyboard spec's final publish-ready assertion can fail |
| B-WR-04 | Stage-heading focus moves only on user navigation, with a bounded h1 mount retry |
| B-WR-05 | Word-timing table sits in a focusable labelled scroll region with a visible compact header; 390px axe scan |

## Gates on the merged tree (2c52685)

| Gate | Result |
|---|---|
| npm run lint | clean |
| npm test | 1181 pass, 0 fail |
| npm run build | OK |
| npm run test:render | 36/36 on 4 runs; 1 failure on the first run right after the unit suite was not reproduced (unidentified; noted as a possible flake under load) |
| npx playwright test | 44/44 |
