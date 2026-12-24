# 261222-tel: automatic Stage 5 telemetry from Zernio

**Status:** merged (PR #28) and deployed 2026-12-22 as release 23dd58e. GitHub CI could not start (billing); merged without it with the user's approval. No migration.

## What changed
- `server/analytics/zernioAnalytics.ts`: reads and maps Zernio analytics; `server/analytics/telemetryCollector.ts`: 30-minute sweep on worker instances.
- `src/utils/telemetryRows.ts`: one definition of empty, manual, collected and measured rows, and how they display.
- Retention, average viewed and shares may be `null` (not reported). Averages, CSV, charts, the revenue estimate and the AI prompt leave them out.
- `src/utils/itemMerge.ts`: telemetry merges per platform.
- Receipts store `zernioPostId`.

## Changed after independent review
- Starting zeros of unpublished platforms averaged to 0% retention: now `n/a`.
- Counts are taken only from a sync 48-96 h after publishing; late totals are not stored as 48 h figures.
- Editing one cell of a simulated row no longer keeps the other sample numbers as manual data.
- A failing YouTube report no longer blocks the user's other posts; missing retention ends as `n/a` after 7 days.
- Clearing a cell returns it to automatic collection. Retention is re-read every 3 h instead of every 30 min.

## Known limits
- Not yet run against a real studio post; tests use a fake fetch.
- TikTok saves: Zernio's API document does not list TikTok for this field. A 0 alongside other insights is stored as 0; check on the first real post.
- A YouTube video uploaded unlisted is measured from upload.
- Rolling back needs the SQL in HANDOFF.md (Task P2.3).
