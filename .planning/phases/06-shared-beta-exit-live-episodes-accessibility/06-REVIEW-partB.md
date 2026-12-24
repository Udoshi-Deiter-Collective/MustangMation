---
phase: 06-shared-beta-exit-live-episodes-accessibility
reviewed: 2026-12-19T00:00:00Z
depth: standard
part: B (frontend + e2e)
files_reviewed: 44
files_reviewed_list:
  - e2e/a11y-axe.spec.ts
  - e2e/a11y-offpath.spec.ts
  - e2e/claims.spec.ts
  - e2e/global-teardown.ts
  - e2e/jobs.spec.ts
  - e2e/keyboard.spec.ts
  - e2e/support/axe-waivers.ts
  - e2e/support/axe.ts
  - e2e/support/claims.ts
  - e2e/support/keyboard.ts
  - e2e/support/studio.ts
  - src/App.tsx
  - src/components/ApprovalChain.tsx
  - src/components/CitationEditor.tsx
  - src/components/ClaimsSignOffSheet.tsx
  - src/components/FileQaReport.tsx
  - src/components/ImportConfirmDialog.tsx
  - src/components/JobCancelDialog.tsx
  - src/components/JobCostDialog.tsx
  - src/components/JobStatusPanel.tsx
  - src/components/JobsIndicator.tsx
  - src/components/JobsTray.tsx
  - src/components/LiveAnnouncer.tsx
  - src/components/PlaybookRulesView.tsx
  - src/components/ScriptTuningPanel.tsx
  - src/components/Sidebar.tsx
  - src/components/Stage1TopicList.tsx
  - src/components/Stage2ScriptWriter.tsx
  - src/components/Stage4VideoProducer.tsx
  - src/components/Stage5PublisherMonitor.tsx
  - src/components/StudioLogin.tsx
  - src/components/ToastRegion.tsx
  - src/components/TopBar.tsx
  - src/components/WordTimingEditor.tsx
  - src/index.css
  - src/main.tsx
  - src/utils/announce.ts
  - src/utils/jobAnnounce.ts
  - src/utils/jobFormat.ts
  - src/utils/stageFocus.ts
  - src/utils/useFocusTrap.ts
findings:
  critical: 0
  warning: 5
  info: 6
  total: 11
status: issues_found
---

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

### WR-01: LiveAnnouncer drops the first of two distinct same-politeness messages in one frame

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

### WR-02: JobsIndicator announces already-running jobs as "started" after page load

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

### WR-03: Keyboard spec's final "Mark published" assertion cannot fail

**File:** `e2e/keyboard.spec.ts:185-196`
**Issue:**
- In the aria-disabled branch the test passes as long as `aria-describedby` points at visible elements. It never proves the publish-ready state was reached, even though the test is titled "sign-in to publish-ready". After a correct claims sign-off the button should be enabled in this flow.
- In the enabled branch, `getByText(/published/i).first()` matches almost anything: the "Mark published" button itself (until it unmounts), "unpublished" copy, and help text. It passes even if the click did nothing.
- The aria-disabled branch is a silent escape hatch for exactly the regression the spec is meant to catch.

**Fix:** Decide the expected state and assert it. If the flow is meant to be publish-ready, do `await expect(markPublished).not.toHaveAttribute('aria-disabled', 'true')`, then press Enter and assert something specific, such as a topic status badge, `topic.status === 'published'` via the API, or a specific toast.

### WR-04: Stage-heading focus effect can steal focus on non-user stage changes

**File:** `src/App.tsx:114-131`
**Issue:**
- The effect fires on any change of `workspace.activeStage`, then focuses the h1 after one rAF. `activeStage` is part of the synced workspace (`useWorkspaceSync`).
- Any remote or background write that changes it (a sync pull or conflict resolution, import, a topic-selection handoff) moves keyboard focus off whatever the user was editing. The stated contract is "must not steal focus on reload or background updates".
- The reload case is handled by `stageFirstRun`. The background case is not.
- A single rAF also assumes the new stage's `<h1>` is already mounted. If a stage renders its h1 after async data, `focusStageHeading` returns false silently and focus stays on a now-unmounted sidebar element, so it falls to body. There is no retry.

**Fix:**
- Drive focus from explicit user actions (sidebar and handoff handlers set a "focus on next stage render" ref) instead of from the state value alone, or at least skip when `document.activeElement` is inside `main` and is not body or the old nav control.
- Consider re-checking for the h1 for a few frames.

