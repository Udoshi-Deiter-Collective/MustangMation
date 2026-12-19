---
phase: 05-editorial-integrity-measured-file-qa
part: 1 of 3 (claims/provenance server, publish gate, SSRF link checker, grounding, prompts, MCP citations, migration 0008, route policy, CSP)
reviewed: 2026-12-18T00:00:00Z
depth: standard
diff_base: a682f7bd31b2f7d39dacfd189299db9dae358e5d
files_reviewed: 34
files_reviewed_list:
  - server.ts
  - server/auth/routePolicy.ts
  - server/claimSources.test.ts
  - server/claimSources.ts
  - server/db/migrate.test.ts
  - server/db/migrations/0008_claims_approval_stage.sql
  - server/db/workspaceRepository.ts
  - server/groundingMap.test.ts
  - server/groundingMap.ts
  - server/linkCheck.test.ts
  - server/linkCheck.ts
  - server/mcpServer.test.ts
  - server/mcpServer.ts
  - server/pipelineRoutes.test.ts
  - server/pipelineRoutes.ts
  - server/pipelineService.test.ts
  - server/pipelineService.ts
  - server/provenance/chain.test.ts
  - server/provenance/chain.ts
  - server/provenance/claims.test.ts
  - server/provenance/claims.ts
  - server/provenance/claimsRoutes.test.ts
  - server/provenance/claimsRoutes.ts
  - server/provenance/publishGate.test.ts
  - server/provenance/publishGate.ts
  - server/provenance/revisions.test.ts
  - server/provenance/revisions.ts
  - server/provenance/routes.test.ts
  - server/provenance/routes.ts
  - server/providerClient.ts
  - server/registerRoutes.ts
  - server/routeRecording.ts
  - server/securityHeaders.test.ts
  - server/securityHeaders.ts
findings:
  critical: 0
  warning: 7
  info: 8
  total: 15
status: issues_found
---

# Phase 5: Code Review Report (Part 1 of 3)

**Reviewed:** 2026-12-18
**Depth:** standard (diff-focused, `a682f7b..HEAD`, with cross-checks into `src/utils/itemFields.ts`, `src/utils/itemMerge.ts`, `src/utils/claimLint.ts`, `src/utils/workspaceSchema.ts`, `server/provenance/approvals.ts`, `server/provenance/artifacts.ts`, `server/mediaQaRoutes.ts`, `server/publishers/youtube.ts`)
**Files Reviewed:** 34
**Status:** issues_found

## Summary

The core of this part holds up:

- **Who can sign off.** Claims sign-off goes through `grantApprovalIn`, which uses `approverOf`. The legacy token gets `403 APPROVER_REQUIRED`. Acknowledgements use `requireUserPrincipal` and are attributed to the server principal.
- **Recomputed on the server.** The revision and open flags are recomputed inside a transaction that holds a `FOR UPDATE` lock on the run, and the client's revision is compared against that.
- **Server-owned acknowledgements.** `claimAcknowledgements` is listed in `SERVER_OWNED_FIELDS`, and `itemMerge` rejects sync writes to it.
- **Publish gate.** The gate hashes the package that was posted, not the stored one. Both publish routes pass `postedPackage`. External runs are held to the same claims and measured-QA bar.
- **Link checker.**
  - DNS is pinned through a custom `lookup` that validates every resolved address.
  - Each redirect hop is re-validated, with at most 3 redirects.
  - The response body is never read, and each URL has its own timeout.
  - Only ports 80/443 are allowed, and URLs with embedded credentials are rejected.
  - IPv4-mapped IPv6 is correctly evaluated against the IPv4 rules (verified on Node 22).
- **Workspace scoping.** Every new query filters by `workspace_id`.
- **Migration 0008.** It only swaps the CHECK constraint, and the constraint name matches the auto-generated name from 0006.
- **Stage 2 retry cost.** The retry without the search tool after a 400 does not double-charge. A 400 from the Gemini API is a validation rejection and is not billed. The SDK `APIError` exposes `status`, which `isToolRejection` reads. The retry happens at most once and only when the 400 message mentions the tool.

