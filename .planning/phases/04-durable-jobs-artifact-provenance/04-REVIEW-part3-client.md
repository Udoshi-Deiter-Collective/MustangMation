---
phase: 04-durable-jobs-artifact-provenance
part: 3 of 3 (client)
reviewed: 2026-12-18T00:00:00Z
depth: standard
diff_base: d8ec51ad3ba286bb199d2414b7f925e73f42b364^
files_reviewed: 37
files_reviewed_list:
  - e2e/support/studio.ts
  - src/App.tsx
  - src/components/ApprovalChain.tsx
  - src/components/ArtifactVersions.tsx
  - src/components/JobCancelDialog.tsx
  - src/components/JobControlPanel.tsx
  - src/components/JobCostDialog.tsx
  - src/components/JobProgressBar.tsx
  - src/components/JobsIndicator.tsx
  - src/components/JobStatusPanel.tsx
  - src/components/JobsTray.tsx
  - src/components/SceneClipControls.tsx
  - src/components/Stage3Animator.tsx
  - src/components/Stage4VideoProducer.tsx
  - src/components/Stage5PublisherMonitor.tsx
  - src/components/StaleNarrationAlert.tsx
  - src/components/TopBar.tsx
  - src/hooks/useJobs.ts
  - src/hooks/useTopicProvenance.ts
  - src/index.css
  - src/types/auth.ts
  - src/types/jobs.ts
  - src/types/pipeline.ts
  - src/types/provenance.ts
  - src/utils/apiClient.ts
  - src/utils/itemFields.ts
  - src/utils/jobAnnounce.ts
  - src/utils/jobFixture.ts
  - src/utils/jobFormat.ts
  - src/utils/jobsApi.ts
  - src/utils/jobsStore.ts
  - src/utils/productionRun.ts
  - src/utils/provenanceApi.ts
  - src/utils/provenanceCopy.ts
  - src/utils/provenanceView.ts
  - src/utils/workspaceSchema.ts
  - .planning/phases/04-durable-jobs-artifact-provenance/04-UI-SPEC.md (contract reference only)
findings:
  critical: 2
  warning: 11
  info: 10
  total: 23
status: issues_found
---

# Phase 4: Code Review Report (Part 3: Client)

**Reviewed:** 2026-12-18
**Depth:** standard
**Files Reviewed:** 37
**Status:** issues_found

## Summary

I reviewed the client half of Phase 4: the shared jobs poller (`jobsStore` and `useJobs`), the inline job panels and dialogs, the Jobs tray and indicator, the provenance and approval-chain UI, and the Stage 3, 4 and 5 integration in `App.tsx`. I read server files (`server/provenance/chain.ts`, `adoption.ts`, `routes.ts`, `server/jobs/service.ts`) only to understand the API contract. Findings are reported against client files only.

**What works:**
- The poller holds at most one `setTimeout` chain. Nothing uses `setInterval` for polling. `inFlight` collapses concurrent polls into one.
- The poller pauses when the tab is hidden and refreshes as soon as the tab is visible again. A module-level refcount in `useJobs.retain()` starts and stops it.
- Terminal transitions fire once per job, because `lastStates` is updated on every observation.
- A paid retry of an interrupted job goes through `confirmPaid` in both the panel (via the 409 round trip) and the tray (asked up front).
- The run-critic path no longer approves the storyboard (`App.tsx:410` writes `'draft'`).
- No `VITE_*` secrets were introduced.

**Problems:**
1. **Approval gate (CR-01).** The client still writes `stage3.verificationStatus = 'approved'` optimistically before the server approval call (`App.tsx:1113-1124`). The server treats that field as a legacy approval whenever a topic has no approval-ledger row. The next provenance fetch then turns it into a `migrated` approval row. So every first-time approval creates a fake "Approved before approvals were tracked" record. If the approval POST fails, the storyboard stays approved anyway.
2. **Publication gate (CR-02).** The "master is current" check covers only `Mark published`. The real platform-publish buttons in Stage 5 are not gated, and the check passes when provenance is `null`.
3. **Other bugs.** Several stale-closure and stale-state bugs: autopilot no longer submits a voiceover (WR-04), stale provenance carries across topics (WR-03), and old voiceover audio survives a new take (WR-05). There are also keyboard focus defects in the nested tray dialogs (WR-10).

