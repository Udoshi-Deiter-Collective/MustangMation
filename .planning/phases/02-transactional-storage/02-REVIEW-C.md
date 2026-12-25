---
phase: 02-transactional-storage
area: C (browser client + e2e)
reviewed: 2026-12-17T00:00:00Z
depth: standard (deep on sync engine)
reviewed_ref: feature/phase-02-transactional-storage @ 3253713 (diff base 2120d43)
files_reviewed: 25
files_reviewed_list:
  - src/utils/workspaceSync.ts
  - src/hooks/useWorkspaceSync.ts
  - src/utils/workspaceView.ts
  - src/utils/viewState.ts
  - src/utils/studioRequest.ts
  - src/utils/apiClient.ts
  - src/utils/apiError.ts
  - src/utils/taxonomy.ts
  - src/utils/workspaceSchema.ts
  - src/utils/itemMerge.ts
  - src/utils/workspaceDiff.ts
  - src/App.tsx
  - src/components/AdminPanel.tsx
  - src/components/AdminPillarsTopicsPanel.tsx
  - src/components/ConflictDraftsPanel.tsx
  - src/components/ImportConfirmDialog.tsx
  - src/components/Stage5PublisherMonitor.tsx
  - src/components/UploadVideoModal.tsx
  - src/components/VideoCatalogue.tsx
  - src/utils/workspaceSync.test.ts
  - e2e/acceptance.spec.ts
  - e2e/concurrent-editors.spec.ts
  - e2e/visual.spec.ts
  - e2e/global-teardown.ts
  - playwright.config.ts
findings:
  critical: 2
  warning: 7
  info: 9
  total: 18
status: issues_found
---

# Phase 2: Code Review Report, Area C (browser client + e2e)

**Reviewed:** 2026-12-17
**Depth:** standard, deep on the sync engine
**Files Reviewed:** 25
**Status:** issues_found

> Note: during the review the shared checkout at ~/Github/UDC/Mustangmation was switched to `main` by another session, so
> the files listed above did not exist on disk. Everything was reviewed from git objects of
> `feature/phase-02-transactional-storage` (3253713), extracted to a scratch copy. Four suspected engine bugs were confirmed by
> adding probe tests to a **scratch copy** of `workspaceSync.test.ts` that use its own FakeServer, then running `tsx --test`.
> No repo files were modified.

## Summary

XSS is not a concern here. The drafts panel, import dialog and error references render everything as JSX text, and
correlation IDs are UUID-gated. The focus trap and Escape handling are correct. Polling is gated on visibility and cleaned
up on unmount. `main.tsx` does not use StrictMode, so double-mount is not a live issue. Server-side idempotency (body hash,
in-progress 409, heartbeat lock) is sound.

The serious problems are in how the sync engine reconciles a finished batch with what the editor did while it was in flight,
and in how it moves the change-feed cursor:

- **CR-01:** every successful save jumps the change-feed cursor to the server's global maximum. Other editors' changes that
  landed between the last poll and the save are never shown in this browser. Probe-confirmed.
- **CR-02:** a rejected write (or a whole-batch 4xx) reverts the entire item to the baseline. Edits made to other fields of
  that item while the batch was in flight are silently lost, with no draft. Probe-confirmed.
- **WR-01:** if the editor keeps typing in the same field while a save is in flight, the edit conflicts with itself. The text
  jumps back under the cursor and the newer keystrokes become a "Changed by someone else" draft. Probe-confirmed.
- **WR-02:** the hook's `setWorkspace` replaces the whole document using the last *rendered* state. An input event that
  arrives between an engine update and React's re-render pushes a stale copy and reverts another editor's change on the
  server.

The unit suite did not catch any of these. Its in-flight test only edits a *different* field and never checks a rejected
or interleaved case. The FakeServer returns a global cursor exactly like the real one, so the cursor skip is invisible
unless a test inserts an external change before a save and then refreshes.

## Critical Issues

### C-CR-01: A batch response moves the change-feed cursor past other editors' unseen changes

