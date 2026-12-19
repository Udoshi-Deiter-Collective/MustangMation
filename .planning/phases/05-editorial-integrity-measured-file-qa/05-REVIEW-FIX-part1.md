---
phase: 05-editorial-integrity-measured-file-qa
part: 1 of 3
fixed_at: 2026-12-19T00:39:44Z
review_path: .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW-part1.md
iteration: 1
fix_scope: critical_warning
findings_in_scope: 7
fixed: 7
skipped: 0
status: all_fixed
---

# Phase 5: Code Review Fix Report (Part 1 of 3)

**Fixed at:** 2026-12-19T00:39:44Z
**Source review:** .planning/phases/05-editorial-integrity-measured-file-qa/05-REVIEW-part1.md
**Iteration:** 1
**Base:** a9a8759

**Summary:**
- Findings in scope: 7 (WR-01 to WR-07; the review has no critical findings, and Info findings are out of scope)
- Fixed: 7
- Skipped: 0

Every fix was test-first: the new test failed before the change and passes after it. Each fix is one commit made with `--no-verify`.

## Verification (after all fixes)

| Check | Result |
|-------|--------|
| `npm run lint` (`tsc --noEmit`) | Passes |
| `npm test` | 1096/1097 pass. The one failure is `server/auth/audit.test.ts` "listAudit paginates, filters and validates" (line 70). It is a pre-existing time-of-day flake: the test builds `today` from the UTC date (2026-12-19), but PostgreSQL's `now()::date` uses America/New_York (2026-12-18). It fails whenever the run is after 19:00 EST. No file on that path was touched. |
| `npm run build` | Passes |
| `npm run test:render` | 30 pass, 0 fail, 1 skipped |

## Fixed Issues

### WR-01: External-run publish gate trusts client-writable QA report and `origin`

**Status:** fixed: requires human verification (this is a trust-boundary logic change)
**Files modified:** `server/provenance/publishGate.ts`, `server/provenance/publishGate.test.ts`
**Commit:** a2059e6
**Applied fix:**
- **Uploads are identified from the version row.** Whether a master is an upload now comes from `active.details.source ?? active.provider === 'external-upload'`. It no longer comes from `run.origin` or `run.stage4.masterRender.source`.
- **Pass/fail and measured QA come from the version row.** `passedAllHardChecks` and `qaSchema` are read only from the server-written row. `stage4.masterRender.report` is never read. Both branches now fail closed (`passedAllHardChecks !== true`).
- **Masters with no row are refused.**
  - If the run claims an upload, the error is `409 MASTER_NOT_RECORDED`: "This upload has no recorded file checks… Upload the master again so the server can measure it, then publish."
  - Otherwise it is the existing `MASTER_NOT_CURRENT`.
  - The client-writable run fields only choose the wording of a refusal. They never let a file through.
- **Legitimate path for D-18.** Before reading the active row, the gate calls `adoptTopicIfNeeded`. `computeProvenance` already does this for studio runs. A pre-Phase-4 upload still on disk therefore becomes a legacy version row, and its `qaSchema` is never copied. The gate then returns `MASTER_QA_NOT_MEASURED`, and `Re-run QA` finds that row instead of returning 404.
- **Studio staleness check can't be skipped.** Flipping `run.origin` to `'external'` on a studio run no longer skips `computeProvenance().masterCurrent`. A test covers this.

**Not done here (owned by the media-QA fixer, per the coordination note):**
- **`sourceOf` in `server/mediaQaRoutes.ts:117-122` still falls back to client-writable fields.** It uses `run.origin` and `run.stage4.masterRender.source` when the row's `details.source` / `provider` is not one of the three known values. Studio-render rows store the job provider (for example `studio`), so they hit that fallback.
  - Effect: a studio run whose `origin` an editor flips to `'external'` is re-qualified as an upload. Its layout checks are then reported "Not assessed" and do not gate (D-17).
  - The gate now still treats that row as a studio render and requires `masterCurrent`. But the `passedAllHardChecks` written by Re-run QA would have skipped the safe-zone, first-proof and caption checks.
  - Recommendation: make `sourceOf` row-only, and treat an unknown provider as `studio-render`.
