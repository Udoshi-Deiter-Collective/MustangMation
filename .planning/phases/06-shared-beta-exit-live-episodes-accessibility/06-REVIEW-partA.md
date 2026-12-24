---
phase: 06-shared-beta-exit-live-episodes-accessibility
part: A (server, scripts, infra)
reviewed: 2026-12-19T00:00:00Z
depth: standard
files_reviewed: 36
files_reviewed_list:
  - .env.example
  - .github/workflows/ci.yml
  - DEVELOPMENT_CHECKLIST.md
  - Dockerfile
  - HANDOFF.md
  - README.md
  - deploy/systemd/mustangmation.service.d/40-postgresql-order.conf
  - docker-compose.yml
  - package.json
  - playwright.config.ts
  - scripts/bind-mount-check.sh
  - scripts/fresh-clone/inner.sh
  - scripts/fresh-clone/run.sh
  - scripts/provider-drill.ts
  - scripts/scratch-instance.ts
  - scripts/usability-timeline.ts
  - server.ts
  - server/auth/startupGuards.test.ts
  - server/auth/startupGuards.ts
  - server/dataDirCheck.test.ts
  - server/dataDirCheck.ts
  - server/drillReport.test.ts
  - server/drillReport.ts
  - server/fileQa.ts
  - server/headlessAudio.integration.ts
  - server/paidGeminiError.test.ts
  - server/pipelineService.ts
  - server/providerClient.ts
  - server/providerFault.test.ts
  - server/providerLog.test.ts
  - server/providerLog.ts
  - server/scratchInstance.test.ts
  - server/scratchInstance.ts
  - server/testSupport/faultServer.ts
  - server/usabilityTimeline.test.ts
  - server/usabilityTimeline.ts
findings:
  critical: 0
  warning: 4
  info: 7
  total: 11
status: issues_found
---

# Phase 6 Part A: Code Review Report

**Reviewed:** 2026-12-19
**Depth:** standard
**Status:** issues_found

## Summary

Test files, docs (README, HANDOFF, DEVELOPMENT_CHECKLIST), `drillReport.ts` and `headlessAudio.integration.ts` were only skimmed. The security-critical files were read in full: `scratchInstance.ts`, `scratch-instance.ts`, `provider-drill.ts`, `startupGuards.ts`, `dataDirCheck.ts`, `usabilityTimeline.ts` and its script, the three shell scripts, and the `pipelineService`, `providerClient`, `providerLog` and `fileQa` diffs.

**No Critical findings.** The scratch tooling cannot reach the production database, port or checkout by any path I could find:

- The scratch DB name is always minted by `newTestDatabaseName('e2e')`. It is checked against `TEST_DB_NAME_RE` before create, reuse and drop, and `dropTestDatabase` re-checks it. `databaseUrlFor` only swaps the URL path, so the label never reaches a DB name.
- The child gets `DATABASE_URL`, `DATABASE_MIGRATION_URL=''`, `DATA_DIR` and `PORT` explicitly. `DOTENV_CONFIG_PATH=/dev/null` keeps `.env` out, and dotenv will not override the blanked variables.
- Credentials from `CREDENTIALS`, `STUDIO_ADMIN_*` and `OIDC_*` are blanked.
- Port 3100 and privileged ports are refused after `freePort()`.
- Labels are validated as `[a-z0-9-]{1,32}`.
- `assertSafeStopTarget` checks `/proc/<pid>/environ` for the exact `PORT` and `DATA_DIR`, and requires `dataDir` to sit inside the scratch root, before any signal. A tampered `state.json` therefore cannot make it signal the production process, whose `DATA_DIR` is `.../data/production` and whose `PORT` is 3100.
- The production systemd unit sets `NODE_ENV=production`, so `assertNoProviderEndpointOverride` is effective there.
- All `spawn` and `execFile` calls use argument arrays. There is no shell interpolation in the TypeScript. The paid deadline logic and the `framelog=-8` change are correct.
- The usability timeline is read-only at two levels: `default_transaction_read_only` and `set transaction read only`.

The warnings are about key-exfiltration hardening, cleanup on partial failure, and a weak guard on a destructive script.

## Warnings

### WR-01: Real Gemini key can be sent to an arbitrary base URL