## Critical Issues

### CR-01: Optimistic client `verificationStatus: 'approved'` is laundered into a server approval and survives a failed approval

**File:** `src/App.tsx:1111-1144` (with `src/components/Stage3Animator.tsx:109,307`)

**Issue:** `onApproveStoryboard` writes `verificationStatus: 'approved'` (and marks every critic flag resolved) through `upsertRun`. Then it calls `sync.flush()`, then `fetchTopicProvenance()`, and only then `approveStageApi()`. On the server:
- `storyboardGate` (`server/provenance/chain.ts:117-120`) returns `approved: true, legacy: true` whenever no approval row exists and `stage3.verificationStatus === 'approved'`.
- `computeProvenance` runs `adoptTopicIfNeeded` on every call. Its migrated-approval insert (`adoption.ts:159-166`) is guarded only by "no approvals for this topic", not by a one-time marker.

Concrete sequences:
1. **Every first approval from the UI.** The flush pushes `'approved'`. The `fetchTopicProvenance` at `App.tsx:1133` triggers adoption, which inserts a `source: 'migrated'` row labelled "Approved before approvals were tracked" with `approved_by = null`. Only after that is the real user row written. The audit ledger now contains a fabricated pre-tracking approval dated today.
2. **Approval POST fails** (network drop, 409 `APPROVAL_STALE`/`RUN_CHANGED`, server error). The toast says "Could not approve.", but `verificationStatus: 'approved'` is already persisted and nothing rolls it back. The server renders (`render.ts:73` → `isStoryboardApproved`) and the chain both treat the storyboard as approved, with no user attribution. This bypasses PROV-01/D-13.

The server route already writes `stage3.verificationStatus = 'approved'` atomically with the ledger row (`server/provenance/routes.ts:74-83`), so the client write is redundant as well as harmful.

**Fix:** Remove the optimistic write. Keep the flag-resolution write separate if it is still wanted. Let the server's atomic write plus `sync.refresh()` deliver the new status:
```tsx
onApproveStoryboard={() => {
  if (!activeRun?.stage3) return;
  setStoryboardApproving(true);
  void (async () => {
    try {
      await sync.flush();
      const revision = topicProvenance.provenance?.chain.find((n) => n.stage === 'storyboard')?.currentRevision;
      if (!revision) throw new Error('The storyboard is not saved yet.');
      await approveStageApi(activeTopic.id, { stage: 'storyboard', revision });
      pushToast(approveToast('storyboard'), 'success');
    } catch (err) { /* toast as today */ }
    finally { setStoryboardApproving(false); void sync.refresh(); topicProvenance.refresh(); }
  })();
}}
```
Separately (server, Parts 1–2): adoption's migrated-approval insert should run once per topic, keyed by the adoption marker. It should not fire on every `computeProvenance`.

### CR-02: Publishing to platforms is not blocked when the master is not current; the gate also fails open when provenance is missing

**File:** `src/components/Stage5PublisherMonitor.tsx:168-176, 554, 605, 671, 738, 796`; `src/utils/productionRun.ts:129-134`; `src/App.tsx:1247`

**Issue:** `masterCurrent` only feeds `canRecordPublication`, which controls the `Mark published` button, and an informational warning banner. `handlePublishAll` and the per-platform publish buttons check only `masterMp4Filename`, readiness and `publishingPlatform`. A grep of the server shows no `masterCurrent` check on publish routes. Scenario: an editor changes narration in scene 3 after rendering, so the server reports `masterCurrent: false`. The Stage 5 banner shows "Render a master MP4 from the current storyboard…", but `Publish to all` stays enabled and uploads the stale MP4 publicly to TikTok, YouTube, Instagram and Facebook.