- **Legacy adoption trusts `masterRender.source`.** `server/provenance/adoption.ts:162` records a legacy master's `provider` from the client-writable `run.stage4.masterRender.source`. The gate stays fail-closed, because no `qaSchema` is adopted. Re-run QA's source classification for that row inherits the same trust issue.
- **Client copy for the new code.** No client component maps `MASTER_NOT_RECORDED`. The server message is written to be shown as-is.

### WR-02: `youtubeShorts.relatedVideoLink` posted to YouTube but not covered by the claims revision

**Files modified:** `server/provenance/claims.ts`, `server/provenance/claims.test.ts`, `src/utils/claimLint.ts`, `src/utils/claimLint.test.ts`, `server/claimSources.ts`, `server/claimSources.test.ts`, `server/pipelineService.ts`
**Commit:** 36658bf
**Applied fix:**
- **Hashed.** `relatedVideoLink` is now part of the `package` copy hash.
- **Tag bumped.** `CLAIMS_REVISION_TAG` changed from `claims-1` to `claims-2`. Every existing claims sign-off goes stale once, on purpose.
- **Linted.** It was added to `PACKAGE_FIELDS`, with the location label "Related video link".
- **Accepted as a Stage 5 flag field.** It is in `PACKAGE_READERS` and in the Stage 5 prompt's field list.
- **Test updated.** The existing claims test asserted that `relatedVideoLink` does *not* change the revision. That case moved to the must-change list.

**Deploy note:** after deploy, every topic will show Claims as "needs re-sign-off".

### WR-03: A claims approval stays "current" when new claim flags appear without a text change

**Status:** fixed: requires human verification (this changes approval-state logic)
**Files modified:** `server/provenance/claims.ts`, `server/provenance/claims.test.ts`, `server/provenance/chain.ts`, `server/provenance/chain.test.ts`, `server/provenance/publishGate.ts`, `server/provenance/publishGate.test.ts`, `server/provenance/claimsRoutes.ts`
**Commit:** eedbf19
**Applied fix:**
- **New shared rule.** `claimsApprovalCurrent(evaluation, approval)` is true only when all three hold:
  - the revision matches;
  - no flag is open;
  - every acknowledged flag's key is in the approval's own `details.acknowledgements`.

  The third condition enforces D-08's "acknowledgements are stored in the claims approval record". A flag acknowledged after sign-off therefore needs a fresh sign-off.
- **Where it is used:**
  - the approval chain (`approvedNow.claims`);
  - the publish gate, which returns `409 CLAIMS_NOT_CURRENT` with a flag-specific message;
  - the claims review's `signedOff.current`.
- **Test fixture change.** The publish-gate test fixture now clears the seed's lint flag, because the seed's "always" would otherwise be an open flag.

**Follow-up for the client owner:** when only flags changed, the chain node is `needs_reapproval` and its reason is `claims_changed` with `parts: []`. The UI shows that as "Claim content changed after … signed off". The node's `blockedReason` ("Resolve N claim flag(s)…") says exactly what is needed. A dedicated reason kind would need changes to `src/types/provenance.ts`, the Zod union in `src/utils/provenanceApi.ts`, and `src/utils/provenanceCopy.ts`. Those files were left untouched to avoid a client-schema mismatch.

### WR-04: Claims sign-off fetches outbound links before checking approver identity and open flags

**Files modified:** `server/provenance/routes.ts`, `server/provenance/approvals.ts`, `server/provenance/claimsRoutes.test.ts`
**Commit:** 277eac5
**Applied fix:**
- **`approverOf` is exported.** The claims branch now calls it first, so the legacy token gets `403 APPROVER_REQUIRED` before any I/O.
- **Cheap refusals come first.** The refusals for no content, a stale revision and open flags (`CLAIM_FLAGS_OPEN`, through the new `throwIfFlagsOpen` helper) all run before `checker.check(...)`.
- **The race is still covered.** The locked recompute inside the transaction is unchanged and uses the same helper.
- **Tests.** They assert that the fake checker gets zero calls for the service token, for open flags and for a stale revision, and exactly one call for the valid sign-off.

### WR-05: MCP `save_storyboard` silently drops existing critic claim flags

