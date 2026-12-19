---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 03
subsystem: ui
tags: [a11y, aria, focus-management, react]
requires: []
provides:
  - Stage 1 matrix cells named with pillar, topic and status
  - Focus return for Add Topic, mobile nav drawer and sign-out confirm
  - Jobs tray labelled by its heading, with contextual row action names
affects: [e2e selectors]
key-files:
  modified:
    - src/components/Stage1TopicList.tsx
    - src/components/Sidebar.tsx
    - src/components/TopBar.tsx
    - src/components/JobsTray.tsx
    - e2e/support/studio.ts
decisions:
  - Focus is restored explicitly with requestAnimationFrame in each close handler, without touching useFocusTrap (owned by 06-02)
metrics:
  completed: 2026-12-18
---

# Phase 6 Plan 03: Critical-path accessibility fixes Summary

Matrix cells, shell controls and Jobs tray now have accurate accessible names, and the overlays on every journey hand focus back to their openers.

## What changed

- **Stage1TopicList**: cell label is `Pillar {code} topic {topicCode}: {title}, {status}`. Legend swatches are `aria-hidden`. The Add Topic close button is "Close Add topic". An `addButtonRef` is focused in `closeModal`, which covers Esc, Cancel and a successful add.
- **Sidebar**: an effect focuses the TopBar "Open navigation menu" button when the drawer closes. `aria-current` was already present on the stage, catalogue and playbook items.
- **TopBar**: the account menu already had `aria-haspopup`, `aria-expanded`, `role="menu"`, `role="menuitem"` and Esc handling. Added Tab-out closing. The sign-out confirm already opened on its non-destructive control and had `aria-describedby`. It now returns focus to the toolbar "Sign out" button, because the menu item that opened it unmounts.
- **JobsTray**: `aria-labelledby` points at the visible h2 (via `useId`) with no `aria-modal`. Row buttons are named "Cancel job: Topic 013, {operation}", "Retry job: ..." and "Open topic 013". Existing substring selectors still match.
- **e2e/support/studio.ts**: `selectTopic013` uses `/^Pillar \d+ topic 013:/`.

## Deviations from Plan

- Both tasks are in one commit (89091e3), because the work was edited together and verified together.
- Much of the TopBar contract already existed, so only the gaps were filled.

## Verification

- `npm run lint` passes.
- `npm run build` passes.
- `npm test` passes: 1123 of 1123.
- Playwright (acceptance, failure, jobs, visual, roles): 19 passed, 1 failed.
- The failure is `visual.spec.ts:122` "mobile viewport has no overflow": 16px horizontal overflow on the Video Catalogue at 390px. It fails identically on base e2c34b1 with my changes reverted, so it is pre-existing and out of scope. It needs a catalogue layout fix, deferred.
- `npm run test:render` was not run (no render code touched).

## Self-Check: PASSED