`canRecordPublication` also blocks only when `masterCurrent === false`. It allows publication when provenance is `null` (still loading, fetch error, or the 404 `NO_RUN` path) or when it carries the previous topic's value (see WR-03).

**Fix:** Pass a fail-closed `masterCurrent` into Stage 5 and gate every publish action:
```tsx
const masterIsCurrent = provenance?.topicId === topic.id && provenance.masterCurrent === true;
// isExternalRun runs (no master version row) can keep their existing rule explicitly.
disabled={!masterIsCurrent || !masterMp4Filename || readyPlatforms.length === 0 || publishingPlatform !== null}
```
In `handlePublishAll` and `handlePublish`, return early when `!masterIsCurrent`. The server publish routes should enforce the same check (Parts 1–2).

## Warnings

### WR-01: Re-approval dead end: Stage 3 "Approve storyboard" visibility is keyed on the client field, and scene edits keep `'approved'`

**File:** `src/components/Stage3Animator.tsx:109, 111-121, 307-319`; `src/components/Stage4VideoProducer.tsx:756-763`

**Issue:** `handleSceneChange` (pre-existing) calls `onUpdateStoryboard({ ...storyboard, scenes })` and leaves `verificationStatus: 'approved'` in place. After a ledger approval, a narration edit changes the server revision, so the storyboard node becomes `needs_reapproval` and the render is refused. But `isApproved` is still true on the client, so the Stage 3 approve button stays hidden. Stage 4's `ApprovalChain` is rendered without `showStoryboardAction`, so it offers no storyboard action either. The client-side `renderBlocker` also passes, so `Master MP4` is enabled and the server rejects it with the approval message. The only escape is to toggle a critic flag or re-run the critic.

**Fix:** Drive the button and status badge from provenance when it is loaded:
```tsx
const sbNode = provenance?.chain.find((n) => n.stage === 'storyboard');
const isApproved = sbNode ? sbNode.state === 'approved' : storyboard?.verificationStatus === 'approved';
```
Also reset `verificationStatus` to `'draft'` in `handleSceneChange` when content fields change, so the client gates agree with the server.

### WR-02: Storyboard approval approves the server's latest revision, not the one the editor saw

**File:** `src/App.tsx:1131-1135`

**Issue:** The handler fetches fresh provenance and approves `fresh...currentRevision`, so the server's `APPROVAL_STALE` check can never fire. Scenario: Editor B saves a narration change. Editor A's tab has not pulled it yet, A clicks "Approve storyboard", and A approves B's content without ever seeing it. Approvals are supposed to be tied to the exact version they were given for (D-13).

**Fix:** Send the revision from the provenance snapshot that was on screen (`topicProvenance.provenance`, which refreshes on `lastSyncedAt`). If the server returns 409, refresh and ask the editor to review again (see the CR-01 snippet).

### WR-03: `useTopicProvenance` keeps the previous topic's provenance after a topic switch, indefinitely if the new fetch fails

**File:** `src/hooks/useTopicProvenance.ts:324-346`

**Issue:** When `topicId` changes, the effect neither clears `provenance` nor checks `provenance.topicId`. Until the new fetch resolves, and permanently if it errors (for example a 404 for a topic with no run yet), Stage 4 and 5 use topic A's data for topic B. That includes the `StaleNarrationAlert`, the `ApprovalChain`, `describeInvalidation` (`App.tsx:1150`) and `canRecordPublication(... masterCurrent)` (`App.tsx:1247`). Combined with CR-02, topic A's `masterCurrent: true` can enable publishing for topic B.

There is a second race. If a fetch is in flight when `approve()` resolves, the older fetch can land after `setProvenance(next)` and revert the chain to "Not approved".

