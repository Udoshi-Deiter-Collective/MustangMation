---
phase: 05-editorial-integrity-measured-file-qa
part: 3 of 3 (React client, client utils, types, index.html/fonts, e2e)
reviewed: 2026-12-18T00:00:00Z
depth: standard
diff_base: a682f7bd31b2f7d39dacfd189299db9dae358e5d
files_reviewed: 52
files_reviewed_list:
  - e2e/acceptance.spec.ts
  - e2e/approvals.spec.ts
  - e2e/claims.spec.ts
  - e2e/failure.spec.ts
  - e2e/fonts.spec.ts
  - e2e/support/claims.ts
  - index.html
  - src/App.tsx
  - src/components/ApprovalChain.tsx
  - src/components/CitationEditor.tsx
  - src/components/ClaimsSignOffSheet.tsx
  - src/components/FileQaReport.tsx
  - src/components/Stage2ScriptWriter.tsx
  - src/components/Stage3Animator.tsx
  - src/components/Stage4VideoProducer.tsx
  - src/components/Stage5PublisherMonitor.tsx
  - src/components/VideoCatalogue.tsx
  - src/components/WordTimingEditor.tsx
  - src/hooks/useClaimsReview.ts
  - src/index.css
  - src/types/auth.ts
  - src/types/claims.ts
  - src/types/media.ts
  - src/types/pipeline.ts
  - src/types/provenance.ts
  - src/utils/apiClient.ts
  - src/utils/canvasRenderer.ts
  - src/utils/captionTimingEdit.test.ts
  - src/utils/captionTimingEdit.ts
  - src/utils/catalogueMetrics.test.ts
  - src/utils/citations.test.ts
  - src/utils/citations.ts
  - src/utils/claimLint.test.ts
  - src/utils/claimLint.ts
  - src/utils/claimsApi.test.ts
  - src/utils/claimsApi.ts
  - src/utils/claimsView.test.ts
  - src/utils/claimsView.ts
  - src/utils/fileQaView.test.ts
  - src/utils/fileQaView.ts
  - src/utils/fonts.ts
  - src/utils/itemFields.ts
  - src/utils/itemMerge.test.ts
  - src/utils/mediaQaApi.test.ts
  - src/utils/mediaQaApi.ts
  - src/utils/productionRun.test.ts
  - src/utils/productionRun.ts
  - src/utils/provenanceApi.ts
  - src/utils/provenanceCopy.test.ts
  - src/utils/provenanceCopy.ts
  - src/utils/provenanceView.ts
  - src/utils/workspaceSchema.test.ts
  - src/utils/workspaceSchema.ts
findings:
  critical: 0
  warning: 6
  info: 10
  total: 16
status: issues_found
---

# Phase 5: Code Review Report (Part 3: client, utils, types, e2e)

**Reviewed:** 2026-12-18
**Depth:** standard
**Files Reviewed:** 52 (`git diff a682f7b..HEAD` focus)
**Status:** issues_found

## Summary

The security-critical client paths hold:

- **XSS.** Citation URLs become anchors only after an http(s) check in three places: storage (`citationSchema`), the claims API response schema (one bad URL rejects the whole response), and at render time (`citationHref` / `safeHref`). Every external link carries `target="_blank" rel="noopener noreferrer"`. No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `any` appears in the diff.
- **Client publish gating fails closed.** `canRecordPublication` needs `claimsState === 'approved'` and a `measured-1` report. `masterPublishState` returns "not publishable" when provenance is missing, belongs to another topic, or lacks the claims node. That same function gates Stage 5, the Catalogue quick-publish button and "Mark published".
- **Old `workspace.json` still loads.** Every new field (`citations`, `grounding`, `claimFlags`, `captionTimings`, `claimAcknowledgements`) is optional, and `looseObject` keeps unknown keys. The client bounds match the server-side clamps (title 200, quote 200, issue 400, 10 citations, 20 flags).
- **Citation edits behave as D-07 requires.** They touch only `stage2.researchStats`. The storyboard revision does not read stage2, and the claims `research` part hashes url/title/date/dateKind.
- `tsc --noEmit` passes.

