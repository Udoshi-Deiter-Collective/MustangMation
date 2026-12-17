---
phase: 03-identity-secrets-access-control
plan: 13
subsystem: frontend-account
tags: [account, sessions, mcp-tokens, topbar, react]
requires: [03-02, 03-06]
provides: [accountApi client, AccountSettings view, TopBar account menu]
affects: [03-15, 03-16]
key-files:
  created:
    - src/utils/accountApi.ts
    - src/utils/accountApi.test.ts
    - src/components/AccountSettings.tsx
    - src/components/AccountSessionsSection.tsx
    - src/components/AccountTokensSection.tsx
  modified:
    - src/components/TopBar.tsx
metrics:
  tasks: 3
  completed: 2026-12-17
---

# Phase 3 Plan 13: Account settings Summary

Typed `/api/account` client, full-page Account view (Profile, Password, Sessions, MCP tokens) and a TopBar account menu that hides Admin from editors.

## Commits
- Task 1: accountApi client + tests
- Task 2: AccountSettings, AccountSessionsSection, AccountTokensSection
- Task 3: TopBar account menu and role-gated Admin button

## Notes
- MCP token secret lives only in component state, blanked on close; Esc and scrim are inert while it is shown; `I've saved it` is enabled after Copy or focusing the field. createToken sends an idempotency key.
- `onOpenAccount` is optional; App.tsx wiring (03-16) is not done here, so the menu hides `Account settings` until it is passed.
- SSO-only users (no password method, or a 409 from the server) see an info alert instead of the password form.
- Sessions list never renders IP or location.

## Verification
- `npm run lint`: green
- `npm test`: 471/471 pass
- `npm run build`: green (existing chunk-size warning only)
- Playwright e2e not run (expected red until 03-18). Components not exercised against a live server (03-08/03-15 pending) or in a browser.

## Deviations from Plan
None. Only files in files_modified were touched.

## Self-Check: PASSED