**Fix:**
```ts
useEffect(() => {
  setProvenance((p) => (p?.topicId === topicId ? p : null));
  ...
}, [topicId, refreshKey, nonce]);
// and expose: provenance: provenance?.topicId === topicId ? provenance : null
```
In `approve()`, bump `nonce` after `setProvenance(next)`, or keep a request sequence number so older responses are dropped.

### WR-04: Autopilot silently skips the voiceover for fresh topics (stale closure)

**File:** `src/App.tsx:432-440, 663`

**Issue:** `submitVoiceoverJob` reads `workspace.runs[targetTopic.id]` from the render in which `handleRunFullPipeline` was created. In autopilot, the storyboard is generated later in the same async call, so that captured `workspace` has no `stage3`. `hasText` is false and the function returns without submitting a job or reporting an error, and the autopilot moves on to Stage 5. The old `runStage4Tts` took a `scenesOverride` for exactly this reason. This change dropped it.

**Fix:** Pass the scenes explicitly or skip the client-side text check (the server already validates narration with `NARRATION_REQUIRED`):
```ts
const submitVoiceoverJob = async (voice, targetTopic = activeTopic, opts = {}, scenes?: StoryboardScene[]) => {
  const source = scenes ?? workspace.runs[targetTopic.id]?.stage3?.scenes ?? [];
  ...
};
// autopilot:
const refined = await runStage3Critic(targetTopic, storyboard);
await submitVoiceoverJob('Kore', targetTopic, {}, refined?.scenes ?? storyboard.scenes);
```

### WR-05: Old voiceover audio survives a new voiceover (preview, WAV download and WebM export use the wrong audio)

**File:** `src/App.tsx:474-489`; `src/components/Stage4VideoProducer.tsx:177-189, 338-347`

**Issue:** On a TTS `succeeded` transition, `upsertRun` spreads `baseStage4`, which still holds the previous `ttsAudioBase64`, and updates only the metadata. The new audio arrives later through `fetchArtifactBase64`, and errors are swallowed (`.catch(() => {})`). Until that fetch lands, and forever if it fails, these all use the old take while the metadata shows the new one: `voiceoverSrc`, `handleDownloadWav`, preview playback and `captureCleanMasterBlob`. In Stage 4, `lazyAudio` is never reset when `voiceoverUrl` changes, and the lazy fetch is skipped while a stale `ttsAudioBase64` exists.

**Fix:** Clear the cached audio when the voiceover changes:
```ts
stage4: { ...baseStage4, ttsAudioBase64: undefined, ttsGeneratedAt: result.generatedAt, ... }
```
In Stage 4, call `setLazyAudio(undefined)` at the start of the lazy-load effect when `voiceoverUrl` changes.

### WR-06: `useControlJob` ignores tracked jobs outside the 24 h list window, so dedup hits and New take become unreachable

**File:** `src/hooks/useJobs.ts:311-316`; `src/utils/jobsStore.ts:135-146`; `src/components/SceneClipControls.tsx:41-50, 98-108`

**Issue:** The server dedups `existing_succeeded` against any succeeded job with the same fingerprint, whatever its age (`server/jobs/repository.ts:119`). The store deliberately fetches tracked jobs outside the list window into `byId` ("so inline panels keep working"), but `useControlJob` searches only `state.active` and `state.recent`. Scenario: an editor clicks "Generate another clip" for a scene whose identical clip was made 3 days ago. The response is `deduplicated: 'succeeded'` with an old job, `useControlJob` returns `null`, no panel renders, and the "already made… New take" notice never shows. Each further click dedups again, so a deliberate paid new take cannot be started from the UI. The same applies to voiceover and render.

**Fix:** Have controls follow the job ID they submitted: keep `submittedJobId` in state and use `useJob(submittedJobId) ?? useControlJob(...)`. Alternatively, include `Object.values(state.byId)` in `useControlJob`'s candidate set.