The problems are in the editing paths and the tests:

- Citation edits are applied by array index to snapshots taken at render time, so they can overwrite the wrong citation or overwrite concurrent changes.
- The Re-run QA result is written back from a stale `stage4` snapshot.
- Sign-off can be taken against a server revision that does not yet contain the editor's unsynced edits.
- The claims e2e suite relies on fixed sleeps and cannot survive a CI retry.

## Warnings

### WR-01: Removing a source while the edit form is open makes Save replace a different citation

**File:** `src/components/CitationEditor.tsx:186`, `:191-195`, `:220-229`
**Issue:** `editing` stores a numeric index into `citations`. While the edit form is open, the per-row `Replace`/`Remove` buttons stay rendered (only `readOnly` hides them). Here is the failure sequence:

1. The editor clicks Replace on citation 1, so `editing = 1`.
2. They then click Remove on citation 0. The list shifts.
3. `Save source` runs `citations.map((c, i) => (i === editing ? next : c))` and overwrites what used to be citation 2.

The editor-attributed replacement silently destroys an unrelated source, which may be a grounding result. That corrupts the D-03 audit of what was sourced. Rows are also keyed by index (`key={i}`), so React reuses row DOM across the shift.

**Fix:** Do both of these:

- Hide or disable row actions while a form is open.
- Bind the edit to the citation's identity rather than its position.

```tsx
const [editing, setEditing] = useState<{ kind: 'new' } | { kind: 'replace'; url: string } | null>(null);
// rows: key={c.url}; actions: disabled={editing !== null}
const list = editing.kind === 'new'
  ? [...citations, next]
  : citations.map((c) => (c.url === editing.url ? next : c));
if (editing.kind === 'replace' && !citations.some((c) => c.url === editing.url)) {
  setErrors({ url: 'That source no longer exists.' }); return;
}
```

### WR-02: Citation saves replace the whole `researchStats` array with a stale render-time copy

**File:** `src/components/Stage2ScriptWriter.tsx:253-258`, `src/App.tsx:1167-1174`
**Issue:** `onChange` builds the new array from the `script.researchStats` captured at render time, then calls `onUpdateResearchStats(stats)`. `App` then writes `researchStats: stats` inside `upsertRun`, ignoring `prev.stage2.researchStats`.

If anything changes the stats while the citation form is open, the save reverts it and pairs the citations with whatever stat now sits at `idx`. Examples are another editor's sync landing (this phase targets a multi-editor beta) or a research regeneration. The functional updater exists but its `prev` is never used for the stats.

**Fix:** Pass the intent, not the array, and apply it to `prev` with an identity check:

```ts
onUpdateResearchCitations={(statIndex, expected: { value: string; label: string }, citations) =>
  upsertRun(activeTopic.id, (prev) => {
    const stat = prev?.stage2?.researchStats[statIndex];
    if (!prev?.stage2 || !stat || stat.value !== expected.value || stat.label !== expected.label) return prev; // + toast "That stat changed; reopen the source."
    const researchStats = prev.stage2.researchStats.map((s, i) => (i === statIndex ? { ...s, citations } : s));
    return { ...prev, stage2: { ...prev.stage2, researchStats }, updatedAt: new Date().toISOString() };
  })}
```

### WR-03: No duplicate-URL check, so React keys collide and the link-check counts disagree

**File:** `src/components/CitationEditor.tsx:171-189`, `src/components/ClaimsSignOffSheet.tsx:315`, `src/hooks/useClaimsReview.ts:430`
**Issue:** UI-SPEC requires `That source is already listed.` for a duplicate URL on the same stat. Neither `validateCitationInput` nor `save()` checks for this. A duplicate URL then causes three problems:

1. It produces duplicate `key={citation.url}` siblings in the sign-off sheet, which gives a React warning and can mismatch rows on re-render.
2. It collapses to a single entry in the `links` Map.
3. The count no longer matches. `Checking {totalLinks} links…` counts citations, while the final summary counts unique URLs.

