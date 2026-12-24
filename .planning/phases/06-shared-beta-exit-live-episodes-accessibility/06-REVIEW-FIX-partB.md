# Phase 6 Part B: Review Fix Report (frontend + e2e)

**Source review:** 06-REVIEW.md (Part B)
**Base:** b344bca. **Scope:** all five B-WR plus cheap B-IN items.

## Fixed

| ID | Status | Commit | Change |
|----|--------|--------|--------|
| B-WR-01 | fixed | e1f1a3c | New `src/utils/announceQueue.ts`: per-politeness queue with a blank step, a 250 ms hold, then the next message. Timers replace rAF, which also covers B-IN-01 (background tabs) and unmount cleanup. `LiveAnnouncer` uses it. 6 unit tests in `announceQueue.test.ts`. |
| B-WR-02 | fixed | 30351fd | `detectStartedJobs` (`src/utils/startedJobs.ts`) takes the baseline only once `state.loaded` is true. `JobsIndicator` uses it. 3 unit tests. |
| B-WR-03 | fixed | 1faba38 | The final check now asserts focus on "Mark published". If it is enabled, Enter must unmount the button and show the toast "Marked Topic #N as published.". If it is aria-disabled, `#mark-published-help` must be visible, be referenced by `aria-describedby`, contain no claims blocker, and name a specific remaining blocker. In the run, the flow reaches the enabled branch. |
| B-WR-04 | fixed | 3586b8d | Stage-heading focus is requested only by user actions: sidebar select, open topic in stage, select topic to stage 2, pull next queued, autopilot start. Requests expire after 2 s. Sync, import and other background `activeStage` changes only retitle the page. `focusStageHeadingWhenReady` retries once per frame for up to 30 frames. 3 unit tests added to `stageFocus.test.ts`. |
| B-WR-05 | fixed | 93906df | Each table sits in a `role="region"`, `tabIndex=0`, labelled `overflow-x-auto` wrapper, with `min-w-[34rem]` on the table. The `sr-only` thead is replaced by a visible compact header (Word, Timing controls), so table semantics are kept. `a11y-axe.spec.ts` gains a 390 px scan with the editor expanded; it passes in light and dark. |
| B-IN-02 | fixed | cdac90d | `announce()` takes an `allowRepeat` option. `CitationEditor` validation errors use it. The 2 s de-dup still applies to the job-failure assertive pair, which would otherwise double-speak. 1 unit test. |
| B-IN-05 | fixed (partial) | b9c53b9 | Waiver `expires` is enforced (invalid or lapsed dates throw). `expectFocusVisible` now accepts a box-shadow only when it has at least a 2 px spread on a non-transparent layer. `expectFocusOn` now describes the active element after polling instead of before. |

## Deferred (not done)

- B-IN-05: the "programmatic heading" auto-pass in `expectFocusVisible` is kept. Headings take focus programmatically and a ring there is not required.
- B-IN-03 (toast vs announcement double speak): needs a product decision on one channel per event.
- B-IN-04 (CitationEditor `pendingFocus` lingering): not attempted.
- B-IN-06 (Tab loop cost): not attempted.

## Verification

- `npm run lint`: clean.
- `npm test`: 1178 pass, 0 fail.
- `npm run build`: ok.
- Full `npx playwright test`: 44 passed (8.3 min). No flakes, so no re-run was needed.
- `keyboard.spec.ts` was run three times in isolation during development: once failed on my own first draft of the B-WR-03 assertion (a wrong "Published" locator, fixed), then passed twice.
- No orphan scratch databases found. The `mustangmation` DB and :3100 were not touched. `npm ci` was run in this worktree only.
- Worktree note: the worktree started at c645f06 and was reset to b344bca as instructed.
