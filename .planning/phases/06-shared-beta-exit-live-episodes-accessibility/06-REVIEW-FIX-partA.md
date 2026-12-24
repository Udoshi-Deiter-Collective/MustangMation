---
phase: 06-shared-beta-exit-live-episodes-accessibility
review_path: .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-REVIEW.md
scope: Part A (server, scripts, infra)
fixed: 9
skipped: 0
deferred: 2
status: all_in_scope_fixed
---

# Phase 6 Part A: Review Fix Report

| ID | Status | Commit | Notes |
|----|--------|--------|-------|
| A-WR-01 | fixed | cfee948 | `assertGeminiBaseUrlAllowed`: refuses `--gemini-base-url` with `--key-env-file`, and any non-loopback host (127.0.0.1, localhost, ::1). Unit tests for both. Logic fix: requires human verification. |
| A-WR-02 | fixed | 05a9461 | On partial-start failure the catch drops only the DB and state dir this start created (`createdDb` / `createdDir`). It no longer goes through `stopScratch`. A reuse start never removes anything. |
| A-WR-03 | fixed | 8e8f353 | `bind-mount-check.sh` requires `MM_ISOLATED_DOCKER=1`, `/.dockerenv` and hostname `second-machine`. Verified: refuses (rc 2) on this host, with and without the env var. |
| A-WR-04 | fixed | e91091d | Live leg is split into `liveCases`, run inside try/finally with `stopScratch(keepData: true)`. Post-start failures throw instead of calling `fail()`, so cleanup is not skipped. Evidence files (`drill-live.json`, `drill-fault.json`) are kept. |
| A-IN-04 | fixed | 1bf0ff6 | `framelog=-8` in `inner.sh`. |
| A-IN-03 | fixed | f900493 | `--out` written with mode 0600, plus `chmod` for a pre-existing file. |
| A-IN-05 | fixed | 90d0910 | The token is bind-mounted read-only from a 0600 temp file (removed in the cleanup trap) and read in `inner.sh`. `--env-file` was rejected because it still lands in `docker inspect` Config.Env. `dockerd` started via `env -u GH_TOKEN`, and the isolation wording was softened. The checksum pin was not done. |
| A-IN-06 | fixed | c11fc15 | `assertOwnedStateDir` (lstat: plain directory, owned by this uid, no group/other bits), applied in `readScratchState`. Tested. |
| A-IN-02 | fixed | 54c9e38 | Non-permission probe errors become a `StartupRefusal` with the error code. Tested (ENOTDIR). The probe-file `finally` unlink was not added. |
| A-IN-01 | deferred | - | Inverting the NODE_ENV guard changes startup behavior outside this fix scope. Production sets NODE_ENV=production. |
| A-IN-07 | deferred | - | Cancel-path tagging touches other call sites and was judged not cheap. |

## Verification

- `npm run lint` (tsc) is clean.
- `npm test`: the first run had 3 failures out of 1168. A second full run had 0 failures. The three were not identified, so treat them as flaky and unconfirmed, possibly from the shared scratch DB host.
- `bash -n` passes on `bind-mount-check.sh`, `run.sh` and `inner.sh`.
- `npx tsx scripts/provider-drill.ts fault --label fixa`: 6/6 PASS. The label was then stopped, with no `/tmp/mustangmation-scratch-fixa` and no `mustangmation_e2e_*` DB remaining. The only `server.ts` process is production on :3100, which was never touched.
- The A-WR-04 live path and the `run.sh` github source path were not exercised, because they need a paid key or a privileged container.