**Fix:** Do all three:

- In `save()`, reject a URL that matches `citations.some((c, i) => i !== editingIndex && c.url === url)` with `{ url: 'That source is already listed.' }`.
- Key sheet rows by `${stat.index}:${i}`.
- Compute `totalLinks` from the unique URLs: `new Set(review.stats.flatMap((s) => s.citations.map((c) => c.url))).size`.

### WR-04: Re-run QA result is written back from a stale `stage4` snapshot

**File:** `src/components/Stage4VideoProducer.tsx:204-208`
**Issue:** `handleRequalified` runs after an awaited server call that can take several seconds (ffmpeg plus a layout redraw). It then calls `onUpdateStage4({ ...stage4, masterRender: { ...stage4.masterRender, report } })` using the `stage4` captured when the button was clicked. `App.onUpdateStage4` replaces `stage4` wholesale.

Any change made during the requalify is reverted. That includes a render job completing (a new `masterRender`), a toggle of the YouTube-unlisted checkbox, or caption timings landing. In the render case, the old file's name and URL come back with a report attached.

The write is also redundant. The server route already persists the report (`writeRunReport(topicId, version.filename, report)` in `server/mediaQaRoutes.ts`) and the sync feed delivers it.

**Fix:** Drop the client write and refresh provenance and the run from the server. If an optimistic update is wanted, apply it functionally and only when the file is the same:

```ts
onUpdateStage4Fn((prev) => prev?.masterRender?.filename === result.report.filename
  ? { ...prev, masterRender: { ...prev.masterRender, report: result.report } }
  : prev);
```

### WR-05: The sign-off sheet can sign a server revision that lacks the editor's unsynced edits

**File:** `src/App.tsx:224-228` (`openClaimsSheet`), `src/components/Stage5PublisherMonitor.tsx:331-335`
**Issue:** Citation and script edits are written locally and synced asynchronously. `openClaimsSheet` opens immediately, and `useClaimsReview` fetches `/claims` from the server. So an editor who adds a source and clicks `Review claims` within the sync window reviews, and signs, the previous revision. When the sync lands, the node flips straight to `Needs re-sign-off`.

This fails closed, so it is not a gate bypass. But it causes a confusing double sign-off and records an audit trail for content the editor never saw. The e2e suite works around exactly this with `waitForTimeout(2500)` (see WR-06).

**Fix:** Gate the sheet on the sync queue. Either disable `Review claims` while `syncState.pendingCount > 0` (helper: `Saving your changes…`), or have `openClaimsSheet` await a flush before fetching. Inside the sheet, show `Saving your latest edits…` and keep `Sign off claims` disabled until `pendingCount === 0`.

### WR-06: claims.spec is timing-dependent and cannot recover on a CI retry

**File:** `e2e/claims.spec.ts:35`, `:70`, `:88-103`, `:38`, `:45-49`
**Issue:** Three separate problems:

1. **Fixed sleeps.** Lines 35 and 70 wait 2.5 s and 1.5 s for the workspace save to land. On a loaded CI runner this either flakes or wastes time.
2. **Checks that do not wait.** `isVisible()` and `isEnabled()` (lines 88, 90, 95, 100) return immediately. If Stage 4 has not finished hydrating after `openStage`, every conditional branch is skipped. The test then fails 180 s later at `approveMaster.toBeEnabled`, far from the cause.
3. **Not idempotent.** The suite is `mode: 'serial'`, and CI uses `retries: 1`, which re-runs the whole serial group. After a first attempt has signed off, acknowledged the "always" flag and edited a source, the retry fails deterministically:
   - line 38 fails, because a stale node still shows the "Approved by" meta (the comment in `e2e/support/claims.ts:144` says so);
   - lines 45 and 49 fail, because the flag is already acknowledged, so there is no `Needs decision` and no `Resolve 1 claim flag`.

   So any flake in the 400 s word-timing test turns into a misleading hard failure in test 1. `failure.spec.ts` depends on whatever state claims.spec leaves behind. Its regex accepts both states, which hides the coupling rather than removing it.