**File:** `server/scratchInstance.ts:236-240` (CLI: `scripts/scratch-instance.ts:34-40`)
**Issue:** `--key-env-file` and `--gemini-base-url` are independent. With `--mode development --key-env-file <real> --gemini-base-url https://attacker.example`, `geminiKey` is the real key and `GOOGLE_GEMINI_BASE_URL` is set, so the SDK sends the key to the arbitrary host. The production guard exists because of exactly this risk, but it only covers `mode === 'production'`. The only intended caller (`provider-drill.ts:155`) passes a loopback fault URL and no key file.
**Fix:**
```ts
if (opts.geminiBaseUrl) {
  if (opts.keyEnvFile) throw new Error('--gemini-base-url (fault drill) cannot be combined with --key-env-file.');
  const host = new URL(opts.geminiBaseUrl).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('The Gemini base URL override must be loopback.');
}
```

### WR-02: Partial-failure cleanup leaks the scratch database, key and directory, and wedges the label

**File:** `server/scratchInstance.ts:213-224, 255-257`
**Issue:** `createdDb = true` is set before `writeSecret(keyFile)` and `seedScratch`, but `state.json` is only written after the spawn. If seeding fails, the catch calls `stopScratch`, which throws "No scratch state" and is swallowed by `.catch(() => undefined)`. That leaves:
- the `mustangmation_e2e_*` database (swept only after 6 h);
- the `/tmp/mustangmation-scratch-<label>` directory with `settings.key` and `admin-password.txt`;
- a stuck label: the next `start` fails on `mkdirSync(stateDir)` with EEXIST.

**Fix:** In the catch, when `createdDb` is true, clean up directly instead of going through `stopScratch`:
```ts
if (createdDb) {
  await dropTestDatabase(dbName).catch(() => undefined);
  if (isUnderScratchRoot(stateDir)) fs.rmSync(stateDir, { recursive: true, force: true });
}
```
Alternatively, write `state.json` right after the DB is created and before seeding.

### WR-03: `bind-mount-check.sh` is guarded only by a spoofable environment variable, and it is destructive

**File:** `scripts/bind-mount-check.sh:9-12, 36, 42, 66`
**Issue:** The only isolation check is `MM_ISOLATED_DOCKER=1`. Anyone, or any CI step, can export it on this production host. The script then runs `docker compose down -v --remove-orphans` against whatever compose project is in the cwd, which removes volumes and may take down other stacks. It also does `rm -rf /srv/mm-data-*` and edits `.env` in place. `inner.sh` sets the variable explicitly, so the check proves nothing about where the script runs.
**Fix:** Require positive evidence of the throwaway container as well, for example `[ -f /.dockerenv ] && [ "$(hostname)" = second-machine ]`. Keep the variable only as a secondary confirmation.

### WR-04: The live drill leaves a production-mode scratch instance running with the real key

**File:** `scripts/provider-drill.ts:181-190, 205-206, 258-262`
**Issue:** After `liveLeg` starts the instance with `keyEnvFile`, nothing stops it. The success path, the `fail()` paths (`process.exit` inside the `try` skips cleanup) and the connectivity-probe failure after the stop all leave a detached server. It holds `GEMINI_API_KEY` in `/proc/<pid>/environ` and keeps its DB alive. `scratchStatus` warns that `test:e2e` drops e2e DBs older than 6 h, which would pull the database out from under a running instance.
**Fix:** Stop the instance in a `finally` after the live leg, and keep data when the report needs it:
```ts
try { /* live cases */ } finally { await stopScratch(label, { keepData: true }).catch(() => undefined); }
```
Alternatively, print an explicit "stop with: ... stop --label" line at the end.

## Info

### IN-01: `assertNoProviderEndpointOverride` depends on `NODE_ENV === 'production'`

**File:** `server/auth/startupGuards.ts:83-92`
**Issue:** Any other value, or no value, only logs a warning. The production unit sets `NODE_ENV=production` (verified via `systemctl cat`), so this is safe today. The Docker image path is also covered, because compose sets `NODE_ENV: production`.
**Fix:** Optionally invert the check, so that anything other than `development` or `test` refuses, to match the fail-closed intent.

### IN-02: `dataDirCheck` rethrows non-permission errors raw

**File:** `server/dataDirCheck.ts:19-21, 42-43`
**Issue:** Other errors from the probe (ENOTDIR when a `renders` entry is a file, ENOSPC, EDQUOT) escape as a bare stack trace instead of a `StartupRefusal`. The probe is `wx` with a random name, so there is no TOCTOU hazard. The check runs before DB and migrations, which is the right order. A crash between create and unlink can leave a `.write-probe-*` file in the data directory.
**Fix:** Wrap the non-permission errors in `StartupRefusal` with the code, and optionally best-effort `unlink` in a `finally`.

