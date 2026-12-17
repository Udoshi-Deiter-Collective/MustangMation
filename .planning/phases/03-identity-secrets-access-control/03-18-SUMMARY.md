---
phase: 03-identity-secrets-access-control
plan: 18
subsystem: testing
tags: [playwright, e2e, auth, rbac, sec-04]
requires: [03-15, 03-16, 03-17]
provides:
  - e2e harness on seeded named admin/editor accounts, production boot rules satisfied
  - browser-level coverage for roles, invites, MCP tokens, sessions and SEC-04
affects: [ci]
tech-stack:
  added: []
  patterns: [per-run random credentials seeded by scripts/e2e-db.ts via createUser/hashPassword]
key-files:
  created: [e2e/roles.spec.ts, e2e/invite.spec.ts, e2e/account-tokens.spec.ts, e2e/sec04-assets.spec.ts]
  modified: [playwright.config.ts, scripts/e2e-db.ts, e2e/support/studio.ts, e2e/acceptance.spec.ts, e2e/visual.spec.ts]
requirements-completed: [AUTH-01, AUTH-02, AUTH-03, AUTH-04, AUTH-05, SEC-04]
duration: ~15 min
completed: 2026-12-17
---

# Phase 3 Plan 18: E2E on named accounts Summary

The full Playwright suite is green again on the production build with an external STUDIO_SETTINGS_KEY, no STUDIO_ADMIN_* variables and seeded admin and editor accounts, plus four new specs.

## Results

- `npx playwright test`: **22 passed, 0 failed** (run twice, second run 22/22 in 59.6 s, no flakes, retries 0).
- `npm run lint` (tsc --noEmit): clean.
- `npm test`: 590 tests, 590 pass, 0 fail.
- `npm run build`: succeeds (only the existing chunk-size warning).
- `npm run test:render` was not run (outside this plan's request).

## Commits

- 261f818: harness (config, e2e-db seeding, email signIn/signInFresh, existing specs, two new admin sections)
- 23ae3b0: roles, invite, account-tokens, sec04-assets specs

## Deviations from Plan

- **Selector corrections to match the real UI (Rule 3):** invite dialog submit is `Create invite link` (plan said `Create invite`, which is the page button); account sections are an `aside[aria-label="Account sections"]`, not a navigation landmark; audit assertions use the table cells `User invited` and `User disabled` (the plan's `User or role changed` text only exists as a filter option).
- **Disabled invitee reload:** the spec accepts either the disabled message or `Your session ended`, since 03-15 resolves a disabled user's session as revoked.
- **Row action menu:** opening it is wrapped in `toPass` because the list re-renders after filtering and can close the menu.
- `E2E_ADMIN_USERNAME` was replaced by `E2E_ADMIN_EMAIL`; STUDIO_MCP_TOKEN and OIDC_* are also blanked in the web server env. No files outside files_modified were touched.

## Known Stubs

None.

## Self-Check: PASSED

Files exist and both commits are in git log (261f818, 23ae3b0).