**Fix:**

- Replace the sleeps with a deterministic wait. Arm `page.waitForResponse((r) => r.url().includes('/api/workspace') && r.request().method() !== 'GET' && r.ok())` before clicking `Save source`, or use `expect.poll(() => page.request.get('/api/topics/13/claims').then((r) => r.json()).then((j) => j.stats[0].citations.length)).toBeGreaterThan(0)`.
- Before branching, wait for a stable Stage 4 anchor, for example `await expect(page.getByTestId('render-master-button')).toBeVisible()`.
- Make test 1 state-tolerant: assert on the badge text (`Not signed off|Needs re-sign-off`) instead of `not.toContainText('Approved')`, and derive the expected flag count from the sheet. Alternatively, give the claims suite its own topic or reset fixture so retries start clean.

## Info

### IN-01: UI-SPEC copy and badge deviations

**File:** `src/components/ClaimsSignOffSheet.tsx:46`, `src/utils/claimsView.ts:35`, `src/utils/fileQaView.ts:165-168`, `src/components/FileQaReport.tsx:17-18`, `src/components/ApprovalChain.tsx:31`
**Issue:**
- Dead links render in `--color-error`, as plain text rather than a badge with an icon. The spec says dead links use warning tone and never error tone (D-04).
- The `Acknowledged` flag badge is `neutral`. The spec says `ember-badge-info` with the `Info` icon.
- QA results read `Passed`/`Failed`. The spec says `Pass`/`Fail`.
- `Not measured` renders with the error tone and `CircleX`. The spec says `ember-badge-neutral` with `Minus`, while still gating as a fail.
- The chain live region announces `Claims approval reset.` The spec says `Claims sign-off reset. {reason}`.

**Fix:** Align the tones, icons and labels with the 05-UI-SPEC semantic mapping table.

### IN-02: Citation form misses its focus contract and gives misleading over-length copy

**File:** `src/components/CitationEditor.tsx:162-169`, `:188`, `:285-293`; `src/utils/citations.ts:40`
**Issue:**
- Opening the form does not move focus to the URL field. Save and Cancel do not return focus to the invoking control (UI-SPEC interaction rules).
- A title over 200 characters fails `citationSchema` and shows `Enter the publisher or page title.`, which is wrong. The input also has no `maxLength`.

**Fix:**
- Focus the URL input via a ref in `open()`, and keep a ref to the invoker to restore focus afterwards.
- Add `maxLength={200}` to the title input, with a distinct error message for over-length titles.

### IN-03: Tested citation helpers are not the ones the component uses

**File:** `src/utils/citations.ts:47-91`, `:99-106`
**Issue:** `addCitation`, `replaceCitation` and `removeCitation` are used only by `citations.test.ts`. `CitationEditor` re-implements the same logic inline, so the tests do not cover the shipped path, which is where WR-01 lives. `citationHref` also duplicates `claimsView.safeHref`.
**Fix:** Have `CitationEditor` call the helpers, or delete them. Keep one URL guard.

### IN-04: File QA announces on every mount, not on completion

**File:** `src/components/FileQaReport.tsx:72-74`, `:148-149`
**Issue:** The `useEffect([report])` fires on first render. Every time Stage 4 opens with a failed report, screen readers get an assertive `role="alert"` saying "File QA failed: …". UI-SPEC wants the announcement when QA finishes.
**Fix:** Skip the first run (track the previous report in a ref) and announce only when the report identity changes after mount.

### IN-05: Stage 5 blocker wording, coverage and order

**File:** `src/components/Stage5PublisherMonitor.tsx:145`, `:324-344`; `src/utils/productionRun.ts:302-310`
**Issue:**
- While provenance is still loading, `claimsUnknown` shows `Could not confirm sign-off status. Reload to check.`, which reads as an error during a normal load.
- The spec's `File QA failed` blocker (`ember-alert-error`, failed check names, `Open QA report`) is not rendered. The failure surfaces only as a button `title`.
- `publicationBlockers` lists the claims blocker after the file-QA and master-stale entries. The spec says most upstream first.

