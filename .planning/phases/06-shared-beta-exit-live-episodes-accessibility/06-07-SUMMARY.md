---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 07
subsystem: ui
tags: [a11y, focus-management, aria, react]
requires: [06-01, 06-02]
provides:
  - Citation form focus path and group labelling
  - Word-timing data table with caption and scoped headers
  - aria-disabled Mark published / render / platform publish controls
  - Confirm dialogs on the useFocusTrap isBusy and fallback contract
affects: [06-11, 06-14]
key-files:
  modified:
    - src/components/CitationEditor.tsx
    - src/components/Stage2ScriptWriter.tsx
    - src/components/WordTimingEditor.tsx
    - src/components/Stage4VideoProducer.tsx
    - src/components/Stage5PublisherMonitor.tsx
    - src/components/JobCancelDialog.tsx
    - src/components/JobCostDialog.tsx
    - src/components/ImportConfirmDialog.tsx
    - src/index.css
    - e2e/claims.spec.ts
decisions:
  - "aria-disabled buttons keep .btn disabled styling via :is(:disabled, [aria-disabled=true]) in index.css"
  - "Format switcher group renamed from 'Target video format' to 'Video format' (no e2e referenced the old name)"
metrics:
  completed: 2026-12-19
---

# Phase 6 Plan 07: Critical-path accessibility fixes Summary

Stage 2-5 controls and the three confirm dialogs now meet the UI-SPEC focus and naming contract; the Mark published control stays focusable with its blockers described.

## Tasks

| Task | Commit | Notes |
| ---- | ------ | ----- |
| 1 Citation form, Stage 2 | feat(06-07) citation form focus path | role=group with heading, URL focus on open, focus returns to opener / next replace / Add source, Esc cancels, first validation error announced assertively; Video format and Hook variant groups |
| 2 Stage 4, word timings | feat(06-07) word-timing data table | ul replaced by table (sr-only caption per caption group, th scope col/row, data-testid word-row kept); Save, Discard, Reset all and render button use aria-disabled so focus stays |
| 3 Stage 5, dialogs | feat(06-07) aria-disabled publish controls | Mark published aria-disabled plus onClick guard, mark-published-help lists blockers; claims blocker lost role=status and announces on change after mount; per-platform publish buttons aria-disabled; dialogs use isBusy and fallback refs, import dialog gained aria-describedby |
| fix | test(06-07) | claims.spec duplicate-source assertion scoped to `.field-helper` (the assertive announcement now also contains the text) |

## Deviations from Plan

- [Rule 3] e2e/claims.spec.ts line 71 matched the duplicate-source error by text and hit a strict-mode violation once the error was also announced; scoped it to the field helper.
- [Rule 2] CSS: the `.btn` disabled and hover rules only targeted `:disabled`, so aria-disabled buttons looked enabled; extended the selectors.
- The word-timing editor was a `ul`/`li` list, not a table, so the caption and scope requirements were met by converting it to a real table.
- Stage 4: the three h1 branches were already mutually exclusive and no stage-scoped error toasts existed, so no change was needed there.
- JobCancelDialog gained an optional `fallbackRef` prop; JobsTray does not pass one yet (existing behaviour of focusing the row's Open topic is unchanged).

## Verification

- `npm run lint`: pass. `npm test`: 1160/1160 pass. `npm run build`: pass.
- Playwright: acceptance, approvals, claims, failure, jobs, import-dialog all pass (claims re-run after the spec fix: 3/3).
- Not run: `npm run test:render`.

## Known Stubs

None.

## Self-Check: PASSED
