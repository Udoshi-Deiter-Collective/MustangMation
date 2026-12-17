---
phase: 03-identity-secrets-access-control
plan: 06
subsystem: frontend-auth
tags: [auth, react, oidc, invite, session]
requires: [03-02]
provides: [authApi client, sessionEvents bus, SessionUserContext, AuthCardShell, OneTimeLinkPage, email StudioLogin]
affects: [03-07, 03-15, 03-16, 03-18]
key-files:
  created:
    - src/utils/authApi.ts
    - src/utils/sessionEvents.ts
    - src/utils/passwordHints.ts
    - src/utils/authClient.test.ts
    - src/components/SessionUserContext.tsx
    - src/components/AuthCardShell.tsx
    - src/components/OneTimeLinkPage.tsx
  modified:
    - src/utils/studioRequest.ts
    - src/utils/studioRequest.test.ts
    - src/components/StudioLogin.tsx
decisions:
  - "Rate-limit copy uses singular 'minute' when n=1 (spec literal is 'minutes')."
  - "Malformed /invite|/reset tokens route to the link page with a placeholder token so the single 'invalid' state shows without a server call leaking detail."
metrics:
  tasks: 2
  completed: 2026-12-17
---

# Phase 3 Plan 06: Frontend auth UI Summary

Email sign-in with optional Authentik button, invite/reset one-time-link page, signed-in user context, and global session-ended/403 handling, built against the 03-02 contract.

## Commits
- b7dc62d: client utilities (authApi, sessionEvents, passwordHints, studioRequest event hooks) with tests
- 218ec55: components (SessionUserContext, AuthCardShell, StudioLogin rewrite, OneTimeLinkPage)

## Verification
- `npm run lint`: green
- `npm test`: 434/434 pass
- `npm run build`: green (only the existing chunk-size warning)
- Playwright e2e not run; expected red until 03-18 (sign-in field renamed to email).

## Deviations from Plan
None of substance. Server endpoints (03-07/03-15) are not yet present, so the UI is untested against a live server.

## Notes
- Error toasts already never auto-dismiss (ToastRegion), so the forbidden toast needed no sticky option.
- The token is kept in component state only, removed from the URL after inspect, and sent in the POST body.

## Self-Check: PASSED