The main problems are gaps where the sign-off or publish gate can be satisfied without what D-06, D-08, D-13 and D-18 require:

- The external-run fallback trusts client-writable QA fields (WR-01).
- One posted field is not hashed (WR-02).
- Model claim flags are not tied to the approval (WR-03).
- MCP can silently drop flags (WR-05).

There are also ordering and hardening issues in the sign-off route and the SSRF block list.

## Warnings

### WR-01: External-run publish gate trusts client-writable QA report and `origin`, bypassing D-13 / D-18

**File:** `server/provenance/publishGate.ts:68-75` (also `:50-52`)
**Issue:** When an external run has no active master version row, the gate reads `passedAllHardChecks` and `qaSchema` from `run.stage4.masterRender.report`. That can happen with a pre-Phase-4 upload, or when `recordImportedVersion` failed: it is logged and not thrown at `routeRecording.ts:80-87`. But `stage4.masterRender` is not in `SERVER_OWNED_FIELDS` (`src/utils/itemFields.ts:23-25`), so any editor can PATCH it through workspace sync to say `{ qaSchema: 'measured-1', passedAllHardChecks: true }`. That defeats the "no override" measured-QA gate (D-13) and the fail-closed rule for legacy masters (D-18).

The legitimate way out does not work for these runs either. `Re-run QA` returns `404 There is no master to check` when there is no version row (`mediaQaRoutes.ts:254`), so these runs can never reach a server-attested measured state.

Separately, `isExternalRun` also trusts the client-writable `run.origin` and `stage4.masterRender.source`. Flipping `origin` to `'external'` on a studio run skips the `computeProvenance().masterCurrent` staleness check. This predates Phase 5, but the external branch now carries more of the gate.
**Fix:** Attest measured QA only from the server-written version row, and fail closed when there is none:
```ts
if (isExternalRun(run)) {
  const current = active ? active.filename : run.stage4?.masterRender?.filename;
  if (current !== filename) throw refuse('Publish the topic\'s current master: this file has been replaced.');
  if (!active) {
    throw refuseWith(MASTER_QA_NOT_MEASURED_CODE,
      'This upload has no recorded QA. Upload it again so the server can measure it, then publish.');
  }
  if (active.details.passedAllHardChecks === false) throw refuse('This master failed its file checks, so it cannot be published.');
  qaSchema = active.details.qaSchema;
}
```
Also decide "external" from the version row (`active.details.source` / `active.provider`, as `mediaQaRoutes.sourceOf` already does), not from `run.origin`. Alternatively, let `requalify` create or adopt a version row for legacy uploads.

### WR-02: `youtubeShorts.relatedVideoLink` is posted to YouTube but is not covered by the claims revision

**File:** `server/provenance/claims.ts:35-40`; posted at `server/publishers/youtube.ts:84-85`
**Issue:** D-07 says the claims approval covers "the publish caption and description text". The YouTube publisher appends `Related: ${relatedVideoLink}` to the description, but the `package` part of the hash covers only the six caption, title and description fields. An editor or client can post any `relatedVideoLink` (any URL or text) after sign-off, and the gate's posted-package hash still matches. This is unsigned published copy.
**Fix:** Include it in the hash. This changes revisions, so bump the tag so that existing sign-offs go stale in a controlled way:
```ts
export const CLAIMS_REVISION_TAG = 'claims-2';
// ...
package: sha256Canonical({
  copy: [ /* existing six */ , pkg?.youtubeShorts?.relatedVideoLink ?? '' ],
}),
```
Also add `youtubeShorts.relatedVideoLink` to `PACKAGE_FIELDS` in `claimLint.ts` so it gets linted.

### WR-03: A claims approval stays "current" when new claim flags appear without a text change

