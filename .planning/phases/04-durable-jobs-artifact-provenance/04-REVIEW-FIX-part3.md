---
phase: 04-durable-jobs-artifact-provenance
part: 3 of 3 (client)
fixed_at: 2026-12-18T16:15:00Z
review_path: .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW-part3-client.md
iteration: 1
findings_in_scope: 13
fixed: 13
skipped: 0
status: all_fixed
---

# Phase 4: Code Review Fix Report (Part 3: client)

**Fixed at:** 2026-12-18T16:15:00Z
**Source review:** .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW-part3-client.md
**Iteration:** 1
**Scope:** critical_warning (CR-01, CR-02, WR-01..WR-11)

**Summary:**
- Findings in scope: 13
- Fixed: 13 (11 with new commits, 2 already fixed by Part 2)
- Skipped: 0

**Gates (run from the repo root after the last commit, ec35be0):**

| Gate | Result |
|------|--------|
| `npm run lint` | green |
| `npm test` | 868 / 868 pass (Part 2 ended at 852; 16 new tests) |
| `npm run build` | green (the chunk-size warning was already there) |
| `npm run test:render` | 15 / 15 pass |
| `npx playwright test` (`npm run test:e2e`) | 35 / 35 pass (Part 2 ended at 33; 2 new specs) |

No live provider calls were made. Unit tests use the existing fakes. E2E uses the harness's freshly migrated host PostgreSQL 17 database, with every provider credential blanked. The new regression tests for WR-06, WR-08 and WR-09 (unit) and WR-10 (e2e) were run against the pre-fix code and failed there. The other new tests fail by construction: the pre-fix code had no such action, gate or helper.

## Findings

| ID | Status | Commit | Files | Fix |
|----|--------|--------|-------|-----|
| CR-01 | already_fixed | 3e15461 (Part 2) | — | Verified. There is no optimistic `'approved'` write. The server mints no migrated row on a provenance read, and the gate needs an attributed ledger row. |
| CR-02 | fixed | 2eeae2d (+ d2c0f05, Part 2) | `src/utils/productionRun.ts`, `src/components/CatalogueQuickPublishButton.tsx` (new), `src/components/VideoCatalogue.tsx`, `src/components/Stage5PublisherMonitor.tsx`, `src/App.tsx`, `src/utils/productionRun.test.ts` | A shared fail-closed `masterPublishState` now gates the Catalogue's quick publish and "Mark published" as well as the Stage 5 buttons. |
| WR-01 | fixed: requires human verification | 5820886 (+ 3e15461, Part 2) | `src/App.tsx`, `src/components/Stage4VideoProducer.tsx`, `src/utils/productionRun.ts`, `src/utils/productionRun.test.ts`, `e2e/approvals.spec.ts` | Stage 4's approval chain offers "Approve storyboard", and the render gate follows the ledger's storyboard node. |
| WR-02 | already_fixed | 3e15461 + 7e2cda7 (Part 2) | — | Verified. Approvals send the revision on screen (and the version id), and the server returns 409 on any mismatch. |
| WR-03 | fixed | d9ef2b6 | `src/hooks/useTopicProvenance.ts`, `src/utils/provenanceView.ts`, `src/utils/provenanceView.test.ts`, `src/components/Stage4VideoProducer.tsx`, `src/App.tsx` | Provenance is cleared on a topic switch and returned only for its own topic. Stale responses are dropped, and Stage 4 shows an error state. |
| WR-04 | fixed | 15f8351 | `src/App.tsx` | Autopilot passes the scenes it just generated into `submitVoiceoverJob`. |
| WR-05 | fixed | ae122ae | `src/utils/productionRun.ts`, `src/utils/productionRun.test.ts`, `src/App.tsx`, `src/components/Stage4VideoProducer.tsx` | A new take drops the cached audio, late fetches for an older take are ignored, and Stage 4's lazy audio is keyed by the take URL. |
| WR-06 | fixed: requires human verification | ef01634 | `src/utils/jobsStore.ts`, `src/utils/jobsStore.test.ts`, `src/hooks/useJobs.ts` | Controls are pinned to the job they last submitted, and that job is kept in `byId` outside the list window. |
| WR-07 | fixed | 33fda6b | `src/utils/inFlightLock.ts` (new), `src/utils/inFlightLock.test.ts` (new), `src/App.tsx`, `src/components/Stage4VideoProducer.tsx` | Voiceover submission runs under a per-topic in-flight lock and is awaited, and the controls are busy until the server answers. |
| WR-08 | fixed | 6a0c4f6 | `src/utils/jobsStore.ts`, `src/utils/jobsStore.test.ts` | On a 404 the job is untracked. Other errors back off, then stop after 5 failures. A terminal `track()` removes the job from Active. |
| WR-09 | fixed | 000c135 | `src/utils/jobsStore.ts`, `src/utils/jobsStore.test.ts` | Pages loaded through `loadOlder` are tracked with an exhausted flag. Recent is the latest page (max 20) plus those pages. |
| WR-10 | fixed | ec35be0 | `src/utils/useFocusTrap.ts`, `src/components/JobsTray.tsx`, `e2e/jobs.spec.ts` | The tray trap pauses while a dialog is open. An outside click does not restore focus, and focus goes to "Open topic" after a row cancel. |
| WR-11 | fixed | 64fbeca | `src/components/ApprovalChain.tsx`, `src/components/ArtifactVersions.tsx`, `src/components/StaleNarrationAlert.tsx` | The new controls use the `btn` base class, with 40 px controls except row actions. `text-muted` is replaced with `text-[var(--color-on-surface-variant)]`. |

