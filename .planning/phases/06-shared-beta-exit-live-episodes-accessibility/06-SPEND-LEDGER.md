# Phase 6 Spend Ledger

**Phase 6 live-provider spend cap: $10.00 (D-04).** Covers the episodes, the EPIS-01 import/export run, retries and the failure drill's successful retries.

- Pricing source URL(s): ______________________________
- Date pricing was read (UTC): ______________________________
- Text model per-unit price: ______________________   TTS model per-unit price: ______________________

## Rule

Before any paid click: if running total + step estimate > $10.00, STOP and ask the user.
A retry of a failed paid call is announced as a new paid step unless the server confirms it was never accepted (job providerAccepted false / not spent).
Never click twice while a paid request is in flight.

## Ledger

| # | Time (UTC) | Plan | Instance (prod/scratch) | Topic | Operation | Provider/model | Calls (log) | Est. cost USD | Running total USD | Evidence (log line / usage page) |
|---|------------|------|-------------------------|-------|-----------|----------------|-------------|---------------|-------------------|----------------------------------|
| 0 | | | | | opening balance | | 0 | 0.00 | $0.00 | |
| 1 | | | | | | | | | | |
| 2 | | | | | | | | | | |
| 3 | | | | | | | | | | |
| 4 | | | | | | | | | | |
| 5 | | | | | | | | | | |
| 6 | | | | | | | | | | |

## Reconciliation

Compare the Google AI Studio usage-page figure with the running total after each session.

| Session | Date (UTC) | Ledger running total | Usage page figure | Delta | Explanation |
|---------|------------|----------------------|-------------------|-------|-------------|
| EPIS-01 scratch run | | | | | |
| Episode A (rapid) | | | | | |
| Episode B (cross-post) | | | | | |
