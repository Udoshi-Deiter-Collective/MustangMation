---
phase: 05-editorial-integrity-measured-file-qa
plan: 07
subsystem: render-media
tags: [file-qa, measured, layout, fonts]
requires: [05-02, 05-03]
provides:
  - combineReport and measured probeMediaFile/finalizeMasterArtifact (11 checks, qaSchema measured-1)
  - Layout recording and brand font registration in renderHeadlessMaster
  - qaSchema in render and imported-master version details
key-files:
  modified: [server/mediaEngine.ts, server/mediaEngine.test.ts, server/headlessRenderer.ts, server/headlessRenderer.integration.ts, server/jobs/handlers/render.ts, server/routeRecording.ts, server/fileQa.ts]
requirements: [QA-01, QA-02, QA-03, QA-05]
metrics:
  tasks: 2
  completed: 2026-12-18
---

# Phase 5 Plan 07: Measured QA wiring Summary

Every master path (studio render, browser transcode, upload) now returns six format plus five measured checks with `qaSchema: 'measured-1'`; any fail or not-measured check fails the master. Studio renders record text boxes every third frame (max 200 per sample) and register brand fonts first.

## Commits
- Task 1: measured report in media engine and imported-version qaSchema
- Task 2: layout recording, fonts, render handler qaSchema, integration tests

## Deviations from Plan
**1. [Rule 1 - Bug] Caption line grouping tolerance 8px -> 24px in `server/fileQa.ts` `captionLineStats`.** Word box centres drift ~12px with ascenders/descenders, so a normal two-line caption (lines 64px apart) was counted as three lines and the rapid sample failed safe zones. Existing fileQa tests still pass.
**2.** The late-proof test calls `renderHeadlessMaster` directly (not via the job service) with digits stripped from scenes starting before 6 s; it asserts bin-proof fail and a `_failed` file name.

## Notes
- `/api/media/probe` and MCP `get_qa_report` stay format-only (no `measure`).
- `e2e/acceptance.spec.ts` still expects six checks until 05-15.
- TDD: tests were extended alongside implementation, not as separate RED commits.

## Verification
`npm run lint` clean; `npm test` 957/957; `npm run build` OK; `npm run test:render` 28/28.

## Known Stubs
None.

## Self-Check: PASSED