**File:** `src/utils/workspaceSync.ts:390`. Server side of the contract: `server/db/workspaceRepository.ts:198-200` returns
`currentCursor()`, the global max `change_seq`.
**Issue:** `applyResults` sets `baseline.cursor = response.cursor`. The batch cursor is the global maximum after the commit, not
"everything this client has applied". Any change another editor committed after this browser's last `fetchChanges` and before
its batch has `change_seq` below the new cursor, so `listChangesSince` never returns it. The item stays stale in this browser
until that row changes again or the page reloads. This defeats D-08 ("editors see others' changes") deterministically, every
time two editors are active within one poll interval (12 s).
**Failure scenario (probe-confirmed):** Editor A's last poll is at cursor 100. Editor B retitles topic 14 (seq 101). A saves an
edit to topic 13 and the response cursor is 102. A's later refreshes ask for `since=102`, so topic 14 keeps its old title for
A indefinitely. In the probe, A still showed `the original topic title` after two refreshes while the server held `Remote title`.
Consequences go beyond display. A's Stage 5 publish payload is built from local `stage5.package`
(`Stage5PublisherMonitor.tsx`), so A can publish a package B already corrected. A's later same-field edits to that item
also surface as conflicts against a version A never saw.
**Fix:** a batch must never advance the feed cursor. Per-item versions already stop the feed from re-applying the client's own
results.
```ts
// applyResults
this.baseline = { data: baseData, versions, cursor: this.baseline.cursor };
```
Optionally call `void this.refresh()` after a successful batch so interleaved changes arrive promptly. Add a unit test:
`server.external(other)` → edit + flush → refresh → assert the other item updated.

### C-CR-02: A rejected or failed batch reverts whole items and silently drops edits made during the flight

**File:** `src/utils/workspaceSync.ts:366-371` (per-result `rejected`) and `:350-353` + `:395-402` (`failBatch` → `revertItems`)
**Issue:** On rejection the code writes the baseline copy of the *whole item* over `local`. Drafts are created only from the
batch's own `write.changes`. Edits the editor made to the same item after the batch was formed (other fields, typed during
the flight) are overwritten and never drafted. This breaks D-07: "Nothing is ever dropped silently."
**Failure scenario (probe-confirmed):** the batch contains topic 13 `title`. While it is in flight the editor edits topic 13
`learningPearl`. The server rejects the title write, for example with a validation failure, a 400/413/422 on the whole batch,
or a server-owned field. After the response, `learningPearl` is back to the original text and the only draft is for `title`.
The pearl edit is gone with no notice.
**Fix:** revert only the fields that were in the rejected write, not the item.
```ts
// rejected update: roll back just the written fields on top of the current local item
const current = itemValue(local, write.kind, write.id);
if (write.op === 'update' && current !== null) {
  const rollback = write.changes.map((c) => ({ field: c.field, next: c.base }));
  local = setItemValue(local, write.kind, write.id, applyFieldUpdates(write.kind, write.id, current, rollback), 'end');
} else if (write.op === 'create') {
  local = setItemValue(local, write.kind, write.id, null, 'end'); // draft holds the full value
} // delete rejected: restore baseline item
```
Apply the same logic in `failBatch`. Add a test that edits a second field of the same item during the flight, rejects the
first write, and asserts the second edit survives.

## Warnings

### C-WR-01: Continuing to type in the same field during a save makes the edit conflict with itself and reverts the text

**File:** `src/utils/workspaceSync.ts:377-384` (also `:228-233` for a replayed or retried batch seen through refresh)
**Issue:** After a successful write, `rebaseItem(base = old baseline, local, server)` treats `base → local` as unsynced
edits. If the editor changed the same field again during the flight, local holds B, the server holds A (the sent value) and
base holds the old value. `mergeFields` sees `cur(A) != base` and `cur != next(B)` and reports a conflict. The merged value
is the server's A, so the field in the UI jumps back to A and B goes into a draft labelled "Changed by someone else".
**Failure scenario (probe-confirmed):** the editor types "Hel", pauses for more than 400 ms (debounce, so the POST starts),
then types "lo" before the response arrives. The result is title = "Hel" plus a draft `yours: "Hello", theirs: "Hel"`. With
real network latency (100–300 ms to prod) this happens routinely during normal typing. The same happens when a persisted
pending batch is replayed after reload and the editor re-types the same field before it lands.
**Fix:** rebase local edits against what *this client sent*, not the old baseline. For an applied or unchanged result whose
write was an update, compute `sentBase = applyFieldUpdates(kind, id, baseItem, write.changes)` (or the create value) and call
`rebaseItem(kind, id, sentBase, localItem, server)`. Then B is a local change relative to A and merges cleanly. Add a unit test
with a same-field edit while the gate is held.

