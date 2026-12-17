---
phase: 02-transactional-storage
plan: 08
subsystem: client-components
tags: [id-reservation, idempotency, functional-updates]
requires: [02-06]
provides:
  - addTopic/addPillar accept a server-reserved id
  - admin panel and upload modal reserve ids before creating items
  - publish sends topicId and an attempt-scoped idempotency key
affects: [02-12]
key-files:
  modified:
    - src/utils/taxonomy.ts
    - src/utils/taxonomy.test.ts
    - src/components/AdminPanel.tsx
    - src/components/AdminPillarsTopicsPanel.tsx
    - src/components/UploadVideoModal.tsx
    - src/components/Stage5PublisherMonitor.tsx
    - src/components/VideoCatalogue.tsx
requirements-completed: [DATA-03, DATA-04]
completed: 2026-12-16
---

# Phase 2 Plan 08: Client components for multi-editor safety Summary

New topics/pillars use server-reserved ids applied via functional updates, and publishing carries topicId plus a retry-stable idempotency key.

## Tasks
1. Taxonomy reserved ids + tests: 9d6565d
2. Admin panel / upload modal id reservation: 7eefd8e
3. Publish topicId + idempotency key: abb433d

## Deviations from Plan
- Toast tone has no 'warning'; the receipts-not-recorded notice uses the 'default' tone.
- The other onUpdateWorkspace calls in the panel are synchronous (the delete handlers update before their awaits), so they were left in value form.
- The add handlers pre-validate before reserving (avoids burning ids on invalid input), then validate again against the latest workspace after the await.
- Upload modal: label shows "(estimated)"; existing PR #9 admin code preserved (only prop type/import changed in AdminPanel.tsx).

## Gate results
- npm run lint: tsc --noEmit exit 0
- npx vite build: built in 299ms
- npm test: tests 269, pass 269, fail 0

## Known Stubs
None.

## Self-Check: PASSED
