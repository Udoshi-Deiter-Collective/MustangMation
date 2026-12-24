---
phase: 06-shared-beta-exit-live-episodes-accessibility
reviewed: 2026-12-19
depth: standard
files_reviewed: 80
findings:
  critical: 0
  warning: 9
  info: 13
  total: 22
status: issues_found
parts:
  - 06-REVIEW-partA.md (server, scripts, infra; 36 files)
  - 06-REVIEW-partB.md (frontend, e2e; 44 files)
---

# Phase 6 Code Review (combined)

Two parallel standard-depth reviews; IDs are prefixed by part (A-WR-01, B-WR-01, ...). Neither part found a Critical issue.
Scratch tooling was verified unable to reach the `mustangmation` DB, :3100 or the prod checkout; aria-disabled conversions were verified to guard their handlers.

# Part A — server, scripts, infra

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

### A-WR-01: Real Gemini key can be sent to an arbitrary base URL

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

### A-WR-02: Partial-failure cleanup leaks the scratch database, key and directory, and wedges the label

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

### A-WR-03: `bind-mount-check.sh` is guarded only by a spoofable environment variable, and it is destructive

**File:** `scripts/bind-mount-check.sh:9-12, 36, 42, 66`
**Issue:** The only isolation check is `MM_ISOLATED_DOCKER=1`. Anyone, or any CI step, can export it on this production host. The script then runs `docker compose down -v --remove-orphans` against whatever compose project is in the cwd, which removes volumes and may take down other stacks. It also does `rm -rf /srv/mm-data-*` and edits `.env` in place. `inner.sh` sets the variable explicitly, so the check proves nothing about where the script runs.
**Fix:** Require positive evidence of the throwaway container as well, for example `[ -f /.dockerenv ] && [ "$(hostname)" = second-machine ]`. Keep the variable only as a secondary confirmation.

### A-WR-04: The live drill leaves a production-mode scratch instance running with the real key

**File:** `scripts/provider-drill.ts:181-190, 205-206, 258-262`
**Issue:** After `liveLeg` starts the instance with `keyEnvFile`, nothing stops it. The success path, the `fail()` paths (`process.exit` inside the `try` skips cleanup) and the connectivity-probe failure after the stop all leave a detached server. It holds `GEMINI_API_KEY` in `/proc/<pid>/environ` and keeps its DB alive. `scratchStatus` warns that `test:e2e` drops e2e DBs older than 6 h, which would pull the database out from under a running instance.
**Fix:** Stop the instance in a `finally` after the live leg, and keep data when the report needs it:
```ts
try { /* live cases */ } finally { await stopScratch(label, { keepData: true }).catch(() => undefined); }
```
Alternatively, print an explicit "stop with: ... stop --label" line at the end.

## Info

### A-IN-01: `assertNoProviderEndpointOverride` depends on `NODE_ENV === 'production'`

**File:** `server/auth/startupGuards.ts:83-92`
**Issue:** Any other value, or no value, only logs a warning. The production unit sets `NODE_ENV=production` (verified via `systemctl cat`), so this is safe today. The Docker image path is also covered, because compose sets `NODE_ENV: production`.
**Fix:** Optionally invert the check, so that anything other than `development` or `test` refuses, to match the fail-closed intent.

### A-IN-02: `dataDirCheck` rethrows non-permission errors raw

**File:** `server/dataDirCheck.ts:19-21, 42-43`
**Issue:** Other errors from the probe (ENOTDIR when a `renders` entry is a file, ENOSPC, EDQUOT) escape as a bare stack trace instead of a `StartupRefusal`. The probe is `wx` with a random name, so there is no TOCTOU hazard. The check runs before DB and migrations, which is the right order. A crash between create and unlink can leave a `.write-probe-*` file in the data directory.
**Fix:** Wrap the non-permission errors in `StartupRefusal` with the code, and optionally best-effort `unlink` in a `finally`.

### A-IN-03: The timeline `--out` file is written world-readable

