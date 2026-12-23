# 261222-tel verification (2026-12-22)

| Check | Result |
|---|---|
| lint, build | pass |
| unit | 1204/1204 (138 files) |
| render | 36/36 |
| e2e | all 19 spec files pass |

| must_have | Evidence |
|---|---|
| Own key only | two-user, no-key and disabled-owner tests in `telemetryCollector.test.ts` |
| Not reported is `null` everywhere | collector, `catalogueMetrics` and `telemetryRows` tests; `e2e/telemetry.spec.ts` |
| Manual values survive; failed or pending reads change nothing | collector tests |
| No calls or writes once collected | collector test |
| Rollback SQL in HANDOFF.md | run once against a throwaway test database |

One restart test and one `failure.spec` test each failed once under load during development and passed every run since.