## Details

### CR-01: Optimistic approval laundered into a migrated row

**Status:** already_fixed (3e15461)
**Verification against the finding's two sequences:**
- `onApproveStoryboard`, now the shared `approveStoryboard` in `src/App.tsx`, writes no `verificationStatus` and resolves no flags. It flushes, approves the revision on screen, then refreshes.
- The only remaining client `'approved'` literal is the synthetic `stage3` seed in the TTS success handler (IN-04, Info, out of scope). It is never stored.
- `adoptTopicIfNeeded` passes `migrateApproval: false` (`server/provenance/adoption.ts:235`), so a provenance read cannot mint a row.
- `storyboardGate` needs an attributed or migrated row for the current revision.
- A failed approval POST therefore leaves nothing approved.

### CR-02: Publishing a master that is not current

**Commit:** 2eeae2d (the Stage 5 buttons and the server 409 are Part 2's d2c0f05)
**What was left:**
- The Catalogue's quick publish had no client gate.
- `App.tsx`'s "Mark published" passed `provenance?.masterCurrent ?? null`, which `canRecordPublication` lets through while provenance is loading, failed or missing. This is the second half of the finding.

**Applied fix:**
- **Shared gate.** `masterPublishState(run, topicId, provenance)` in `src/utils/productionRun.ts` returns `{ publishable, reason, masterCurrent }`. It fails closed unless this topic's provenance is loaded and `masterCurrent === true`, or the run is an upload. Stage 5 now uses it instead of its inline copy of the same rule.
- **Catalogue.** The quick publish is the new `CatalogueQuickPublishButton`. It fetches its card's topic provenance (`useTopicProvenance(topicId, run.updatedAt)`) and stays disabled until the gate passes. The title explains why: still checking, not current, or the check failed.
- **Mark published.** It passes `masterPublishState(...).masterCurrent`, which is `false` while provenance is missing.

**Tests:** `productionRun.test.ts` covers fail-closed for null, undefined and another topic's provenance, plus a current master, a stale master and an external upload.
**Not e2e-tested:** the quick publish only renders when at least one platform is connected, and e2e blanks every platform credential.

### WR-01: Re-approval dead end

**Commit:** 5820886 (the Stage 3 button is Part 2's 3e15461)
**Status:** fixed: requires human verification (gate logic, plus one review suggestion deliberately not applied)

**Confirmed dead end:** when the ledger said the storyboard needed re-approval but the workspace status still read `'approved'`:
- Stage 4's chain showed "Needs re-approval" with no action, because `showStoryboardAction` was not passed.
- `renderBlocker` passed, so "Master MP4" stayed enabled.
- The server then refused the render with "Approve a storyboard before rendering a master."

**Applied fix:**
- **One approval handler.** The storyboard approval is extracted from the inline Stage 3 handler into `approveStoryboard` in `App.tsx`. Stage 3's button and Stage 4's chain both use it, with the same flush → approve on-screen revision → refresh flow. Stage 4's `approving` reflects it.
- **Stage 4 chain.** It now renders `showStoryboardAction`.
- **Render gate.** `renderBlocker(run, { storyboardState })` follows the loaded ledger node. `needs_reapproval` blocks with "The storyboard changed after it was approved. Re-approve it under Approvals…". `not_approved` blocks with "Approve the storyboard under Approvals…".

**Review suggestion not applied:** the review also suggested resetting `verificationStatus` to `'draft'` in `handleSceneChange`. I did not do this.
- `storyboardApprovalRevision` hashes only scene timing (`sceneNumber`, `startSec`, `endSec`).
- `storyboardGate` also requires `verificationStatus === 'approved'`.
- A reset would therefore revoke the storyboard approval on every narration or caption edit. That contradicts D-14 and the passing e2e "narration edit resets voiceover and master only" ("The storyboard approval still stands").

The narration-edit scenario in the finding does not make the storyboard node `needs_reapproval`. It sends the editor to the voiceover node, which already has an action.

**Tests:** a unit test for `renderBlocker` and the ledger states. A new e2e test, "a storyboard that needs re-approval can be re-approved from Stage 4", re-opens a critic flag, goes to Stage 4, checks that the render is blocked, clicks the chain's "Approve storyboard", and checks for "Approved by".

### WR-02: Approving a version the editor never saw

**Status:** already_fixed (3e15461, 7e2cda7)
**Verification:**
- Stage 3/4 storyboard approvals send the on-screen revision for this topic only. WR-03 now guarantees the provenance on screen is this topic's.
- Voiceover and master approvals send the on-screen revision and version id.
- The server returns `409 APPROVAL_STALE` on any mismatch, and the client then refreshes.

### WR-03: Provenance leaks across a topic switch

**Commit:** d9ef2b6
**Applied fix:**
- **Topic isolation.** On a topic change, `useTopicProvenance` drops the previous topic's copy before it fetches. It only ever returns provenance whose `topicId` matches (`provenanceForTopic`). `error` is scoped to the topic it came from, so a failed fetch leaves `provenance === null` with `error` set.
- **Response order.** Fetches and `approve()` take a ticket from `createResponseOrder()`. A response is applied only if no later-started request was already applied, so an older fetch cannot revert a fresh approval.
- **Error state.** Stage 4 shows a "Could not load the approvals for this topic" alert with "Retry loading" and the error reference. A 404 (no run yet) stays empty.

**Tests:** unit tests for `provenanceForTopic` and `createResponseOrder`. The hook has no DOM test environment.

### WR-04: Autopilot skips the voiceover

**Commit:** 15f8351
**Applied fix:**
- `submitVoiceoverJob` takes `opts.scenes`. Autopilot passes `(refined ?? storyboard).scenes` from the critic step of the same run.
- The workspace engine already holds the storyboard for `sync.flush()`, because `setWorkspace` writes to the engine synchronously. The server re-checks narration.

**Test:** none. Autopilot needs live LLM providers, which e2e blanks and which would spend credits.

### WR-05: Old voiceover audio survives a new take

**Commit:** ae122ae
**Applied fix:**
- `recordVoiceoverTake(stage4, take)` writes the take's metadata and drops `ttsAudioBase64`. Preview, WAV download and WebM export then fall back to the new take's download URL until the new bytes arrive, or for good if that fetch fails.
- `attachVoiceoverAudio` caches bytes only while that take's `ttsVersionId` is still current.
- `patchStage4` is now a no-op when the updater returns the same object.
- Stage 4's lazy audio is stored as `{ url, data }` and used only for the matching URL. It is cleared when the URL changes.

**Object URLs:** none outlive their use. `handleDownloadWav` revokes its URL right after the click, the WebM export revokes after 10 s, and playback uses `data:` or download URLs. Nothing else needed revoking.

**Tests:** a unit test for the cleared cache, the attach on the current take and the ignored late fetch.

### WR-06: Dedup hit outside the 24 h window has no panel

**Commit:** ef01634
**Status:** fixed: requires human verification (selection logic)
**Applied fix:**
- **Pins.** `JobsState.pins` maps each control (`controlKey`: topic, kind, scene) to the job it last tracked: a submit, dedup, cancel or retry.
- **Retention.** `fetchOnce` keeps a pinned job's last copy in `byId` even when it is in no list page.
- **Selection.** The new `selectControlJob`, used by `useControlJob`, returns the newest active job for the control, else the pinned job, else the newest recent job.
- **Takeover.** A job for the same control seen for the first time (another editor or tab) clears the pin. A pinned job that returns 404 is dropped.

**Please check the takeover rule.** Another editor's new job replaces the pin as soon as it is first observed.

**Tests:** three unit tests: a 3-day-old dedup hit survives polls, another editor's job takes over, and a 404 drops the pin. The first test failed on the pre-fix store, because the terminal tracked job vanished from `byId`. The old `useControlJob` never searched `byId` at all.

### WR-07: Voiceover repeat clicks (paid duplicate risk)

**Commit:** 33fda6b
**Applied fix:**
- **Lock.** `submitVoiceoverJob` runs under a per-topic `createInFlightLock`. A second submission for the topic, from Stage 4 or autopilot, is refused with "A voiceover request for this topic is already on its way…" until the first settles.
- **Awaited submission.** `onGenerateVoiceover` returns the promise. Stage 4 awaits it through `requestVoiceover`. Until the server returns the job, "Generate voiceover" and "Regenerate voiceover, then render" stay disabled and `aria-busy` (UI-SPEC).
- **New take.** New take awaits the request, so `JobControlPanel.confirmTake` keeps its dialog busy, and any error, including the lock refusal, is shown there.

**Tests:** unit tests for the lock: a second submission is refused while the first is in flight, a different key is independent, and a failure releases the lock.

### WR-08: Poller spins on an unfetchable job; terminal `track()` leaves an active copy

**Commit:** 6a0c4f6
**Applied fix:**
- **404.** A tracked GET answering 404 untracks and drops the job at once.
- **Other errors.** These back off at 2 s × 2^n: 4 s, 8 s and so on. The job is untracked after `TRACKED_FETCH_MAX_FAILURES` (5) failures in a row. The poller schedules on the backoff, through `nextDelay()`, instead of 2 s.
- **Terminal `track()`.** A terminal `track()` filters the job out of `active`.

**Tests:** three unit tests: 404 stops polling, repeated failures back off then stop, and a terminal track leaves Active. All three failed on the pre-fix store.

### WR-09: Show older reappears; Recent grows past 20

**Commit:** 000c135
**Applied fix:**
- `olderIds` records the jobs fetched by `loadOlder`. `olderExhausted` is set when a page returns no cursor, and the cursor is never offered again after that.
- Recent is `list.recent.slice(0, RECENT_PAGE_SIZE /* 20 */)` plus only the `loadOlder` jobs. Jobs that merely age out of the server window are not kept.

**Tests:** two unit tests, both of which failed on the pre-fix store.

### WR-10: Tray dialog focus

**Commit:** ec35be0
**Applied fix:**
- **Paused trap.** `useFocusTrap` gains `paused`, read through a ref, so the effect does not re-run and refocus. The tray passes `paused: dialogOpen`, so the cancel and paid-retry alertdialogs own Tab, Shift+Tab and Esc.
- **No restore after an outside click.** `useFocusTrap` gains `shouldRestoreFocus`, and the tray's outside-click close sets it to false.
- **Focus after a cancel.** A successful row cancel moves focus to that row's "Open topic", wherever the row now sits, or to the tray title.
- **Other users of the hook.** Both new options are optional, so the other 15 call sites behave as before.

**Test:** the new e2e test "tray dialogs keep keyboard focus and hand it back" covers:
- an outside click keeping focus on the clicked control;
- Tab and Shift+Tab cycling Keep job ↔ Cancel job;
- focus on Open topic after the cancel.

It submits a forced render over the API, because a plain submit can dedup onto a finished render. It failed on the pre-fix trap and tray, at the outside-click focus assertion.

### WR-11: `btn` base class and `text-muted`

**Commit:** 64fbeca
**Applied fix:**

| Control | Classes |
|---------|---------|
| "Regenerate voiceover, then render" | `btn btn-primary` |
| "Approve voiceover/master/storyboard" | `btn btn-secondary` (40 px) |
| Invalidation dismiss | `btn btn-ghost btn-icon` (40 × 40) |
| "Versions (n)" | `btn btn-ghost` (40 px) |
| Version "Download" | `btn btn-outline btn-sm` |

- **Download.** The UI-SPEC names it a row action at `btn-sm`, and the spacing exceptions allow 32 px for row actions, as in Phase 3. It now has the base class, so it gets the 32 px minimum, padding, border and disabled cursor.
- **Colour token.** All 11 `text-muted` uses are replaced with `text-[var(--color-on-surface-variant)]`, the utility used about 285 times elsewhere. There is no `on-surface-variant` Tailwind theme alias.
- **Audit.** A check of the other Phase 4 components found no other buttons without the base class.

## Notes for the human reviewer

- **Two findings flagged for verification.** WR-01 is gate logic, and the review's `'draft'`-reset suggestion was deliberately declined (see above). WR-06 is the pin takeover rule.
- **No server changes**, no migrations, no new routes and no new environment variables in this part.
- **New client files:**
  - `src/components/CatalogueQuickPublishButton.tsx`
  - `src/utils/inFlightLock.ts`
  - `src/utils/inFlightLock.test.ts`
- **Behaviour changes:**
  - The Catalogue fetches provenance for each card that can quick publish.
  - "Mark published" is disabled while provenance loads.
  - Stage 4 offers "Approve storyboard".
  - Stage 4 shows an error alert when approvals fail to load.
  - The Jobs tray keeps at most 20 polled Recent rows.
- **Info findings (IN-01..IN-10) are out of scope.** IN-04 (the `'approved'` literal in the TTS seed) and IN-07 (`useJob` unused; WR-06 used `byId` and pins instead) remain.

---

_Fixed: 2026-12-18T16:15:00Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