**File:** `scripts/usability-timeline.ts:100`
**Issue:** `writeFile(values.out, markdown)` uses the default umask, so a 0644 file holds per-participant audit and job activity (`target_label` can contain names or emails). The DB access itself is correctly read-only.
**Fix:** `writeFile(values.out, markdown, { encoding: 'utf8', mode: 0o600 })`.

### A-IN-04: `inner.sh` diagnostic still uses `framelog=quiet`

**File:** `scripts/fresh-clone/inner.sh:109`
**Issue:** The failure-diagnostics ffmpeg command uses the named value `quiet`, which `fileQa.ts:432-434` says FFmpeg 5.1 rejects. The diagnostic would then fail for the same reason it is meant to diagnose.
**Fix:** Use `framelog=-8`. I confirmed the `fileQa.ts` change itself is valid: -8 is `AV_LOG_QUIET`, and the summary is logged at INFO regardless.

### A-IN-05: The GitHub token reaches the container environment and `dockerd`

**File:** `scripts/fresh-clone/run.sh:51-58`, `scripts/fresh-clone/inner.sh:30-32`
**Issue:**
- `GH_TOKEN` is passed with `-e`, so it is visible via `docker inspect` on the host for the run's duration.
- `dockerd` is started before `unset GH_TOKEN` and inherits it.
- The container is `--privileged`, which is root-equivalent on the host. The "isolated" description in the comments overstates this.
- The Node tarball is verified against a `SHASUMS256.txt` fetched from the same origin, with no signature check.

**Fix:** Pass the token via `--env-file` or stdin. Use `env -u GH_TOKEN dockerd`. Soften the isolation wording, and optionally pin a checksum.

### A-IN-06: Predictable scratch state directory with no ownership check

**File:** `server/scratchInstance.ts:43-46, 100-106`
**Issue:** `/tmp/mustangmation-scratch-<label>` is predictable and `state.json` is trusted without a type or ownership check. A local user who pre-creates the directory can make `start` fail, or can plant a state file naming a different `mustangmation_e2e_*` DB for `stop` to drop. Process signalling stays protected by the environ check.
**Fix:** `lstat` the directory and require `uid === process.getuid()` and `mode & 0o077 === 0`. Optionally validate the `state.json` shape.

### A-IN-07: Timeout and abort name matching in `categorizeProviderFailure`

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

# Part B — frontend, e2e

# Phase 6 Part B: Code Review Report (frontend + e2e)

**Depth:** standard. Files outside the ones I opened in full (ApprovalChain, FileQaReport, ImportConfirmDialog, PlaybookRulesView, ScriptTuningPanel, Sidebar, Stage1/2, TopBar, index.css, and the `*.test.ts` files) were checked only through grep and diff skims.

## Summary

No Critical issues. The main concern, converted `aria-disabled` controls that still act, came back clean. Every converted control has an early-return guard in its onClick that mirrors its aria-disabled expression:
- Stage4 render button
- Stage5 Mark published
- Stage5 Publish all
- Stage5 per-platform publish (4 buttons)
- WordTimingEditor Save, Discard and Reset

A native `<button>` fires click on Enter and Space, so those guards cover the keyboard too. Handlers are read from the same render, so there is no stale-closure gap.

The real problems are in the announcer pipeline and in e2e assertions that cannot fail.

## Warnings

### B-WR-01: LiveAnnouncer drops the first of two distinct same-politeness messages in one frame

**File:** `src/components/LiveAnnouncer.tsx:20-29`
**Issue:**
- Each announcement blanks the region, then sets the text inside `requestAnimationFrame`.
- The rAF handle is never cancelled when a newer announcement arrives. The `frame-${politeness}` timer only cancels the frame 1 s later.
- Two distinct messages of the same politeness within about 16 ms both run their rAF callbacks in the same frame, and the second `setText` wins. The first is never spoken.
- This happens in practice:
  - `JobsIndicator.tsx:36` ("X started for topic N.") is followed by `JobStatusPanel.tsx:79` (step-change text such as `plain(next)`) when a job goes queued to running and changes step in the same poll.
  - The terminal-state message from `JobsIndicator` and the panel are the same text, so de-dup hides that pair. The started and step pair is not de-duped.
