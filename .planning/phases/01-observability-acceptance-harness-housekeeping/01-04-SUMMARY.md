---
phase: 01-observability-acceptance-harness-housekeeping
plan: 04
subsystem: client-observability
tags: [correlation-id, error-handling, toast]
requires: []
provides: [StudioApiError, ErrorReference, pushErrorToast]
affects: [src/utils/apiClient.ts, src/utils/studioRequest.ts, src/utils/toast.ts, src/components/ToastRegion.tsx]
key-files:
  created: [src/utils/apiError.ts, src/utils/apiError.test.ts, src/components/ErrorReference.tsx]
  modified: [src/utils/studioRequest.ts, src/utils/apiClient.ts, src/utils/toast.ts, src/components/ToastRegion.tsx]
requirements: [OBS-01]
metrics:
  completed: 2026-12-16
---

# Phase 1 Plan 04: Client correlation-ID contract Summary

Typed StudioApiError with UUID-validated correlationId parsed from body or X-Correlation-Id header, used by studioRequest, workspace load/save and XHR upload; ErrorReference chip (short ID + copy) rendered in error toasts.

## Tasks
1. StudioApiError + consolidated parsing (commit 8d98717), 8 unit tests.
2. ErrorReference, toast `correlationId` option, `pushErrorToast`, ToastRegion wiring (see git log).

## Deviations from Plan
None. Note: the worktree branch was reset to 3ffcb5c as instructed.

## Quality gates
- `npm run lint`: tsc --noEmit, 0 errors
- `npx vite build`: built in 284ms
- `npm test`: tests 80, pass 80, fail 0

## Self-Check: PASSED
