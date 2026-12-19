---
phase: 05-editorial-integrity-measured-file-qa
part: 3 of 3 (React client, client utils, types, e2e)
fixed_at: 2026-12-19T00:30:00Z
review_path: .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW-part3.md
iteration: 1
fix_scope: critical_warning
findings_in_scope: 6
fixed: 6
skipped: 0
status: all_fixed
---

# Phase 5: Code Review Fix Report (Part 3: client, utils, types, e2e)

**Fixed at:** 2026-12-19T00:30:00Z
**Source review:** .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW-part3.md
**Iteration:** 1
**Base:** a9a8759

**Summary:**
- Findings in scope: 6 (WR-01..WR-06; no criticals; Info findings out of scope)
- Fixed: 6
- Skipped: 0
- Server changes required: none. All fixes are in `src/` and `e2e/`.

## Fixed Issues

### WR-01: Removing a source while the edit form is open makes Save replace a different citation

**Files modified:** `src/utils/citations.ts`, `src/utils/citations.test.ts`, `src/components/CitationEditor.tsx`, `src/components/Stage2ScriptWriter.tsx`
**Commit:** bd0f5c1
**Status:** fixed: requires human verification (state-handling logic)
**Applied fix:**
- The editor's `editing` state is now `{ kind: 'new' } | { kind: 'replace'; target: ResearchCitation }`. It no longer holds a numeric index.
- Edits are emitted as `CitationEdit` operations (`add` / `replace` / `remove`). The new `applyCitationEdit` applies each one and matches the target by citation content (`sameCitation`: url, title, date, dateKind, origin, addedByLabel, resolvedFrom). If the target has gone, it refuses with `That source no longer exists.`
- The row `Replace` / `Remove` buttons are disabled while a form is open.
- Rows are keyed by `citationRowKeys` (URL plus occurrence count) instead of the array index.
- New unit tests cover:
  - a replace after an earlier remove lands on the right source;
  - a replace or remove of a source that has gone is refused;
  - the 10-source cap;
  - unique row keys.

### WR-02: Citation saves replace the whole `researchStats` array with a stale render-time copy

**Files modified:** `src/utils/citations.ts`, `src/utils/citations.test.ts`, `src/components/Stage2ScriptWriter.tsx`, `src/App.tsx`
**Commit:** a91fdd8
**Status:** fixed: requires human verification (state-handling logic)
**Applied fix:**
- `Stage2ScriptWriter` now passes the edit intent through `onEditResearchCitations(statIndex, { value, label }, edit)`: the stat index, the stat's expected value and label, and the edit. It no longer passes a whole `researchStats` array.
- `App` checks the edit against the latest committed workspace so it can report an error. It then re-applies the edit to `prev` inside the `setWorkspace` updater using `patchStatCitations`. That function only touches the one stat, and only if that stat still has the expected value and label.
- If the stat changed, the save is refused with `That stat changed while you were editing. Reopen the source and try again.` The error shows on the form; for a refused remove it shows as an error toast.
- Unit tests show that concurrent changes to other stats, and to other sources on the same stat, survive. They also cover the refusal when the stat at that index changed.

### WR-03: No duplicate-URL check, so React keys collide and the link-check counts disagree

**Files modified:** `src/utils/citations.ts`, `src/utils/citations.test.ts`, `src/utils/claimsView.ts`, `src/utils/claimsView.test.ts`, `src/components/ClaimsSignOffSheet.tsx`
**Commit:** 3ecc2a4
**Applied fix:**
- `applyCitationEdit` refuses a URL that is already on the same stat, with the UI-SPEC copy `That source is already listed.` on the URL field. Replacing a source with its own URL, for example to fix its title, is allowed.
- Sign-off sheet rows are keyed `${stat.index}:${i}`.
- `Checking {n} links…` now uses `uniqueLinkCount()` (distinct URLs). It matches the URL-keyed results map and the final summary.
- The e2e suite (WR-06) also checks the duplicate refusal in the browser.

### WR-04: Re-run QA result is written back from a stale `stage4` snapshot

**Files modified:** `src/components/Stage4VideoProducer.tsx`, `src/App.tsx`
**Commit:** dd70ee8
**Status:** fixed: requires human verification (state-handling logic)
**Applied fix:**
- `handleRequalified` no longer calls `onUpdateStage4` with the stage4 it captured before the await.
- It now calls the new `onRefreshWorkspace` prop, which `App` wires to `sync.refresh()` to pull the change feed, and then refreshes provenance.
- The server route (`writeRunReport`) already stores the report on the run, and only while the run still records that same file. So the client gets the authoritative report and never reverts a render, timing or settings change that landed during the requalify.
- Side effect: external-upload masters now also refresh provenance after Re-run QA. Before, the early `return` skipped it.
- No unit test was added, because this change removes a client write rather than adding logic. The full e2e run covers the Stage 4 render paths.

### WR-05: The sign-off sheet can sign a server revision that lacks the editor's unsynced edits

**Files modified:** `src/utils/claimsView.ts`, `src/utils/claimsView.test.ts`, `src/App.tsx`, `src/components/ApprovalChain.tsx`, `src/components/Stage4VideoProducer.tsx`, `src/components/Stage5PublisherMonitor.tsx`, `src/components/ClaimsSignOffSheet.tsx`, `e2e/claims.spec.ts`
**Commit:** 9c85b5c
**Status:** fixed: requires human verification (gating logic)
**Applied fix:**
- New `claimsReviewWait(syncState)` returns a wait message while `pendingCount > 0` or a save is in flight (`status === 'saving'`):
  - `Saving your latest edits… Claims can be reviewed once they are saved.`
  - when offline: `Your latest edits are not saved yet. Claims can be reviewed once they reach the server.`