**File:** `server/provenance/chain.ts:199`, `server/provenance/publishGate.ts:89-96`
**Issue:** The claims revision hashes content only. The model flags (`stage3.claimFlags`, `stage5.claimFlags`) and the lint rule set are not part of it. A critic re-run can return identical `refinedScenes` while reporting new `claimFlags`; the prompt even tells the critic not to rewrite flagged text (`pipelineService.ts:429`). A deploy can also extend the D-20 lint list. In both cases the existing sign-off still matches the revision, so the chain shows Claims as approved and the gate allows publishing while flags are open and unacknowledged. That contradicts D-08: "No flag may remain silently open."
**Fix:** Treat open flags as making the approval not current, in both the chain and the gate:
```ts
// chain.ts
claims: claims.revision !== null && approvals.claims?.revision === claims.revision && claims.openFlagCount === 0,
// publishGate.ts, after the revision check
if (evaluateClaims(run).openFlagCount > 0) {
  throw refuseWith(CLAIMS_NOT_CURRENT_CODE, 'New claim flags need review before publishing.');
}
```
Another option is to fold the sorted keys of open-or-acknowledged flags into `claimsRevision`.

### WR-04: The claims sign-off fetches outbound links before checking approver identity and open flags

**File:** `server/provenance/routes.ts:92-103`
**Issue:** On the `claims` branch, `checker.check(...)` (up to 20 outbound requests, worst case about 25 s) runs before two refusals:

- the approver check, which only happens in `grantApprovalIn` → `approverOf`, inside the transaction;
- the open-flags check, which is also inside the transaction.

So the legacy MCP token, which must get `403 APPROVER_REQUIRED` (D-05), and every sign-off that will be refused with `CLAIM_FLAGS_OPEN` still trigger outbound fetches. The route has no cooldown, unlike `/claims/link-check`. Each call takes a new idempotency key and holds the 30 s idempotency lock for most of its window. The 10-minute per-URL cache limits how much this can be amplified, but the ordering is wrong for a route that is supposed to fail closed.
**Fix:** Do the cheap refusals before any I/O:
```ts
if (stage === 'claims') {
  approverOf(getPrincipal(res));                 // 403 APPROVER_REQUIRED before anything else (export it from approvals.ts)
  const evaluation = evaluateClaims(run);
  if (!evaluation.hasContent) throw httpError(409, 'Write the script and run research first.', 'APPROVAL_BLOCKED');
  if (revision !== evaluation.revision) throw httpError(409, STALE_MESSAGE, 'APPROVAL_STALE');
  if (evaluation.openFlagCount > 0) throw /* CLAIM_FLAGS_OPEN as below */;
  // ...then the link check, then the locked recompute
```
Keep the locked recompute for the race.

### WR-05: MCP `save_storyboard` silently drops existing critic claim flags

**File:** `server/mcpServer.ts:1372-1383`
**Issue:** The rebuilt `Stage3StoryboardOutput` has no `claimFlags` property, and `updatedRun.stage3 = storyboard` replaces the whole stage. When an agent re-saves a storyboard whose flagged text is unchanged, every critic claim flag disappears without being fixed or acknowledged. Lint catches only the D-20 starter phrases, so model-only findings (for example "exactly" on a figure lint does not recognise) are lost. This violates D-08 ("No flag may remain silently open"). `save_publishing_package` keeps `existingRun.stage5`, so it does not have this problem.
**Fix:** Carry the existing flags forward. `evaluateClaims` already marks a flag "fixed" when its quote is gone, so keeping them is safe:
```ts
const storyboard: Stage3StoryboardOutput = {
  generatedAt: new Date().toISOString(),
  verificationStatus,
  scenes: sanitized,
  criticFlags,
  ...(existingRun?.stage3?.claimFlags ? { claimFlags: existingRun.stage3.claimFlags } : {}),
};
```

### WR-06: Acknowledgements grow without bound and can exceed the 100-key schema cap, which breaks whole-workspace validation