### C-WR-02: `setWorkspace` rebuilds the full document from the last rendered state and can push a stale copy over newer server data

**File:** `src/hooks/useWorkspaceSync.ts:56-57, 68-78` with `src/utils/workspaceSync.ts:176-181`
**Issue:** `prev` comes from `latest.current`, which is set only during render. The engine changes `local` asynchronously
(`applyRemoteChanges`, `applyResults`) and only *schedules* a React render through `onState`. Any user event handled before
that render runs the updater on the stale `prev`. `sync.edit(data)` then *replaces* `local` with a full document that lacks the
just-merged remote change. `diffWorkspace` sees that field differing from the new baseline and writes the old value back
(`base` = the remote value, so the server accepts it). The other editor's change is reverted silently. This is the
"stale local copy pushed over newer server data" the context forbids. It is a narrow timing window (one task), but keystrokes
during a 12 s poll arrival are enough to hit it.
**Fix:** derive `prev` from the engine's current data, not the render snapshot, and pass an updater to `edit`.
```ts
sync.edit((current) => {
  const prev = combineWorkspace(current, viewRef.current);
  const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(prev) : valueOrUpdater;
  const { data, view } = splitWorkspaceUpdate(prev, next);
  if (view) setView(view);
  return data ?? current;
});
```
Have `edit` skip the flush/emit when the updater returns `current`. Value-form calls (`setWorkspace(obj)`) are inherently
stale. Consider restricting the dispatch type to updaters.

### C-WR-03: Unsent edits are not durable, despite the notice saying they are "kept in this browser"

**File:** `src/utils/workspaceSync.ts:297-311, 151-156, 518-526`; `src/App.tsx:70-73`
**Issue:** Only the single `pending` batch is written to localStorage. While that batch is retrying (offline/5xx), every later
edit exists only in memory. `runFlush` returns as soon as the pending batch fails, so the new edits are never batched or
persisted. `stop()` (sign-out / unmount) cancels the debounce timer without flushing. There is no `beforeunload`/`pagehide`
guard anywhere in `src/`. Meanwhile the offline banner says: "They are kept in this browser and sent when the server is
reachable."
**Failure scenario:** the server is unreachable for 10 minutes. The editor keeps working, the banner promises the changes are
kept, and the editor closes the tab or reloads. Only the first batch survives and everything else is lost. Separately, an
editor who signs out within 400 ms of a keystroke loses that keystroke.
**Fix:** persist unsent intent and not just the in-flight batch. Simplest: persist `{ baselineCursor, versions, localDiff }`
(the `diffWorkspace(baseline, local)` writes) on every edit and replay it through rebase at start. Alternatively, warn on
`beforeunload` when `pendingCount > 0 || pending`. Make `stop()` call `flush()` before marking stopped. Correct the banner text
to match what is actually guaranteed.

### C-WR-04: Two tabs in one browser overwrite each other's pending batch and drafts in localStorage

**File:** `src/utils/workspaceSync.ts:13-14, 498-526`
**Issue:** `PENDING_STORAGE_KEY` and `DRAFTS_STORAGE_KEY` are global per origin. Each engine writes its own in-memory view
wholesale. Tab A's `setPending(null)` → `removeItem` deletes tab B's persisted pending batch, and tab A's `persistDrafts`
overwrites the drafts tab B created.
**Failure scenario:** tab B gets a conflict draft (persisted). Tab A, which loaded drafts before that, later gets its own draft
and persists `[A's draft]`. Tab B's draft is no longer in storage. Closing tab B drops it, so a "kept" draft is lost. Likewise
tab A finishing a save erases tab B's queued offline batch from storage.
**Fix:** scope storage per tab, e.g. `pending_v2:<tabId>` with a tab ID kept in `sessionStorage` and orphan pickup at
start. Or read-merge-write drafts by ID and listen to the `storage` event. At minimum, never `removeItem` a pending entry
whose key differs from the batch just completed.

### C-WR-05: The 200-draft cap evicts drafts and the only notice is transient or overwritten

