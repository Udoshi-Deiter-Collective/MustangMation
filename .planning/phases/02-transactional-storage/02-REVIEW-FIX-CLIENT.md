---
phase: 02-transactional-storage
area: C (browser client + e2e)
fixed_at: 2026-12-17
review_path: .planning/phases/02-transactional-storage/02-REVIEW-C.md (+ A-CR-01 in 02-REVIEW-A.md)
base: 1ad1cd6
iteration: 1
findings_in_scope: 15
fixed: 15
skipped: 0
deferred: [C-IN-02, C-IN-05, C-IN-07]
status: all_fixed
---

# Phase 2: Code Review Fix Report, Area C (browser client)

**Scope:** CR-1 (C-CR-01 = A-CR-01, client side), CR-3 (C-CR-02), C-WR-01..07, C-IN-01, 03, 04, 06, 08, 09.
**Not touched:** server/**, server.ts, mcp-stdio.ts, scripts/**, deploy/**, Docker files, docs/, background/, public/,
index.html, StudioLogin*. The server batch response shape is unchanged; the client now ignores its `cursor`.

Every finding was first reproduced as a failing test (RED), then fixed (GREEN). For CR-1, CR-3, C-WR-01 and C-IN-01 the
RED run is the reviewer's probe scenario; RED logs were kept outside the repo during the run.

## Fixed

| ID | Commit | What changed | Test that proves it |
|----|--------|--------------|---------------------|
| CR-1 (C-CR-01 / A-CR-01) | 1670fe4 | `applyResults` keeps `baseline.cursor`; only `/changes` or a snapshot move the feed cursor. Our own results come back on the feed and are dropped by item version. | unit `CR-1: a batch never moves the feed cursor past another editor's unseen change` (RED before). e2e `a live editor sees the other editor's change after saving something else, without reloading` (b988cd0): RED with the bug re-introduced (fails after 30 s), GREEN 3/3. |
| CR-3 (C-CR-02) | eae9f0a | New `syncReconcile.rollbackWrite`: a rejected write or a whole-batch 4xx rolls back only the fields that write carried, on the current local item, and drafts exactly those. A field typed again since then is kept and re-sent. Same for `failBatch`. | unit `CR-3: a rejected write rolls back only its own fields…`, `CR-3: a whole-batch 4xx rolls back only the written fields` (both RED before). |
| C-WR-01 | eae9f0a | `syncReconcile.sentBase`: results are rebased against what this client sent (a field the server took holds the sent value; a field it refused keeps the recorded base). A replayed persisted batch is applied to the local copy first. | unit `WR-01: typing more in the same field during a save is not a self-conflict` (RED before). |
| C-IN-01 | 2f9170d | The engine keeps a version tombstone for every deleted item, so an older copy (stale replay, late feed page) cannot bring it back. A batch restored after a reload is marked `replayed`. If its result is for an item the fresh snapshot does not hold (snapshots carry no tombstones), the item is dropped locally and reconciled through the change feed. `resetFromSnapshot` (import) now runs in the sync queue. | unit `IN-01: … (same session)`, `IN-01: … (after reload)` (both RED before). |
| C-WR-07 | 1f8569f | `enqueue` no longer swallows errors. A throw clears `inFlight`, shows an error with a reference, and schedules a retry. New `syncSchemas.ts` (Zod) shape-checks the snapshot, the feed and the batch response. An invalid snapshot is a load error with Retry. An invalid batch response is retried with the same key. | unit `WR-07: an unexpected throw inside the sync queue…`, `…a snapshot that is not a workspace is a load error…`, `…an unreadable batch response is retried with the same key` (all RED before). |
| C-WR-03 + C-WR-04 + C-IN-04 | 7abce10, f22d07b | New `syncOutbox.ts`. Each page keeps its own record `mustangmation_studio_outbox_v3:<page>` holding queued keyed batches, every unsent edit (recorded against its base) and drafts, written on every state change. A tab never writes or deletes another tab's record. A record is adopted only after its page released it (pagehide, not bfcache) or its 30 s heartbeat has been silent for 3 min. Adopted batches are re-sent with their original keys. Adopted unsent edits are re-applied field by field against their base, so clashes still become drafts. Legacy single-slot keys migrate once. `stop()` does a final flush, then releases. Sign-out flushes first. A 401 keeps the batch queued. `beforeunload` warns when unsaved changes cannot be sent now or could not be stored. The offline banner states what is actually guaranteed (and that storage was refused, if so). After a reload, queued writes are shown and counted. `online`, hiding the tab, and a refresh that finds the server reachable again all send at once. New `syncTriggers.ts`. | unit `WR-03: every unsent edit survives a reload while the first batch is still retrying`, `WR-03: an unsent edit kept across a reload still clashes…`, `WR-03: stop() sends a keystroke typed just before sign-out`, `WR-03: leaving warns only when…`, `WR-03: a restart of the same page keeps its unsent work…`, `WR-04: one tab finishing a save never deletes another tab's queued batch`, `WR-04: each tab's drafts survive the other tab's draft writes`, `WR-04: a closed tab's outbox is adopted…; a live tab's only once it goes silent`, `WR-04: legacy single-slot keys are migrated once`, `IN-04: after a reload the replayed edits are shown and counted…`, `IN-04: a refresh that finds the server reachable again sends the waiting batch at once`, and `attachBrowserTriggers: …` (online → refresh+flush, hidden → flush, heartbeat, pagehide release, leave warning). |
| C-WR-05 | 5911799 | Drafts are never evicted. A single refused batch can no longer evict its own new drafts. Above 200 drafts, a sticky notice is shown. Whole-batch refusals and storage refusals raise sticky `alerts`, which are persisted with the outbox, survive later successful saves, and are dismissed in the workspace banner. | unit `WR-05: drafts are never evicted; an overflow notice stays until dismissed` (250 drafts kept), `WR-05: a failed-batch notice survives later successful saves until the editor dismisses it`. |
| C-IN-06 | 8cd80f3 | On 409 `IDEMPOTENCY_RESULT_UNAVAILABLE` the batch is dropped and the change feed is read; those items are reconciled against what was sent. No false "rejected" drafts, no revert. 409 `IDEMPOTENCY_IN_PROGRESS` is retryable with the same key. | unit `IN-06: a committed batch whose stored result is unavailable…`, `IN-06: result-unavailable while the editor keeps typing…`, `IN-06: 409 IDEMPOTENCY_IN_PROGRESS keeps the batch…` (all RED before). |
| C-IN-08 | 3444f47 | The dead `scheduleFlush()` is removed. Re-applying a field of an item that no longer exists used to do nothing on click; it now keeps the draft and explains why in a dismissable notice. | unit `IN-08: reapplyDraft sends on the first call, with no stray debounce timer`, `IN-08: re-applying a field of an item that no longer exists explains why…` (RED before). |
| C-WR-02 | 6ea32fc | New `workspaceSetter.ts`. Updater calls run inside `sync.edit` against the engine's current copy, and chained calls see each other. A plain value is applied as a delta from the copy the caller rendered. `edit()` skips the flush when nothing changed. | unit `WR-02: an updater runs against the engine copy…`, `WR-02: a plain value built from a stale render applies only its own changes`. The pre-fix hook algorithm was emulated in a scratch probe and both failed (the remote change was reverted on the server). `WR-02: chained updaters in one tick see each other`. |
| C-WR-06 | d70b25b | New `publishAttempts.ts`: a per-tab store (sessionStorage with a memory fallback) keyed by scope + topic + sorted platform set + filename, used by both Stage 5 and the Catalogue, so remounts reuse the key. The key is forgotten only on success or a definitive 4xx. 409 IN_PROGRESS / RESULT_UNAVAILABLE / KEY_REUSED, 408, 429, 5xx and network errors keep it, and the editor sees an explanation. | unit `publishAttempts.test.ts` (4 tests: shared key across Stage 5/Catalogue and platform order, survives remount and 504, IN_PROGRESS keeps the key, keep/forget matrix). |
| C-IN-09 | 30f3a39 | The dialog container has `tabIndex={-1}` and `aria-busy`, and takes focus when the import starts. The browser removes focus from the disabled button slightly later, so the dialog does not wait for that. | e2e `import-dialog.spec.ts`: the import is held by a network mock, then refused, so no data is replaced. RED on the original dialog, GREEN after. |
| C-IN-03 | b988cd0 | The "different fields merge" e2e now blocks B's change feed before A saves and asserts B's monetization result is `applied`, so it is a real server-side merge. A CR-1 regression e2e was added (row CR-1). | `e2e/concurrent-editors.spec.ts`, 3/3 consecutive green runs. |

## Deferred (per instruction)

- **C-IN-02:** Stage 2–5 generation calls get a fresh idempotency key per click.
- **C-IN-05:** an upload retry uses a new key and reserves another topic id.
- **C-IN-07:** imports in the middle of `apiClient.ts`.

## Judgment calls / notes

- **Findings judged invalid:** none. All the client findings reproduced.
- **C-IN-08:** the literal finding (dead `scheduleFlush`) has no behavioral effect, because the timer is cancelled synchronously. The first-call test passes on the old code too. The real "first click does nothing" case was a field draft whose item had been deleted; that case is fixed and RED-proven.
- **C-WR-03 beforeunload:** the guard fires only when unsaved changes cannot be sent now (offline or retrying) or could not be stored. Every edit is already in the stored outbox, and the next page replays it with the same keys. A prompt on every in-flight save would block reloads, including Playwright's, for no safety gain.
- **C-WR-04 protocol:** records are per page load, not per tab. sessionStorage is not used, because a duplicated tab copies it. Two pages adopting the same released record at the same moment would send the same keyed batch twice; the server deduplicates that by key, and re-applying unsent edits is idempotent.
- **C-WR-06 KEY_REUSED:** Stage 5 and the Catalogue compute `durationSec` differently, so a shared key can meet a different body. The key is kept and the editor is told to check receipts rather than risk a double post. That attempt stays blocked in that tab until it is closed or the server forgets the key.
- **401 on a batch** is now retryable (the edits stay queued). Before, a session expiry turned them into "rejected" drafts and rolled them back.
- **C-IN-01** cannot include server tombstones in the snapshot (server is out of scope). The client covers the reload case by reconciling ambiguous replayed results through the change feed.

## Gates (final, at f22d07b)

- `npm run lint` (tsc --noEmit): exit 0, 0 errors.
- `npx vite build`: built OK (only the existing chunk-size warning).
- `npm test`: 349 tests, 349 pass, 0 fail (host PG 17, claude_dev).
- `npx playwright test`: 17 passed, 0 failed. acceptance 1, concurrent-editors 4, failure 3, harness 1, import-dialog 1, visual 7.
- `e2e/concurrent-editors.spec.ts` ×3: 4/4, 4/4, 4/4 passed, no flakes.

---

_Fixed: 2026-12-17_
_Fixer: Claude (gsd-code-fixer), client side_
_Iteration: 1_
