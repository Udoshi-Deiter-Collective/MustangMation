# 261222-tel: Automatic per-post telemetry from Zernio

**Goal:** posts published through the studio fill their own Stage 5 telemetry, honestly and per user.

## Decisions
- D-01 A background sweep (worker instances, every 30 min) reads `GET /v1/analytics` for receipts created by Zernio (`zn_` ids). Read-only calls.
- D-02 Each library's posts are read with its active owner's own key. No other key is ever used; no key means nothing is collected.
- D-03 Counts (views, likes, shares, saves) are taken once, at the first sync 48-96 h after publishing; a post that misses the window is left for manual entry. Retention (3 s, 5 s, average viewed) is taken from 72 h; YouTube is re-read until its figures are final. Collection stops after 10 days.
- D-04 "Not reported" is `null`, never 0: `holdRate3sPct`, `passRate5sPct`, `avgViewedPct` and `shares` become nullable. Nulls are left out of averages, never counted as 0.
- D-05 Manually entered metrics are listed in the row's `manualFields` and never overwritten. Non-zero values from before this change count as manual. Simulated rows are replaced.
- D-06 No migration; state lives on the telemetry row (`sourceReceiptId`, `countsCollectedAt`, `retentionCollectedAt`).

## Per platform
| | 3 s | 5 s | avg viewed | saves | shares |
|---|---|---|---|---|---|
| TikTok | curve[3] | curve[5] | watch time / length | yes (Business connection) | yes |
| Instagram | 100 - skip rate | null | watch time / length | yes | yes |
| Facebook | curve[3] | curve[5] | watch time / length | null | yes |
| YouTube | retention curve | retention curve | daily views | null | daily views |

## must_haves
- Two users: each post is read only with its owner's key.
- Missing metrics are null in storage, UI, CSV, averages and the AI prompt.
- Manual values survive collection; a failed or pending Zernio read changes nothing.
- A second sweep after collection makes no calls and no writes.
- lint, test, build, test:render and e2e stay green.

## Tasks
1. Shared row logic (`src/utils/telemetryRows.ts`), nullable types, schema, averages. Tests first.
2. `server/analytics/` reader and collector, repository write, scheduler wiring. Tests first.
3. Stage 5 and Analytics UI: source badge, n/a and pending. HANDOFF.md, STATE.md.
