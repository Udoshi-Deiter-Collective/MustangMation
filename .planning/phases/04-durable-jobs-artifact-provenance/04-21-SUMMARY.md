---
phase: 04-durable-jobs-artifact-provenance
plan: 21
subsystem: client-provenance-ui
tags: [provenance, approvals, react, playwright]
requires: [04-07, 04-09, 04-18]
provides: [explicit storyboard approval, Stage 4 approval chain, stale narration alert, master versions, master-currency publish blocker]
key-files:
  created:
    - e2e/approvals.spec.ts
  modified:
    - src/utils/productionRun.ts
    - src/utils/productionRun.test.ts
    - src/App.tsx
    - src/components/Stage3Animator.tsx
    - src/components/Stage4VideoProducer.tsx
    - src/components/Stage5PublisherMonitor.tsx
    - e2e/support/studio.ts
    - e2e/failure.spec.ts
key-decisions:
  - "buildStage4FromStoryboard now keeps the tts* fields; provenance decides whether the voiceover still matches the narration."
  - "canRecordPublication and publicationBlockers take { masterCurrent }; null (unknown/legacy) never blocks."
  - "The critic gate and flag resolution no longer set verificationStatus 'approved'; only the explicit Approve storyboard action does."
  - "Storyboard approval flushes the workspace, fetches fresh provenance and posts the revision it fetched (APPROVAL_STALE is surfaced by the server)."
requirements: [PROV-01, PROV-02, PROV-03]
completed: 2026-12-18
---

# Phase 4 Plan 21: Provenance UI Summary

Stage 3 has an explicit "Approve storyboard" action and a chain summary line. Stage 4 shows the Storyboard, Voiceover and Master approval chain, a one-click "Regenerate voiceover, then render" alert when narration is stale (render disabled, no override), and master version history. Stage 5 and Stage 4 block publishing when the active master is not current. A new Playwright spec proves it in the browser.

## Commits
- Run helpers: voiceover fields kept, `masterCurrent` blockers, `describeInvalidation`
- Stage 3/4/5 and App integration
- e2e: approvals spec, label updates

## Deviations from Plan
- [Rule 2] `canRecordPublication` also takes `masterCurrent` so "Mark published" is disabled, not just a message. Stage 5 had no blocker list, so it shows a `publish-blocker` notice with the master-currency text.
- [Rule 2] `runStage3Critic` now stores 'draft' instead of 'approved' (otherwise "resolving critic flags no longer approves" would not hold). The autopilot continues to voiceover, which does not require approval.
- Storyboard approval calls `approveStageApi` directly with the freshly fetched revision (the hook's cached revision could be stale right after an edit); on failure a toast is shown and provenance reloads.
- The seeded Topic 13 storyboard is legacy-approved, so the e2e spec re-opens a flag and approves explicitly to create a recorded approval.
- "Versions (2)" is asserted as before+1 (and the string is only exact on a clean workspace) because earlier specs share the workspace and render masters.
- The invalidation notice reports only approvals that currently stand.
- Not touched, for 04-22: `headlessRenderer.ts`, `pipelineRoutes.ts`, client wrappers.

## Verification
`npm run lint` clean; `npm test` 810/810; `npm run build` ok; `npm run test:render` 15/15; `npm run test:e2e` 33/33. No live paid provider calls.

## Known Stubs
None.