### WR-07: Voiceover submit and voiceover New take are not guarded against repeat clicks during submission (paid duplicate risk)

**File:** `src/components/Stage4VideoProducer.tsx:979-990, 996-1003`; `src/App.tsx:1176`

**Issue:** `Generate voiceover` is disabled only by `isGeneratingTts`, which comes from the job state. During `sync.flush()` and the POST there is no busy state, which the UI-SPEC requires ("aria-busy and disabled until the server returns the job"). Repeated non-forced clicks are absorbed by server fingerprint dedup.

The New take path is worse. `onGenerateVoiceover` returns `void` (`App.tsx:1176` wraps it in `void …catch(() => {})`), so `JobControlPanel.confirmTake` resolves immediately and closes the dialog before the request is sent. The succeeded panel keeps showing `New take` until the tracked job replaces it. A second confirm in that window sends another `force: true` request with a new idempotency key, which means a second paid ElevenLabs/Gemini synthesis. The project constraint is "no duplicate paid calls on retry". Errors also never reach the dialog.

**Fix:** Make `onGenerateVoiceover` return the promise (`(voice, opts) => submitVoiceoverJob(voice, activeTopic, opts)`), `await` it in `onNewTake`, and add a local `submittingTts` state that disables `Generate voiceover`, `New take` and `Regenerate voiceover, then render` while the submission is in flight.

### WR-08: Poller can spin at 2 s forever on an unfetchable tracked job; `track()` of a terminal job leaves a stale active copy

**File:** `src/utils/jobsStore.ts:89-96, 136-146, 163-166, 203-209`

**Issue:**
1. If `api.get(id)` keeps failing for a tracked job (for example 404 `JOB_NOT_FOUND` after the 90-day purge or a deleted topic), the catch reuses the previous non-terminal copy, or none. `hasActiveWork()` stays true (`!job || !isTerminal`), and the job is never removed from `tracked`. The store then polls every 2 s, plus one extra GET, for the rest of the session.
2. `track(job)` with a terminal job (the cancel response with `cancelled_queued`, or a `succeeded` dedup) updates `byId` but leaves the old queued or running copy in `state.active`. `useControlJob` reads `active` first, so the panel shows "Queued" with a live `Cancel job` button until the next poll. A second cancel then returns `JOB_ALREADY_FINISHED`.

**Fix:**
```ts
} catch (err) {
  if (err instanceof StudioApiError && err.status === 404) { tracked.delete(id); return; }
  ...
}
// track():
const active = state.active.filter((j) => j.id !== job.id);
setState({ ...state, active: isTerminal(job.state) ? active : [job, ...active], byId: { ...state.byId, [job.id]: job } });
```

### WR-09: `Show older` comes back after the last page, and Recent grows past 20 rows

**File:** `src/utils/jobsStore.ts:147-157`

**Issue:**
1. After `loadOlder` reaches the end, `state.olderCursor` is `null`. On the next poll, `state.olderCursor !== null && olderLoaded.length > 0` is false, so `olderCursor` is reset to `list.olderCursor`. `Show older` reappears every 15 s while the tray is open. Clicking it re-reads pages that are already loaded, and all rows dedup away, so nothing visible happens.
2. `olderLoaded` also keeps every job that drops off the server's 20-row or 24 h window naturally, not just pages fetched by `loadOlder`. Recent grows without bound during a session, against the "max 20 rows" contract.

**Fix:** Track the jobs loaded by `loadOlder` in a separate `Set<string>` and an `olderExhausted` flag. Retain only those IDs, and never reset the cursor once the older pages have been fetched to the end.

### WR-10: Jobs tray focus management: Tab cannot reach the dialog's confirm button, and an outside click steals focus

**File:** `src/components/JobsTray.tsx:91-99, 277-293`; `src/utils/useFocusTrap.ts:62-104`

