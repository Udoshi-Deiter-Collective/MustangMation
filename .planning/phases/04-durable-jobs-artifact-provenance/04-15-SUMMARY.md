---
phase: 04-durable-jobs-artifact-provenance
plan: 15
subsystem: jobs
tags: [job-service, dedup, cancel, retry, views]
requires: [04-04, 04-08, 04-11, 04-12, 04-13]
provides:
  - server/jobs/service.ts createJobService, jobServiceFor, JobService
  - server/jobs/views.ts toJobView, principalToJobPrincipal
  - server/jobs/handlers/index.ts registry with render, tts, scene_clip
  - enqueueJob providerTaskId (resume)
  - JobView.cancelledBy (types, zod, failureText, fixture)
affects: [04-16, 04-17]
key-files:
  created: [server/jobs/service.ts, server/jobs/service.test.ts, server/jobs/views.ts, server/jobs/views.test.ts]
  modified: [server/jobs/repository.ts, server/jobs/repository.test.ts, server/jobs/handlers/index.ts, src/types/jobs.ts, src/utils/jobsApi.ts, src/utils/jobFormat.ts, src/utils/jobFormat.test.ts, src/utils/jobFixture.ts]
decisions:
  - "cancel_requested_by stores the canceller's display label, so cancelledBy.userId is known only when the label equals the starter's"
  - "wait() polls every min(500, max(20, timeout/8)) ms so short timeouts still return promptly"
metrics:
  completed: 2026-12-18
---

# Phase 4 Plan 15: Job service Summary

One service for submit, cancel, retry, get, list and wait: validated input, prepare, fingerprint, dedup, audited New take, voiceover-then-render chain (render waits via dependsOn and the pending voiceover fingerprint), owner-or-admin cancel with audit, and paid-retry confirmation with resume of known provider tasks. All three handlers are registered.

## Commits
- 763f084: views, registry, providerTaskId, cancelledBy end-to-end
- HEAD: job service and tests

## Orchestrator-added change
`JobView.cancelledBy: { userId, label } | null` added, populated from `cancel_requested_by` in `toJobView`; zod schema (jobsApi), `failureText` (uses cancelledBy, falls back to creator), `makeJob` fixture and a jobFormat test updated. Service cancel stores `principal.label` in `cancel_requested_by` (existing `requestCancel` behaviour).

## Verification
service.test.ts 9/9 (3 consecutive runs), views.test.ts, repository tests green; `npm run lint` clean; `npm test` 785/785; `npm run build` ok; `npm run test:render` 13/13.

## Deviations from Plan
- cancelledBy.userId is null unless the canceller is the starter, because the column holds only a label.
- Chain: if the voiceover is already current (existing succeeded), the render is enqueued without a dependency.
- A failed chain-render prepare after the voiceover was queued leaves the voiceover job queued (the error still propagates).

## Known Stubs
None. Submit routes arrive in 04-16.

## Self-Check: PASSED