- While that message is set:
  - The approval chain's `Review claims` and Stage 5's `Review and sign off claims` are disabled. The helper text is linked with `aria-describedby`.
  - `openClaimsSheet` refuses to open the sheet.
  - Inside the sheet, `Sign off claims` stays disabled and the footer helper shows the wait message.
- A batch the server refuses is rolled back by the sync engine, so `pendingCount` cannot stay stuck above zero for refused edits. While offline, the review stays held on purpose until the edits reach the server.
- The 2.5 s `waitForTimeout` in `claims.spec` is removed. Playwright's `click()` now waits for the button to become enabled.
- Unit tests cover the ready, saving, in-flight-only and offline cases.

### WR-06: claims.spec is timing-dependent and cannot recover on a CI retry

**Files modified:** `e2e/claims.spec.ts`, `e2e/support/claims.ts`, `e2e/failure.spec.ts`, `e2e/visual.spec.ts`
**Commits:** be6db32, 0135bf2 (follow-up)
**Applied fix:**
- **Own fixture.** `createSampleCopyTopic(browser, title)` in `e2e/support/claims.ts` reserves a topic id through `/api/workspace/ids`. It then creates a topic plus a pristine copy of `SAMPLE_RUN_TOPIC_13` through `/api/workspace/batch`: status `producing`, no sources, no acknowledgements, no approvals. `claims.spec` calls it in `beforeAll`, so every attempt, including a CI retry that re-runs the serial group, starts on a clean topic. Test 1 records its own storyboard approval (Re-open flag, then Approve), so the suite no longer relies on `approvals.spec` having run first.
- **No fixed sleeps.** Both `waitForTimeout` calls are gone. `waitForEditsSaved()` waits for `Review claims` to be enabled, which is the WR-05 signal that the save landed.
- **No non-waiting branches.** The word-timing test waits for a stable anchor (`render-master-button` visible, Storyboard approved). It then runs a deterministic generate voiceover → approve → render → approve master flow, with no `isVisible()` / `isEnabled()` branching. It compares settled claims-node text before and after the timing save.
- **Strict assertions kept.** Test 1 asserts `Not signed off`, exactly one `Needs decision` flag and `Resolve 1 claim flag…`. This is deterministic now that the topic is fresh. It also asserts the duplicate-URL refusal.
- **failure.spec decoupled.** Topic 013's claims are no longer touched by `claims.spec`, so the claims blocker regex is tightened to `Claims haven't been signed off`. The one tolerated alternative is a retry of the same test that already signed off on its earlier attempt. That is detected from the claims node in the page, not assumed.
- **Cleanup (follow-up 0135bf2).** The first full e2e run found a regression this fixture introduced. The extra topic added a second catalogue entry, so `visual.spec`'s strict `Edit 48h stats` click matched two buttons. The fix has three parts:
  - `claims.spec` now calls `removeSampleCopyTopic` in `afterAll`. It first points the account's remembered view back at Topic 013, so the next sign-in does not reopen a deleted topic and trigger a provenance 404. It then soft-deletes the run and the topic through `/api/workspace/batch`.
  - `visual.spec` scopes that click to `.first()`.
  - `claims.spec` + `visual.spec` together: 10/10 passed.
- **Retry check.** `npx playwright test e2e/claims.spec.ts e2e/failure.spec.ts --repeat-each=2` passed 12/12 against one shared DB. The second pass exercised both the fresh-topic path and failure.spec's own-retry path.

## Verification

Run from the worktree at `0135bf2`.

| Check | Result |
|-------|--------|
| `npm run lint` (`tsc --noEmit`) | Pass |
| `npm run build` | Pass. Only the existing chunk-size advisory. |
| `npm test` | 1089/1090 pass. The 1 failure is not caused by these fixes; see below. |
| `npm run test:e2e` (full, with fresh build) | **39/39 passed** (3.7 min). The first full run before the follow-up was 38/39; `visual.spec` catalogue flow failed, fixed in 0135bf2. |
| `claims.spec` + `failure.spec --repeat-each=2` | 12/12 passed. This simulates a CI retry against a shared DB. |
| Scratch DBs / data dirs after runs | 0 `mustangmation_e2e_*` databases, 0 `/tmp/mustangmation-e2e-*` dirs |

**Unit-test failure (not caused by these fixes):** `server/auth/audit.test.ts` › `listAudit paginates, filters and validates` (line 70) fails every time it runs, on its own too.
- The test builds `today` from the UTC date (`new Date().toISOString().slice(0, 10)`). The run happened at 00:30 UTC, which is 19:30 local time on Dec 18, so the `from: today, to: today` window does not contain the audit row the test just wrote.
- This is a date-boundary bug in a server test. These fixes touch no `server/` files, and that test imports only `server/auth`.
- It is left for the server-side fixers and will pass outside the UTC/local date gap.

**Pre-existing, unrelated:** the first sign-in on a fresh e2e DB logs one `GET /api/topics/:topicId/provenance` 404. It appears before `acceptance.spec` in the run without these changes too.

**Server changes required:** none.

---

_Fixed: 2026-12-19T00:30:00Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