**Fix:**
- Show the "could not confirm" copy only when `useTopicProvenance` reports an error; use a neutral `Checking sign-off…` while loading.
- Add the QA-failed alert.
- Push the claims blocker before the file and master entries.

### IN-06: The signed-off record cannot be viewed in the UI

**File:** `src/components/ApprovalChain.tsx:79`; `src/components/ClaimsSignOffSheet.tsx` (no use of `review.signedOff`)
**Issue:** `Review claims` is hidden once the node is approved, and the sheet never renders `review.signedOff.details`. That data is the unsourced stats accepted, the acknowledgements and the dead links seen at sign-off, which D-03 and the CONTEXT specifics ask to be shown. The UI-SPEC hint `Signed off with {n} unsourced stat(s).` under the chain meta is also missing.
**Fix:** Keep a `View sign-off` secondary action on an approved claims node that opens the sheet in read-only mode, rendering `signedOff.details`. Add the unsourced hint to the node meta.

### IN-07: WordTimingEditor loads have no ordering guard, and bad input is dropped silently

**File:** `src/components/WordTimingEditor.tsx:104-117`, `:54-58`
**Issue:**
- `load()` has no request sequence or abort. Two quick `Reload timings` clicks, or a reload while `save()` is in flight, can apply responses out of order, so an older view or draft wins. Cross-topic leakage is avoided only because Stage 4 is keyed by topic.
- A value that does not parse (for example `abc`) silently reverts on blur, with no message.

**Fix:**
- Add a `requestId` ref (as `useClaimsReview` does) and ignore stale responses.
- On a failed parse, keep the text and show `Enter a time in seconds.` with `aria-invalid`.

### IN-08: The 409 path reloads twice, and each reload re-runs the link check into the cooldown

**File:** `src/hooks/useClaimsReview.ts:469`, `:503`; `src/components/ClaimsSignOffSheet.tsx:249`
**Issue:** On `APPROVAL_STALE`, the hook already bumps `nonce`, which reloads. The sheet then also shows `Reload review`, which bumps it again. Every reload re-POSTs `/claims/link-check`, which hits the server cooldown. That replaces a completed `n reachable, …` summary with `Link checks were run a moment ago.`
**Fix:** Either do not auto-reload on 409 (let the button do it), or hide the button once the reload has completed. Also skip `checkLinks()` on reloads when link results already exist for the same URL set.

### IN-09: React hook and ref hygiene

**File:** `src/App.tsx:1400`, `src/components/ClaimsSignOffSheet.tsx:161`, `:181-187`
**Issue:**
- `claimsReturnFocus.current` is read during render.
- `onSignedOffRef.current = onSignedOff` is assigned during render.
- An effect deliberately omits `onClose` from its deps.

These work today, but they break under the React Compiler's rules and would be flagged by `eslint-plugin-react-hooks`. The project's `lint` script is `tsc` only, so nothing catches them.
**Fix:**
- Store the return-focus element in state, or pass the ref object itself.
- Update `onSignedOffRef` inside `useLayoutEffect`.
- Consider adding `eslint-plugin-react-hooks` to CI.

### IN-10: Small date and e2e-helper issues

**File:** `src/components/CitationEditor.tsx:149-151`; `e2e/support/claims.ts:155`; `e2e/fonts.spec.ts:35-39`
**Issue:**
- `today()` uses the UTC date, so in US evenings the default `Accessed` date is tomorrow.
- `ensureClaimsSignedOff` claims to be idempotent but requires at least one flag (`flags.first()` visible). It times out on a run with no wording flags.
- `fonts.spec` relies on `document.fonts.check`, which per spec returns true when no matching face is declared at all.

**Fix:**
- Build the default date from local date parts (`toLocaleDateString('en-CA')`).
- Wait for either `claims-flag` or the `No wording flags` text.
- Assert `(await document.fonts.load(f)).length > 0` for each brand face.

---

_Reviewed: 2026-12-18_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
