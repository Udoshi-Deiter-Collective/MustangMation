---
phase: 06-shared-beta-exit-live-episodes-accessibility
plan: 11
subsystem: testing
tags: [accessibility, keyboard, playwright, focus-management]
requires: [06-09]
provides:
  - "Keyboard-only sign-in to publish-ready Playwright test"
  - "Focus-restoration test for every critical-path overlay"
affects: [06-14, 06-17]
key-files:
  created:
    - e2e/support/keyboard.ts
    - e2e/keyboard.spec.ts
  modified:
    - src/components/Stage4VideoProducer.tsx
    - src/components/ClaimsSignOffSheet.tsx
    - .github/workflows/ci.yml
key-decisions:
  - "Three real keyboard blockers fixed in components, spec not weakened"
  - "ci.yml e2e timeout stays 25 min; only the justification numbers changed"
requirements-completed: [A11Y-01]
completed: 2026-12-19
---

# Phase 6 Plan 11: Keyboard-only critical path Summary

**Serial Playwright spec that drives sign-in to publish-ready with `page.keyboard` only, asserts a visible focus ring at every stop, and checks focus return for Add topic, Import confirm, citation form, claims sheet, Jobs tray, job cost, job cancel and sign-out confirm.**

## What was built

- `e2e/support/keyboard.ts`: `pressUntilFocused` (failure lists the last 10 focused elements), `expectFocusVisible` (outline >= 2px, box-shadow, or programmatic `h1[tabindex=-1]`), `expectFocusOn` (2 s poll).
- `e2e/keyboard.spec.ts`, two serial tests, 25 `expectFocusOn` checks:
  1. **keyboard-only: sign-in to publish-ready**: sign-in, topic cell, stage navigation (heading focus asserted on each real stage change), citation add/save, storyboard approval, voiceover generate/approve, word-timing nudge and save, render (focus stays on the render button), axe gate scan after the render, master approval, claims sign-off in the sheet, then `Mark published` reached by Tab (blocked by a non-claims blocker, so its `aria-describedby` help text is asserted visible).
  2. **overlay focus restoration**: all overlays above, using a second sample-copy topic for the claims sheet and citation form and the first topic (finished master) for the cost, cancel and tray checks.
- The only non-keyboard calls are the file chooser (`chooser.setFiles`, stands in for the OS dialog), the API-started forced render for the cancel row, and a browser-side `page.route` stub that holds the script request open so the sign-out confirm can open (same technique as 06-09). The pointer-call grep (`.click(|.check(|.fill(|.focus(|mouse.`) matches 0 lines in the spec.

## Keyboard blockers found and fixed (D-16 fix-forward)

| Blocker | Cause | Fix |
|---------|-------|-----|
| Starting a master render stole focus to the job panel headline (`<p tabindex=-1>`, no ring); UI-SPEC says focus stays on the starting control | `setFocusRenderPanel(true)` after `submitRender` in `Stage4VideoProducer.tsx` | removed that call for the render start (New take keeps its own behaviour) |
| "Acknowledge flag…" removed the focused button and left focus on `<body>`; reason field not focused; focus lost again after Save/Discard | `FlagRow` in `ClaimsSignOffSheet.tsx` | focus the textarea on open; on close focus the row's acknowledge button or the row itself |
| After claims sign-off focus fell to `<body>`: the sheet restored focus to the Stage 5 "Review and sign off claims" button, which the provenance refresh then removed | opener disappears after the sheet closes | `shouldRestoreFocus` restores the opener, then re-checks for 1.5 s and falls back to `#stage-heading` if focus is on `<body>` |

No fix exceeded 30 lines or touched server code. No accessible names were renamed, so no helper or spec needed a name update.

## Deviations from Plan

- **[Rule 3] Import control:** the file input is `display:none`; the keyboard opener is the sidebar `Import` button, so the spec uses it. The dialog's own fallback (`input[aria-label=...]`) is therefore not focusable, but the opener is restored first, so it is never reached on this path. Not changed.
- **[Rule 3] Word timings are edited before the render:** saving timings after the render makes the master stale (Approve master stays disabled). The post-render axe scan still runs after the render.
- **[Rule 3] Claims sheet has no acknowledgement checkboxes:** the sign-off is a textarea reason per flag plus the sign-off button; the spec drives those.
- **Names:** `Review claims` is the Stage 4 approval-chain opener; the Stage 5 opener is `Review and sign off claims`, which the spec uses.
- Shift+Tab back to the word-timing disclosure needs about 1000 stops (five controls per word); the helper budget is 1500.

## Verification

- `npm run lint`: clean. `npm test`: 1165 pass, 0 fail. `npm run build`: passes.
- `npx playwright test e2e/keyboard.spec.ts`: 2 passed (2.3 min).
- Full `npx playwright test` (44 tests, 7m51s): 43 passed, 1 failed: `a11y-axe` (dark) in that single run. The same spec passed in isolation and again when `a11y-axe.spec.ts` was re-run in full (light and dark both pass). The cause of the one-off failure was not captured; treat as a flake to watch (CI retries once).

## CI time budget

Local, `E2E_SKIP_BUILD=1`: 44 tests = 471 s versus 223 s for the 39 pre-existing specs. Projection 11 x 471/223 = 23.2 min, under the 25 min limit set in 06-09, so `timeout-minutes: 25` is kept and only the comment numbers in `ci.yml` were updated. The keyboard spec alone takes about 2.1 min.

## Self-Check: PASSED

Files exist (`e2e/support/keyboard.ts`, `e2e/keyboard.spec.ts`, this SUMMARY). Commits 2216fea, 0f666a0, ea476ca, e10a1be, fa0a7f0, ac60057, c83bed6 are on the branch.