**File:** `src/utils/workspaceSync.ts:472-482`, `:354-355`, `:337`
**Issue:** When drafts exceed `MAX_DRAFTS`, the oldest are dropped and `lastError` is set. In `failBatch`, `addDrafts` runs and
line 355 immediately overwrites `lastError` with the batch message, so the eviction is never shown. On the success path, the
next successful batch sets `lastError = null` (line 337), so the notice lasts only until the next save. A single rejected
batch (up to 200 writes, each with several field changes) can exceed the cap by itself and evict its own new drafts. That
contradicts "Nothing is ever dropped silently."
**Fix:** never evict silently. Either refuse to evict (keep everything and show the count, since drafts are small text) or
keep a separate sticky `droppedDrafts` counter in `SyncState` that only the user can dismiss. Do not let `failBatch` or the
success path clear it.

### C-WR-06: The publish idempotency key is discarded while the original publish is still running, so a retry double-posts

**File:** `src/components/Stage5PublisherMonitor.tsx:127-139`, `src/components/VideoCatalogue.tsx:172-180, 221-223`;
`src/utils/studioRequest.ts:46, 70-76`
**Issue:** `settleAttempt` / the catalogue catch delete the attempt key on any `status < 500`. That includes
`409 IDEMPOTENCY_IN_PROGRESS`, which `studioRequest` throws after polling for 5 minutes. The server heartbeat keeps the
lock alive while the publish handler runs (lock 900 s, extended). The keys also live in a per-component `useRef`, so:
(a) publish-all from Stage 5 and quick-publish from the Catalogue use different keys for the same logical attempt, and
(b) navigating away from Stage 5 (unmount) after a 502/504 loses the key.
**Failure scenario:** a 4-platform publish runs longer than 5 minutes. The client gets the 409 after its poll budget and
deletes the key. The editor clicks Publish again, gets a new key, and starts a second real upload to YouTube/TikTok while the
first is still running. Or: the proxy returns 504, the editor switches to the Catalogue and quick-publishes, and gets a
duplicate post.
**Fix:** treat `409` with `code === 'IDEMPOTENCY_IN_PROGRESS'` (and 408/429) as "keep the key". Delete only on success or a
definitive 4xx (400/401/403/404/422). Move attempt keys to a shared module-level store (or sessionStorage) keyed by
`topicId:platforms:filename`, so Stage 5, the Catalogue and remounts all reuse one key.

### C-WR-07: Exceptions inside the sync queue are swallowed, leaving a permanent "saving" state with no error

**File:** `src/utils/workspaceSync.ts:265-269` (also `:132-138` and `src/utils/studioRequest.ts:68`)
**Issue:** `enqueue` attaches `.catch(() => undefined)` and returns the swallowed chain, so any throw in `runFlush`/`runRefresh`
disappears. If it happens after `inFlight = true`, for example in `applyResults`/`rebaseItem`/`setItemValue` on an unexpected
server value, `inFlight` is never reset. The status stays `'saving'` forever with `lastError` null. The snapshot is not
shape-checked either. `studioRequest` turns a non-JSON 200 into `{}`, so `snapshot.workspace` can be `undefined`. Then
`local` is undefined, `getState()` reports `'ready'` with `data: undefined`, and App shows "Loading the studio workspace…"
forever with no Retry.
**Fix:** in `enqueue`, catch the error and reset state: `inFlight = false`, and set `lastError` with a correlation reference
before emitting. In `start()`, validate the snapshot (a Zod schema for `{ workspace: {topics[], pillars[], runs{}…}, versions,
cursor }`, per the project's Zod-for-API-responses convention) and route failures to `loadFailed`.

## Info

### C-IN-01: Deleted items lose their version, so a stale replayed result can bring them back temporarily

**File:** `src/utils/workspaceDiff.ts:135-137`, `src/utils/workspaceSync.ts:225-226, 373-375`
**Issue:** `applyChanges` deletes the version entry for a removed item, and snapshots omit tombstones. `knownVersion` is then
`undefined` and the "never move backwards" guard can't fire. Probe-confirmed: a batch committed but its response was lost, the
topic was deleted by another editor, then reload. The idempotent replay of the old result brings the topic back locally. It is
self-healing only because the replayed response's *old* cursor also moves the feed cursor backwards (an accident of
`:390`). Once C-CR-01 is fixed that accidental heal goes away. The same gap applies to `resetFromSnapshot` (import), which runs
outside the queue while a refresh or batch is in flight.
**Fix:** keep tombstone versions (`versions[kind][id] = change.version` with a deleted marker) and include deleted IDs and
versions in the snapshot. Serialize `resetFromSnapshot` through `enqueue`.

