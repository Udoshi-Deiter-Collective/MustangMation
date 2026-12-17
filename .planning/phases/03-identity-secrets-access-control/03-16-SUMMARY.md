---
phase: 03-identity-secrets-access-control
plan: 16
subsystem: frontend-shell
tags: [auth, rbac-ui, localstorage, reauth]
requires: [03-06, 03-13, 03-14]
provides: [per-user offline storage, role-aware studio shell, AccessDenied page]
affects: [src/App.tsx, src/hooks/useWorkspaceSync.ts]
key-files:
  created: [src/utils/namespacedStorage.ts, src/utils/namespacedStorage.test.ts, src/components/AccessDenied.tsx]
  modified: [src/App.tsx, src/hooks/useWorkspaceSync.ts, src/utils/viewState.ts, src/components/Sidebar.tsx, src/components/AdminPillarsTopicsPanel.tsx, src/components/AdminPanel.tsx, src/components/Stage5PublisherMonitor.tsx, src/components/VideoCatalogue.tsx]
metrics:
  completed: 2026-12-17
---

# Phase 3 Plan 16: Role-aware studio shell Summary

Per-user localStorage namespace (`mm_user:<id>:`) for the outbox and remembered view, with the view also saved as a debounced server preference, plus role-based UI hiding, AccessDenied page, Account view and Authentik reauth return handling in App.tsx.

## Commits
- Task 1: per-user storage, view preferences, `useWorkspaceSync(user)`
- Task 2: App shell, AccessDenied, Sidebar/Stage5/Catalogue/Pillars-Topics role gating (hashes in `git log`)

## Decisions
- Legacy unprefixed keys are adopted only by an admin, once; an existing namespaced key is never overwritten (legacy copy kept as `:legacy-<ts>` so the outbox adopter treats it as stale).
- Reauth return is honoured only for admins and allowlisted section/credential values; a `reauth=failed` shows the specified toast for any role.
- Editor `openAdmin` for any section except `pillars-topics` shows AccessDenied; TopBar already hides the Admin button for editors (03-13), so editors reach taxonomy through Stage 1's link.

## Deviations from Plan
- None in scope. Notes: `AdminPanel.tsx` received only the `canDeleteArtifacts` pass-through, as planned, so the four existing admin section titles were NOT restyled to 20px/600 (UI-SPEC item left over from 03-14). A follow-up plan must do it.
- Mounted `AccountSettings` and `AccessDenied` as early-return full views in `StudioWorkspace`, matching the AdminPanel pattern.

## Verification
- `npm run lint`: pass
- `npm test`: 578 pass, 0 fail
- `npm run build`: pass (existing chunk-size warning only)
- Playwright e2e not run (expected red until 03-18).

## Known Stubs
None.

## Self-Check: PASSED