**Files modified:** `server/mcpServer.ts`, `server/mcpServer.test.ts`
**Commit:** e767f07
**Applied fix:**
- The rebuilt `Stage3StoryboardOutput` now carries `existingRun.stage3.claimFlags` forward.
- This is safe: `evaluateClaims` still marks a flag `fixed` once its quote is gone.

### WR-06: Acknowledgements grow without bound and can exceed the 100-key schema cap

**Files modified:** `server/db/workspaceRepository.ts`, `server/provenance/claimsRoutes.ts`, `server/provenance/claimsRoutes.test.ts`, `src/utils/workspaceSchema.ts`
**Commit:** ad248bf
**Applied fix:** `recordClaimAcknowledgement` now takes a `liveKeysOf(run)` callback. Inside its transaction it:
- takes the writer lock;
- re-reads the run `FOR UPDATE`;
- computes the live flag keys with `evaluateClaims`, under the lock;
- returns `409 FLAG_NOT_FOUND` if the acknowledged flag has vanished;
- keeps only acknowledgements of live flags;
- refuses with `409 TOO_MANY_ACKNOWLEDGEMENTS` rather than ever writing past the cap;
- writes the pruned object.

Pruning loses no history. Each pruned acknowledgement keeps its `claims.acknowledged` audit event, and the sign-off ledger records the acknowledgements it covered.

`MAX_CLAIM_ACKNOWLEDGEMENTS = 100` is now exported from `src/utils/workspaceSchema.ts`, so the schema cap and the server guard share one constant.

### WR-07: SSRF block list misses IPv6 ranges that can embed internal IPv4 addresses

**Files modified:** `server/linkCheck.ts`, `server/linkCheck.test.ts`
**Commit:** dd8a78e
**Applied fix:**
- **IPv4 ranges added:**
  - TEST-NET-1/2/3: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24
  - 6to4 relay anycast: 192.88.99.0/24

  100.64.0.0/10, 198.18.0.0/15, 192.0.0.0/24 and 240.0.0.0/4 were already present and now have tests.
- **IPv6 ranges added:**
  - IPv4-compatible `::/96` (this also covers `::`)
  - NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`
  - discard `100::/64`
  - Teredo `2001::/32`
  - documentation `2001:db8::/32` and `3fff::/20`
  - 6to4 `2002::/16`
  - site-local `fec0::/10`

  These sit alongside the existing `::1`, `fc00::/7`, `fe80::/10` and `ff00::/8`.
- **Tests:**
  - For every range, one block-list test and one test through the `lookup` seam (verdict `blocked`, no socket opened).
  - Neighbour addresses just outside the new ranges stay reachable: `::ffff:93.184.216.34`, `2001:4860:4860::8888`, `2003::1`, `64:ff9c::1`, `192.0.3.1`, `203.0.114.1` and `3fff:1000::1`.

## Coordination and scope notes

- **Off-limits files were not edited:** `server/fileQa.ts`, `server/headlessRenderer.ts`, `server/mediaQaRoutes.ts`, `server/captionTimings.ts`, `server/captionAlign.ts`. The WR-01 follow-up for `mediaQaRoutes.sourceOf` is recorded above.
- **No `src/components/*` file was edited.** Two shared, non-component modules under `src/utils` were edited because the fixes needed them:
  - `src/utils/claimLint.ts` (WR-02: lint field and label);
  - `src/utils/workspaceSchema.ts` (WR-06: exported cap constant).
- **New server error codes:** `MASTER_NOT_RECORDED` (WR-01) and `TOO_MANY_ACKNOWLEDGEMENTS` (WR-06). Both carry editor-facing messages.
- **Scratch databases:** all database tests used `mustangmation_test_*` databases on host PG17 through `claude_dev`. Earlier, one test run was killed mid-run after a transient missing import. That run may have left one scratch database behind (`mustangmation_test_1797639724_d5d7cea5` is the likely one). It was not dropped, because other fixers are creating scratch databases at the same time and ownership can't be confirmed.
- **Nothing outside this worktree was touched:** not production, the `mustangmation` database or service, `/etc/mustangmation`, or the main checkout.

---

_Fixed: 2026-12-19T00:39:44Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