### C-IN-02: Stage 2–5 generation calls get a fresh idempotency key per click

**File:** `src/utils/apiClient.ts:46-48`; callers in `src/App.tsx:258, 292, 329, 374, 434, 521`
**Issue:** `postJson` defaults to `newIdempotencyKey()`, and no App handler passes one. Automatic network retries reuse the key,
but a manual retry after a proxy 502/504 (the server keeps calling the paid provider) uses a new key. That is a duplicate paid
call, against the PROJECT cost constraint.
**Fix:** apply the same attempt-key pattern as publishing (topic + stage + input hash), shared across retries.

### C-IN-03: The "different monetization fields merge" e2e test doesn't reliably exercise a merge

**File:** `e2e/concurrent-editors.spec.ts:113-118`
**Issue:** The comment says opening and cancelling B's modal "holds the pre-A snapshot", but `setMonetization(b.page, …)`
reopens the modal and reads B's *current* state. If B's 12 s poll lands between A's save and B's, B is not stale and the test
passes without a server-side merge. Coverage depends on timing.
**Fix:** block `**/api/workspace/changes**` on B (as the clash test does) before A saves, and assert B's batch response contains
`status: 'applied'` for `monetization`.

### C-IN-04: The offline banner shows "0 change(s)" during a reload replay, and the `online` event doesn't flush

**File:** `src/App.tsx:71-72`; `src/utils/workspaceSync.ts:146-148, 530-534, 566`
**Issue:** After a reload, the pending batch is not applied to `local`, so `pendingCount` (a diff of baseline vs local) is 0
while the batch retries. The banner says "Offline: 0 change(s) waiting" and the editor's edits are not visible. `onOnline`
only triggers `refresh()`, so the pending batch waits up to the 60 s backoff after connectivity returns.
**Fix:** optimistically apply the pending writes onto `local` at start, count `pending.writes.length`, and call `flush()` from
`onOnline` and after a refresh that clears `offline`.

### C-IN-05: An upload retry uses a new idempotency key and reserves another topic ID

**File:** `src/components/UploadVideoModal.tsx:202, 215`
**Issue:** Each submit creates a new upload key and, in "new" mode, reserves a new topic ID. Retrying after an XHR network
error that happened post-commit duplicates the upload/normalization and leaves a gap in topic IDs.
**Fix:** keep `{ reservedId, uploadKey }` in a ref for the open modal and clear it on success or close.

### C-IN-06: A batch replay whose result is too large becomes "rejected" drafts even though it committed

**File:** `src/utils/workspaceSync.ts:75-78, 321-331` vs `server/idempotency.ts:30-36`
**Issue:** `409 IDEMPOTENCY_RESULT_UNAVAILABLE` (stored result > 512 KB, plausible for big run batches) is non-retryable. The
engine drafts every write as "Not saved" and reverts the items, although the server applied them.
**Fix:** special-case that code: clear the pending batch, run `refresh()`, and do not create drafts.

### C-IN-07: Import statements sit in the middle of `apiClient.ts`

**File:** `src/utils/apiClient.ts:12-37`
**Issue:** The imports come after `export { newIdempotencyKey }` and the `IdempotencyOptions` interface. ES hoists them, but this
is inconsistent and easy to break with tooling.
**Fix:** move all imports to the top.

### C-IN-08: `reapplyDraft` schedules a debounce and then flushes immediately

**File:** `src/utils/workspaceSync.ts:206-208`
**Issue:** `scheduleFlush()` is immediately cancelled by `flush()`, so it is dead code.
**Fix:** drop the `scheduleFlush()` call.

### C-IN-09: The import dialog loses keyboard focus while busy

**File:** `src/components/ImportConfirmDialog.tsx:156-162`; `src/utils/useFocusTrap.ts:239-242`
**Issue:** Both buttons become `disabled` while importing, so the focused Confirm button loses focus to `body`. The trap's
fallback `container.focus()` is a no-op because the dialog container has no `tabindex`, so focus escapes the modal.
**Fix:** add `tabIndex={-1}` to the dialog container (or keep Cancel focusable with `aria-disabled`), and add
`aria-busy={busy}`.

---

_Reviewed: 2026-12-17_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard (deep on sync engine)_