- The shared 7 s clear timer (`schedule(a.politeness, ...)`) also resets, which is fine.

**Fix:** Serialize per politeness. Cancel any pending rAF for that politeness on a new announcement (the later message then replaces it knowingly), or queue messages and release them about 150 ms apart:
```ts
const frames = useRef<Record<Politeness, number>>({ polite: 0, assertive: 0 });
// in the subscriber:
window.cancelAnimationFrame(frames.current[a.politeness]);
setText((p) => ({ ...p, [a.politeness]: '' }));
frames.current[a.politeness] = window.requestAnimationFrame(() => setText(...));
```
A queue is better if both messages matter. Also cancel `frames.current` in the effect cleanup.

### B-WR-02: JobsIndicator announces already-running jobs as "started" after page load

**File:** `src/components/JobsIndicator.tsx:25-37`
**Issue:**
- The comment says `seenRunning` stays null "until the first snapshot". The effect actually baselines on its first run, which is the initial store state: `active: []` with `loaded: false` (`jobsStore.ts:60,65`).
- Jobs already running when the page loads arrive in a later snapshot, so they are all announced as "X started for topic N." on every reload or sign-in.
- That is a spurious polite announcement, and it is a regression risk for the "no announcements on reload" intent.

**Fix:** Gate on `state.loaded`:
```ts
useEffect(() => {
  if (user === null || !state.loaded) return;
  ...
}, [state.active, state.loaded, user]);
```

### B-WR-03: Keyboard spec's final "Mark published" assertion cannot fail

**File:** `e2e/keyboard.spec.ts:185-196`
**Issue:**
- In the aria-disabled branch the test passes as long as `aria-describedby` points at visible elements. It never proves the publish-ready state was reached, even though the test is titled "sign-in to publish-ready". After a correct claims sign-off the button should be enabled in this flow.
- In the enabled branch, `getByText(/published/i).first()` matches almost anything: the "Mark published" button itself (until it unmounts), "unpublished" copy, and help text. It passes even if the click did nothing.
- The aria-disabled branch is a silent escape hatch for exactly the regression the spec is meant to catch.

**Fix:** Decide the expected state and assert it. If the flow is meant to be publish-ready, do `await expect(markPublished).not.toHaveAttribute('aria-disabled', 'true')`, then press Enter and assert something specific, such as a topic status badge, `topic.status === 'published'` via the API, or a specific toast.

### B-WR-04: Stage-heading focus effect can steal focus on non-user stage changes

**File:** `src/App.tsx:114-131`
**Issue:**
- The effect fires on any change of `workspace.activeStage`, then focuses the h1 after one rAF. `activeStage` is part of the synced workspace (`useWorkspaceSync`).
- Any remote or background write that changes it (a sync pull or conflict resolution, import, a topic-selection handoff) moves keyboard focus off whatever the user was editing. The stated contract is "must not steal focus on reload or background updates".
- The reload case is handled by `stageFirstRun`. The background case is not.
- A single rAF also assumes the new stage's `<h1>` is already mounted. If a stage renders its h1 after async data, `focusStageHeading` returns false silently and focus stays on a now-unmounted sidebar element, so it falls to body. There is no retry.

**Fix:**
- Drive focus from explicit user actions (sidebar and handoff handlers set a "focus on next stage render" ref) instead of from the state value alone, or at least skip when `document.activeElement` is inside `main` and is not body or the old nav control.
- Consider re-checking for the h1 for a few frames.

### B-WR-05: WordTimingEditor list to table conversion loses the mobile layout

