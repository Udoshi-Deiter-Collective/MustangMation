---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 09
subsystem: testing
tags: [accessibility, axe-core, playwright, wcag, ci]
requires: [06-01, 06-02, 06-03, 06-07]
provides:
  - "axe-core CI gate over every critical-path screen and dialog, light and dark, 1280 and 390 px"
  - "report-only off-path scans feeding 06-A11Y-BACKLOG.md"
affects: [06-11, 06-14, 06-17]
tech-stack:
  added: ["@axe-core/playwright 4.14.1 (devDependency)"]
  patterns: ["gate/report scan modes with typed, empty waiver list"]
key-files:
  created:
    - e2e/support/axe.ts
    - e2e/support/axe-waivers.ts
    - e2e/a11y-axe.spec.ts
    - e2e/a11y-offpath.spec.ts
    - .planning/phases/06-shared-beta-exit-live-episodes-accessibility/06-A11Y-BACKLOG.md
  modified:
    - package.json
    - package-lock.json
    - .github/workflows/ci.yml
    - playwright.config.ts
    - e2e/jobs.spec.ts
    - src/components/Sidebar.tsx
    - src/components/JobsIndicator.tsx
    - src/components/FileQaReport.tsx
    - src/components/Stage1TopicList.tsx
    - src/components/Stage4VideoProducer.tsx
    - src/components/PlaybookRulesView.tsx
    - src/components/ScriptTuningPanel.tsx
key-decisions:
  - "No waivers: every serious finding on the critical path was fixed in the component"
  - "e2e CI timeout 20 -> 25 min because the measured projection is 16.3 min (> 16)"
requirements-completed: [A11Y-02, A11Y-01]
duration: ~1h30
completed: 2026-12-19
---

# Phase 6 Plan 09: axe-core gate Summary

**`@axe-core/playwright` gate that fails CI on serious or critical WCAG 2.0/2.1 A/AA violations across 19 critical-path scan points in both themes, with an empty typed waiver list and a report-only sweep of off-path surfaces.**

## What was built

- `e2e/support/axe.ts`: `scanAccessibility` and `expectNoSeriousViolations` (modes `gate` default, `report`). Findings go to `testInfo.annotations` and a JSON attachment. Waivers (`e2e/support/axe-waivers.ts`, empty) throw unless they carry a reason and an owner. Two local-only env switches: `AXE_COLLECT=1` (list every finding instead of stopping at the first) and `AXE_FINDINGS_FILE` (findings survive passing tests, which lose their output dir).
- `e2e/a11y-axe.spec.ts`: one serial test per theme. Scan points: sign-in, sign-in error, one-time link (light), Stage 1, Add topic modal, import confirm, Stage 2, citation form, sign-out confirm, Stage 3, Stage 4 voiceover section, word-timing editor, job in progress, Jobs tray, file QA report, job cost dialog, Stage 5 with blockers, claims sheet, job cancel dialog, Stage 5 publishable, Stage 4 at 390 px, sign-in at 390 px. All gate mode.
- `e2e/a11y-offpath.spec.ts`: report mode for onboarding, upload modal, catalogue, six admin sections, invite dialog, account page, tokens section and token dialog.
- `06-A11Y-BACKLOG.md` with the 9-column table.

### How two awkward points are reached
- **Job cost dialog:** no stub needed. A finished master shows "New take", which opens `JobCostDialog` (variant `new_take`). The `paid_retry` variant uses the same component.
- **Sign-out confirm:** opens only while work is running. The spec holds `POST /api/pipeline/script` open with a `page.route` stub (browser only), clicks "Regenerate script", signs out, scans, chooses "Stay signed in", then releases the stub with a 503.

## Violations found and fixed (D-16 fix-forward)

| Rule | Where | Fix |
|------|-------|-----|
| color-contrast (serious) | `Sidebar.tsx` stage index labels (`opacity-75` on inactive nav items, light theme) | removed `opacity-75` |
| scrollable-region-focusable (serious) | `<pre className="ember-code">` in Stage4VideoProducer, Stage1TopicList, PlaybookRulesView, ScriptTuningPanel | `tabIndex={0}` |
| scrollable-region-focusable (serious) | `FileQaReport.tsx` table scroller | `tabIndex={0}`, `role="region"`, `aria-label` |
| label-content-name-mismatch (serious) | `JobsIndicator.tsx` (aria-label `Jobs: 1 active` vs visible `Jobs 1`) | label now `Jobs 1 active`; visible badge text preceded by a space |

`e2e/jobs.spec.ts` was updated for the new Jobs label shape (`/^Jobs /`, `'Jobs 1 active'`). No fix exceeded 30 lines or left `src/components`.

Off-path findings (backlog, not fixed): onboarding modal scroll container (serious), Admin Pillars and Topics tab count contrast (serious). Neither blocks keyboard-only completion.

## CI time budget

Local, `E2E_SKIP_BUILD=1`: T_base (pre-existing specs, 39 tests) = 223 s; T_new (all, 42 tests) = 331 s. Projection 11 x 331 / 223 = 16.3 min, above the 16 min threshold, so the e2e job `timeout-minutes` went 20 -> 25 with the justification comment in `ci.yml`. The axe spec alone takes about 2.0 min (light 1.2 min incl. cold topic creation, dark 0.75 min), T_axe.

## Deviations from Plan

- **[Rule 1] Jobs button label** changed (see table); the plan did not anticipate that fixing the rule changes the aria-label format.
- **[Rule 3] Sign-out confirm button** is "Stay signed in", not "Cancel" as the plan sketch assumed.
- **[Rule 3] Phone-width navigation** goes through the "Open navigation menu" drawer.
- `playwright.config.ts` comment updated (20 -> 25 min).
- The plan's "cost dialog via route stub" was replaced by the real "New take" dialog (no stub, same component).

## Verification

- `npx npm@10 ci` succeeded after install; one copy of `@axe-core/playwright`; `grep -rl axe-core dist/` = 0.
- `npm run lint` clean, `npm test` 1165/1165, `npm run build` clean.
- Full `npx playwright test`: 42 passed (5.5 min), run before the final `ci.yml`/comment-only commit. Gate scans zero findings on the critical path (no moderate or minor either).
- One earlier run failed in `ensureClaimsSignedOff` while the host DB was contended (login 6.6 s, `CONNECT_TIMEOUT` in the server log); it passed on re-run without changes.
- Scratch servers, DBs and temp directories cleaned up (no leftover `mustangmation-e2e-*`).

## Known Stubs

None.

## Self-Check: PASSED

Files and commits (de991ac, 9f2a728, c701f28, 36dd3e9, 48095c3) verified present on the branch.