**File:** `server/db/workspaceRepository.ts:307-325`; cap at `src/utils/workspaceSchema.ts:232-233`
**Issue:** `recordClaimAcknowledgement` merges a new key with `||` and never prunes keys of flags that no longer exist. Each edit-and-acknowledge cycle produces a new key, because the key includes the quote and location. Once a run passes 100 keys:

- `parseWorkspacePayload` rejects the workspace;
- MCP `save_script`, `save_storyboard` and `save_publishing_package` validate the whole candidate workspace, so they fail for every topic in the workspace, not only this one;
- export/import round trips fail.

This server-only write path skips the schema that every other writer must pass.
**Fix:** Inside the same transaction, keep only keys that are still live and cap the total. In `claimsRoutes.ts`, pass the current flag keys from `evaluateClaims(run)` into the repository:
```ts
value = jsonb_set(value, '{claimAcknowledgements}',
  (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
     from jsonb_each(coalesce(value -> 'claimAcknowledgements', '{}'::jsonb)) as e(k, v)
    where k = any(${liveKeys}::text[]))
  || jsonb_build_object(${key}::text, ${json(tx, ack)}::jsonb), true)
```
Alternatively, refuse with 409 once there are 100 keys.

### WR-07: The SSRF block list misses IPv6 ranges that can embed internal IPv4 addresses

**File:** `server/linkCheck.ts:62-84`
**Issue:** IPv4-mapped `::ffff:0:0/96` is handled correctly by `BlockList`; I verified that `::ffff:7f00:1` returns `true`. These ranges are not blocked (each verified to return `false` against the current list):

- NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`: on a host with a NAT64 or DNS64 path, `64:ff9b::a9fe:a9fe` reaches `169.254.169.254`.
- 6to4 `2002::/16`, which embeds an IPv4 address.
- Deprecated IPv4-compatible `::/96` (`::7f00:1`).
- Site-local `fec0::/10`.
- Teredo `2001::/32`.
- The IPv4 documentation and test nets `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` and `192.88.99.0/24`.

A hostile citation domain only needs a AAAA record in one of these ranges. Whether it can be exploited depends on the host network, but this is the first general-host outbound fetcher in the codebase (`referenceLinks.ts` uses a host allowlist), so the list should be complete.
**Fix:**
```ts
for (const [v4, p] of [['192.0.2.0',24],['198.51.100.0',24],['203.0.113.0',24],['192.88.99.0',24]] as const) list.addSubnet(v4, p, 'ipv4');
list.addSubnet('64:ff9b::', 96, 'ipv6');
list.addSubnet('64:ff9b:1::', 48, 'ipv6');
list.addSubnet('2002::', 16, 'ipv6');
list.addSubnet('2001::', 32, 'ipv6');
list.addSubnet('::', 96, 'ipv6');      // IPv4-compatible (covers :: too)
list.addSubnet('fec0::', 10, 'ipv6');
list.addSubnet('100::', 64, 'ipv6');
list.addSubnet('2001:db8::', 32, 'ipv6');
```
Add one test per range, using the `lookup` seam.

## Info

### IN-01: Grounding stat byte ranges are not checked against the parsed stats

**File:** `server/claimSources.ts:100-126`, `server/groundingMap.ts:127-177`
**Issue:** `perStat[index]` is matched to `stats[index]` by position only. The ranges come from `rawText`, which is the concatenated text of the last `model_output` step. The stats come from `output_text` after `cleanModelJsonText`. If the two ever differ in stat count or order, citations attach to the wrong stat. Misattribution is the integrity failure D-01 exists to prevent. Today it is unlikely, because fenced or prefixed text makes `statByteRanges` return `[]`.
**Fix:** Use the per-stat mapping only when `ranges.length === stats.length` and `JSON.parse(range).value === stats[i].value` for each range. Otherwise leave every stat unsourced and put the sources only in the pool.

### IN-02: Stage 2 tool rejection: no double charge, but the grounding loss is silent and repeats

**File:** `server/providerClient.ts:438-445`, `:484-496`
**Issue:** As noted in the summary, the single retry without tools after a 400 is safe on cost. However, if the configured model never accepts `google_search` together with a JSON response schema, every Stage 2 run makes a rejected call first. The result is then reported as `grounding.status = 'not_available'`, which looks the same as grounding being turned off. The only signal is a warning in the log.
**Fix:** Return a distinct status such as `'tool_rejected'` so that Stage 2 and the sign-off view can show it. Optionally, remember the rejection per model for the life of the process so the rejected call is skipped next time.

### IN-03: Citation `origin` and the stage-2 `grounding` record can be written by the client through sync

**File:** `server/claimSources.ts:77-138` (server output); persisted by the client
**Issue:** MCP strips `grounding` and forces `origin: 'editor'`, but browser sync accepts any `stage2.researchStats[].citations[].origin` and any `stage2.grounding`. The "grounding result vs editor-entered" distinction in D-01 is therefore only a label the server never verifies. This does not affect gating, because unsourced stats only warn.
**Fix:** If provenance labelling matters in the audit, record `grounding` server-side (for example in the Stage 2 job result) and derive `origin` from it when building `ClaimsSignOffDetails`.

### IN-04: Comment says model flags win over lint for the same key, but the keys can never collide

**File:** `server/provenance/claims.ts:65-68`
**Issue:** `claimFlagKey` hashes the source, so a lint flag and a critic flag on the same quote get different keys. Both are shown, and the editor has to acknowledge the same wording twice.
**Fix:** Deduplicate on `location.ref + normalised quote`, preferring the model flag, or correct the comment.

### IN-05: Hook variants are part of the claims revision but are not linted

**File:** `server/provenance/claims.ts:30` vs `src/utils/claimLint.ts:67-95`
**Issue:** `hookVariants[].line` is hashed into the `script` part, but `claimSegments` does not lint it. An absolute in an unselected hook is never flagged, yet editing that hook still stales the sign-off.
**Fix:** Add `s2.hookVariants?.forEach((h) => push('script', \`hook:${h.id}\`, h.line))` and a label for it in `claimLocationLabel`.

### IN-06: The approval body schema duplicates `APPROVAL_STAGES`

**File:** `server/provenance/routes.ts:30`
**Issue:** The hard-coded `z.enum(['storyboard','voiceover','master','claims'])` will drift from `APPROVAL_STAGES` and migration 0008 when a stage is added.
**Fix:** `stage: z.enum(APPROVAL_STAGES as unknown as [ApprovalStage, ...ApprovalStage[]])`.

### IN-07: The Stage 2 prompt tells the model to use Google Search even when no search tool is attached

**File:** `server/pipelineService.ts:188`
**Issue:** With `STAGE2_GROUNDING_ENABLED=false`, or on a non-Gemini route, the model is told to verify every statistic with a tool it does not have. A model may then claim verification it never did.
**Fix:** Add the sentence only when `groundingEnabled() && getProductionSettings().routing.script === 'gemini'`. Keep "Never write URLs" unconditionally.

### IN-08: Minor validation and labelling gaps

**Files:**
- `src/utils/workspaceSchema.ts:32`, used by `server/claimSources.ts:247-254`
- `server/linkCheck.ts:266-267`
- `server/provenance/routes.ts:96-103`

**Issues:**
- `isoDate` accepts impossible dates such as `2026-99-99` for editor and MCP citations.
- A redirect to a disallowed scheme or port is reported as `blocked`, not `invalid`.
- The sign-off link check can take about 25 s (20 URLs ÷ 4 workers × 5 s), close to the 30 s idempotency `lockSeconds`. If the lock expires, a retry could run concurrently. That is harmless in the append-only ledger, but it would write two rows.

**Fix:**
- Validate dates with `!Number.isNaN(Date.parse(d + 'T00:00:00Z'))` and a round-trip check.
- Return `checked.problem` instead of the literal `'blocked'`.
- Give the sign-off link check a total budget (for example 15 s, recording `not_checked` for the rest), or raise `lockSeconds` for the claims stage.

---

_Reviewed: 2026-12-18_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