**File:** `src/components/WordTimingEditor.tsx:336-346,356-362,430-433` (diff hunks around the former `<ul>`)
**Issue:**
- The old row was `flex flex-col md:flex-row`, so at 390 px the word label stacked above its controls. A `<tr>` cannot stack cells, so the label `<th>` and the controls `<td>` now sit side by side at every width.
- The `<th>` has `truncate` and `min-w-0`, but table cells ignore those without a width constraint. Only `md:w-48` constrains it, so on phones the controls cell (flex-wrap of two time inputs and buttons) is squeezed or the table overflows horizontally.
- `min-h-[44px]` on `<tr>` has no effect.
- `sr-only` (absolute positioning) on `<thead>` is unreliable across browsers and can drop the table out of the table layout box.
- The axe phone scan runs with the editor closed, so this is not covered by any test.

**Fix:** Use `table-fixed` with explicit column widths, and apply `block`/`flex-col` to the `tr`, `th` and `td` below `md`. Alternatively keep the `<ul>` and give each row `role="group"` with an `aria-label`. Add a 390 px axe scan or screenshot with the editor expanded.

## Info

### B-IN-01: LiveAnnouncer text can go stale in background tabs
**File:** `src/components/LiveAnnouncer.tsx:21-27`
rAF does not fire in hidden tabs. The 7 s clear timer then runs first, and when the tab becomes visible the deferred `setText` sets a message that is never cleared (the clear timer has already fired). Use `setTimeout(…, 50)` instead of rAF, or clear again after setting. The pending rAF is also not cancelled on unmount. The effect cleanup clears timers but not frames, and React 18 ignores the late setState, so this is harmless.

### B-IN-02: 2 s de-dup can swallow a legitimate repeat of a validation error
**File:** `src/utils/announce.ts:25-28`, `src/components/CitationEditor.tsx:95,114`
Pressing Save twice within 2 s with the same error produces no second announcement. The inline error is probably already announced, but this is a silent repeat. Acceptable if intentional; consider skipping de-dup for `assertive`.

### B-IN-03: Possible double speak between toasts and announcements
**File:** `src/components/ToastRegion.tsx:25`, `src/components/JobsIndicator.tsx:22`
A job cancel produces the toast "Job cancelled." (role=status) and the announcement "<Op> cancelled." (polite region). They differ in text, so de-dup cannot help. Consider choosing one channel per event.

### B-IN-04: CitationEditor `pendingFocus` can linger
**File:** `src/components/CitationEditor.tsx:~76-90,140`
`remove()` sets `pendingFocus` before `onEdit`. If `onEdit` is a no-op or fails (the return value is ignored), `pendingFocus` stays set and is consumed by the next unrelated `citations.length` or `editing` change, which could steal focus. Clear it when the removal does not change the length, or set it only on a success signal.

### B-IN-05: Axe support weaknesses
**File:** `e2e/support/axe.ts:25-29`, `e2e/support/keyboard.ts:17-25`
- `validateWaivers` checks reason and owner but ignores `expires`, so waivers never lapse.
- `expectFocusVisible` accepts any non-`none` box-shadow. Many elements carry decorative shadows, so it can pass without a focus ring.
- It auto-passes any `h1/h2/main[tabindex=-1]` focus.
- `expectFocusOn`'s poll `message` is evaluated once, before polling, so it shows stale active-element info.

### B-IN-06: e2e flakiness and cost risks
**File:** `e2e/keyboard.spec.ts:21-29,150`
- `reach()` tries up to 120 Tab presses, then up to 900 Shift+Tab presses. `pressUntilFocused(..., max: 1500)` in the timings flow is the same pattern. Each press is a round trip, so a miss costs minutes before failing, and the long runs leave little margin inside the 900 s test timeout.
- Prefer scoping Tab loops (focus a nearby landmark first).
- Positive points: the keyboard spec uses only `page.keyboard.*` (plus `setFiles` on the file chooser and `page.request`), with no pointer APIs, and it does not rely on `{ force: true }`.
- `e2e/a11y-axe.spec.ts` selects `getByRole('button', { name: 'Cancel job' })` by substring. It currently resolves uniquely because the alertdialog is scoped, but the tray rows' accessible names are now `Cancel job: Topic …`, so keep the scoping.

---

_Reviewed: 2026-12-19_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