### IN-03: The timeline `--out` file is written world-readable

**File:** `scripts/usability-timeline.ts:100`
**Issue:** `writeFile(values.out, markdown)` uses the default umask, so a 0644 file holds per-participant audit and job activity (`target_label` can contain names or emails). The DB access itself is correctly read-only.
**Fix:** `writeFile(values.out, markdown, { encoding: 'utf8', mode: 0o600 })`.

### IN-04: `inner.sh` diagnostic still uses `framelog=quiet`

**File:** `scripts/fresh-clone/inner.sh:109`
**Issue:** The failure-diagnostics ffmpeg command uses the named value `quiet`, which `fileQa.ts:432-434` says FFmpeg 5.1 rejects. The diagnostic would then fail for the same reason it is meant to diagnose.
**Fix:** Use `framelog=-8`. I confirmed the `fileQa.ts` change itself is valid: -8 is `AV_LOG_QUIET`, and the summary is logged at INFO regardless.

### IN-05: The GitHub token reaches the container environment and `dockerd`

**File:** `scripts/fresh-clone/run.sh:51-58`, `scripts/fresh-clone/inner.sh:30-32`
**Issue:**
- `GH_TOKEN` is passed with `-e`, so it is visible via `docker inspect` on the host for the run's duration.
- `dockerd` is started before `unset GH_TOKEN` and inherits it.
- The container is `--privileged`, which is root-equivalent on the host. The "isolated" description in the comments overstates this.
- The Node tarball is verified against a `SHASUMS256.txt` fetched from the same origin, with no signature check.

**Fix:** Pass the token via `--env-file` or stdin. Use `env -u GH_TOKEN dockerd`. Soften the isolation wording, and optionally pin a checksum.

### IN-06: Predictable scratch state directory with no ownership check

**File:** `server/scratchInstance.ts:43-46, 100-106`
**Issue:** `/tmp/mustangmation-scratch-<label>` is predictable and `state.json` is trusted without a type or ownership check. A local user who pre-creates the directory can make `start` fail, or can plant a state file naming a different `mustangmation_e2e_*` DB for `stop` to drop. Process signalling stays protected by the environ check.
**Fix:** `lstat` the directory and require `uid === process.getuid()` and `mode & 0o077 === 0`. Optionally validate the `state.json` shape.

### IN-07: Timeout and abort name matching in `categorizeProviderFailure`

**File:** `server/providerLog.ts:46-55`
**Issue:** A plain `AbortError` that has no `JOB_CANCELLED` code is still logged as `timed_out`. The paid TTS path now sets the code, so it is correct there. Other cancel paths using `signal.throwIfAborted()` would still be counted as timeouts.
**Fix:** Optionally check `signal.aborted` at the call site, or tag the cancel errors elsewhere.

## Verified without findings

- **`paidGeminiError` and the deadline (`pipelineService.ts:536-579`, `providerClient.ts:597-613`):**
  - Cancel is checked first and wins over a simultaneous deadline.
  - `timedOut` is only true when the local deadline fired, and it then records the spend and returns a non-retryable 504 with `possiblyAccepted`.
  - `trackProviderCall` has no retry loop, so the single deadline signal cannot be reused across attempts and there is no duplicate paid call.
  - The mapping happens inside the tracked call, so the log category matches the job's.
  - With no job signal, the SDK's own `timeout_ms` still applies.
- **`fileQa.ts` `framelog=-8`:** valid for ebur128 as a numeric `AV_LOG_QUIET`, and the summary is still emitted.
- **`usabilityTimeline`:** `set transaction read only` is the first statement in `sql.begin`, the connection also sets `default_transaction_read_only` and a 15 s `statement_timeout`, and the window is capped at 4 h. Column names match the migrations (`audit_events`, `jobs.created_by`, `account_workspaces`).
- **`playwright.config.ts` external mode:** requires a loopback host and refuses port 3100.
- **`faultServer`:** binds 127.0.0.1 only and records booleans and paths, never key values.
- **`run.sh`:** the trap removes only its own named container, and the anonymous `/var/lib/docker` volume is removed by `--rm`.
- **Other infra:** the Dockerfile `chmod a+rX` prunes `/app/data`. The systemd drop-in ordering is correct.

---

_Reviewed: 2026-12-19_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