**Issue:**
1. The tray's trap stays active while `JobCancelDialog`/`JobCostDialog` are open, and those dialogs render as siblings outside `containerRef`. Both traps listen on `window`, and the tray's handler runs first. When Tab is pressed on `Keep job`, the tray handler sees focus outside the tray and moves it to the tray's first control. The dialog handler then sees focus outside the dialog and moves it back to `Keep job`. Forward Tab never reaches `Cancel job` or `Retry anyway`, which breaks the alertdialog keyboard contract (WCAG 2.1.1).
2. Clicking outside the tray calls `onClose()`. The trap cleanup then refocuses `previouslyFocused` (the Jobs button) in a `requestAnimationFrame`, taking focus away from the input or control the user just clicked.
3. After a row cancel, the restore target (that row's `Cancel job` button) is gone because `cancelRequested` hides it, so focus drops to `<body>` instead of the row's `Open topic` button as the spec requires.

**Fix:** Pass `active: open && !dialogOpen` to the tray's `useFocusTrap`, or render the dialogs inside `containerRef`. Add a `restoreFocus` option to `useFocusTrap` and set it to `false` for the outside-click close. Before closing the cancel dialog, explicitly focus the row's `Open topic` button.

### WR-11: New buttons lack the `btn` base class and use the undefined `text-muted` utility

**File:** `src/components/ApprovalChain.tsx:53, 60, 88, 102, 109, 124`; `src/components/ArtifactVersions.tsx:57, 77, 153, 216-217, 223, 252, 259`; `src/components/StaleNarrationAlert.tsx:20`

**Issue:** The `.btn` base rule (`src/index.css:314-341`) supplies `min-height: 40px`, padding, radius, border, weight 600 and the disabled cursor. `btn-primary`, `btn-secondary`, `btn-outline` and `btn-ghost` only add colours. So `Approve voiceover`/`Approve master`, the dismiss control, `Versions (n)`, `Download` and the stale-narration primary CTA `Regenerate voiceover, then render` render as unpadded and undersized. They miss the UI-SPEC 40 px touch target and do not match every other button. `text-muted` is not defined anywhere in `index.css` or the Tailwind theme, so captions fall back to full-contrast body text instead of `on-surface-variant`.

**Fix:** Use `className="btn btn-secondary btn-sm"` and the same pattern for the others. Replace `text-muted` with `text-[var(--color-on-surface-variant)]`.

## Info

### IN-01: Retry buttons are not disabled while a retry is in flight

**File:** `src/components/JobStatusPanel.tsx:338-343`; `src/components/JobControlPanel.tsx:99`; `src/components/JobsTray.tsx:58-62, 183`

**Issue:** `retry(false)` and `runRetry` set `busy`, but the Retry buttons never receive it, so a double click sends two POSTs with different idempotency keys. Server fingerprint dedup absorbs the second one, but the UI shows two toasts.

**Fix:** Pass `busy` into `JobStatusPanel` and the tray row, and disable Retry while it is true.

### IN-02: Job response validation is shallow and not linked to the TypeScript types

**File:** `src/utils/jobsApi.ts:374-380, 435-439`

**Issue:** `jobResultSchema` checks only `kind`. Consumers then dereference `result.master.report.passedAllHardChecks` (`Stage4VideoProducer.tsx:189-199`, `productionRun.recordMasterRender`) and `result.clip`, so a malformed payload throws during render. `parse<T>(schema: z.ZodType<unknown>)` casts to `T`, which lets the schema and `types/jobs.ts` drift without a compile error. `provenanceApi.parseOrThrow` already does this correctly. Strict `z.enum` for `step` and `kind` also means one new server step value fails every list poll and flips all clients to "polling lost" during a rolling deploy.

**Fix:** Type the helper as `parse<T>(schema: z.ZodType<T>, …)`, validate the render, tts and clip result shapes with a discriminated union, and consider `.catch()` fallbacks on the step enum.

### IN-03: Hard-coded dialog element IDs

**File:** `src/components/JobCostDialog.tsx:422-433`; `src/components/JobCancelDialog.tsx:503-514`; `src/components/ApprovalChain.tsx:51-52`

**Issue:** IDs such as `job-cost-title`, `job-cancel-body` and `approval-chain-heading` are static. Today only one instance renders at a time, but `JobControlPanel` mounts two `JobCostDialog`s and Stage 4 mounts several panels, so a future change can produce duplicate IDs and break `aria-labelledby`/`aria-describedby`.

**Fix:** Generate the IDs with `useId()`.

### IN-04: Misleading `verificationStatus: 'approved'` literal in the voiceover success handler

**File:** `src/App.tsx:470`

**Issue:** The synthetic `stage3` is only used to seed `buildStage4FromStoryboard` and is not stored, but the literal reads like a client-side approval. This is the last remaining `'approved'` write outside the explicit approve handler.

**Fix:** Change the literal to `'draft'`.

### IN-05: Announcement noise and a missing inline polling-lost notice

**File:** `src/App.tsx:498-500`; `src/components/JobsIndicator.tsx:313-317`; `src/components/JobStatusPanel.tsx:204-208, 315-328`

**Issue:**
- A terminal state of the user's own job is announced up to three times: the App toast, the TopBar live region and the panel's live region.
- Panels for historical failed or interrupted jobs mount with `role="alert"`, so opening Stage 4 announces old failures.
- The UI-SPEC "Can't reach the studio…" notice (`pollingLost`) appears only in the tray, not in inline panels.
- The TopBar region does not re-announce identical consecutive text.

**Fix:** Pick one channel per announcement, use `role="status"` for historical failures, and add the `pollingLost` notice to the inline panels.

### IN-06: Typography off-contract

**File:** `src/components/ApprovalChain.tsx:52`; `src/components/ArtifactVersions.tsx:224-229`

**Issue:** The card heading uses `text-base` (16px) where the spec calls for 20/28 and 600. Table headers use `font-medium` (500), which is outside the allowed weights (400 and 600).

**Fix:** Use the 20px/600 heading style and weight 400 or 600 for the table headers.

### IN-07: Dead code

**File:** `src/hooks/useJobs.ts:299-302`; `src/components/Stage4VideoProducer.tsx:1224`

**Issue:** `useJob` is exported but unused (it would fix WR-06). Stage 4 filters to `kind === 'master'` and also passes `kind="master"`, so the filter runs twice.

**Fix:** Either use `useJob` for WR-06 or remove it, and drop the redundant filter.

### IN-08: `selectiveInvalidationSummary` grammar for three stages

**File:** `src/utils/provenanceCopy.ts:323-330`

**Issue:** For a reset of `['storyboard','voiceover','master']`, the output is "The storyboard, the voiceover and master need re-approval."

**Fix:** Build the list without the per-item "the", then prefix "The" once.

### IN-09: `JobControlPanel` is not keyed by job, and `focusRenderPanel` never resets

**File:** `src/components/Stage4VideoProducer.tsx:787-800, 996-1003`; `src/components/SceneClipControls.tsx:91-100`

**Issue:** When the shown job changes (retry, new take, chain), dialog open state and `prevRef` carry over, and the focus-on-mount effect does not run again, so the second submission does not move focus to the panel.

**Fix:** Add `key={job.id}` and reset `focusRenderPanel` after it is consumed.

### IN-10: Voiceover dedup result is ignored

**File:** `src/App.tsx:446-452`; `src/components/Stage4VideoProducer.tsx:996-1003`

**Issue:** `response.deduplicated` is dropped for TTS submissions, so the voiceover panel never shows the UI-SPEC "already running / already made" notice that render and scene clips show.

**Fix:** Return `deduplicated` from `submitVoiceoverJob` and pass it to the voiceover panel's `dedupNotice`.

---

_Reviewed: 2026-12-18_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