### WR-05: WordTimingEditor list to table conversion loses the mobile layout

**File:** `src/components/WordTimingEditor.tsx:336-346,356-362,430-433` (diff hunks around the former `<ul>`)
**Issue:**
- The old row was `flex flex-col md:flex-row`, so at 390 px the word label stacked above its controls. A `<tr>` cannot stack cells, so the label `<th>` and the controls `<td>` now sit side by side at every width.
- The `<th>` has `truncate` and `min-w-0`, but table cells ignore those without a width constraint. Only `md:w-48` constrains it, so on phones the controls cell (flex-wrap of two time inputs and buttons) is squeezed or the table overflows horizontally.
- `min-h-[44px]` on `<tr>` has no effect.
- `sr-only` (absolute positioning) on `<thead>` is unreliable across browsers and can drop the table out of the table layout box.
- The axe phone scan runs with the editor closed, so this is not covered by any test.

**Fix:** Use `table-fixed` with explicit column widths, and apply `block`/`flex-col` to the `tr`, `th` and `td` below `md`. Alternatively keep the `<ul>` and give each row `role="group"` with an `aria-label`. Add a 390 px axe scan or screenshot with the editor expanded.

## Info

### IN-01: LiveAnnouncer text can go stale in background tabs
**File:** `src/components/LiveAnnouncer.tsx:21-27`
rAF does not fire in hidden tabs. The 7 s clear timer then runs first, and when the tab becomes visible the deferred `setText` sets a message that is never cleared (the clear timer has already fired). Use `setTimeout(…, 50)` instead of rAF, or clear again after setting. The pending rAF is also not cancelled on unmount. The effect cleanup clears timers but not frames, and React 18 ignores the late setState, so this is harmless.

### IN-02: 2 s de-dup can swallow a legitimate repeat of a validation error
**File:** `src/utils/announce.ts:25-28`, `src/components/CitationEditor.tsx:95,114`
Pressing Save twice within 2 s with the same error produces no second announcement. The inline error is probably already announced, but this is a silent repeat. Acceptable if intentional; consider skipping de-dup for `assertive`.

### IN-03: Possible double speak between toasts and announcements
**File:** `src/components/ToastRegion.tsx:25`, `src/components/JobsIndicator.tsx:22`
A job cancel produces the toast "Job cancelled." (role=status) and the announcement "<Op> cancelled." (polite region). They differ in text, so de-dup cannot help. Consider choosing one channel per event.

### IN-04: CitationEditor `pendingFocus` can linger
**File:** `src/components/CitationEditor.tsx:~76-90,140`
`remove()` sets `pendingFocus` before `onEdit`. If `onEdit` is a no-op or fails (the return value is ignored), `pendingFocus` stays set and is consumed by the next unrelated `citations.length` or `editing` change, which could steal focus. Clear it when the removal does not change the length, or set it only on a success signal.

### IN-05: Axe support weaknesses
**File:** `e2e/support/axe.ts:25-29`, `e2e/support/keyboard.ts:17-25`
- `validateWaivers` checks reason and owner but ignores `expires`, so waivers never lapse.
- `expectFocusVisible` accepts any non-`none` box-shadow. Many elements carry decorative shadows, so it can pass without a focus ring.
- It auto-passes any `h1/h2/main[tabindex=-1]` focus.
- `expectFocusOn`'s poll `message` is evaluated once, before polling, so it shows stale active-element info.

### IN-06: e2e flakiness and cost risks
**File:** `e2e/keyboard.spec.ts:21-29,150`
- `reach()` tries up to 120 Tab presses, then up to 900 Shift+Tab presses. `pressUntilFocused(..., max: 1500)` in the timings flow is the same pattern. Each press is a round trip, so a miss costs minutes before failing, and the long runs leave little margin inside the 900 s test timeout.
- Prefer scoping Tab loops (focus a nearby landmark first).
- Positive points: the keyboard spec uses only `page.keyboard.*` (plus `setFiles` on the file chooser and `page.request`), with no pointer APIs, and it does not rely on `{ force: true }`.
- `e2e/a11y-axe.spec.ts` selects `getByRole('button', { name: 'Cancel job' })` by substring. It currently resolves uniquely because the alertdialog is scoped, but the tray rows' accessible names are now `Cancel job: Topic …`, so keep the scoping.

---

_Reviewed: 2026-12-19_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
