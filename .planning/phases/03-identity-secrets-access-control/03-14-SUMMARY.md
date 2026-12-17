---
phase: 03-identity-secrets-access-control
plan: 14
subsystem: admin-ui
tags: [admin, users, invites, audit, sso-reauth, editor-mode]
requires: ["03-02", "03-06"]
provides:
  - adminUsersApi typed client and pure helpers
  - AdminUsersSection, AdminAuditSection
  - AdminPanel editor mode, new nav items, MCP deprecation
  - AdminCredentialRow SSO re-auth reveal
affects: [03-16 App.tsx wiring (mode, pendingReauthReveal, ?reauth= return)]
key-files:
  created:
    - src/utils/adminUsersApi.ts
    - src/utils/adminUsersApi.test.ts
    - src/components/AdminUsersSection.tsx
    - src/components/AdminAuditSection.tsx
  modified:
    - src/components/AdminPanel.tsx
    - src/components/AdminCredentialRow.tsx
decisions:
  - One-time links live only in component state and are cleared on modal close.
  - Row refresh after any mutation is a server reload (no optimistic updates).
  - AdminPanel uses useOptionalSessionUser so it still renders before 03-16 wires the provider (falls back to password reveal).
metrics:
  tasks: 3
  completed: 2026-12-17
---

# Phase 3 Plan 14: Admin users, audit trail, SSO reveal Summary

Admin UI for inviting and managing users with shown-once links, a read-only filterable audit trail, Authentik re-authentication for credential reveal, editor-mode Admin (Pillars and Topics only), and shared MCP token deprecation notice.

## Commits
- 88d4f80: adminUsersApi client + helpers + tests (5 tests)
- f1cf82d: AdminUsersSection
- f230999: AdminAuditSection, AdminPanel, AdminCredentialRow edits

## Behavior
- Nav: Users & access (badge = active count) and Audit trail inserted after Publishing Platforms, before Studio & Automation. Studio badge reads Deprecated while the shared token is set.
- Editor mode: nav limited to Pillars and Topics; settings, health and users loads are skipped (no /api/admin calls).
- Users: search (300 ms debounce), filter, invite modal that morphs into the link-ready panel, re-issue/revoke/role/disable/sessions/reset dialogs, More menu with arrow-key navigation, last-admin and self guards mirroring server 409s, stacked cards below md.
- Audit: filters, expandable rows, Newer/Older paging with "Showing a-b", skeleton, empty/filtered/error states; no export.
- Reveal: `revealMode` sso shows "Re-authenticate with Authentik" and navigates to `oidcStartUrl('reauth', '/?section=..&credential=..')`; `autoReveal` posts `{ reauth: true }` once. Password mode unchanged plus audit caption.

## Deviations from Plan
None of substance. Notes:
- Existing admin section h1s were not retyped to 20/600 (not in this plan's file scope beyond new sections).
- Only listed files were modified; TopBar.tsx untouched.
- The `?section=&credential=` return handling and passing `mode`/`pendingReauthReveal` from App.tsx are 03-16.

## Verification
- `npm run lint` clean; `npm test` 471/471 pass; `npm run build` succeeds (only a chunk-size warning). Playwright e2e not run (expected red until 03-18).
- Components are not browser-verified here (no UI test harness); verified by type check and build only.

## Known Stubs
None.

## Self-Check: PASSED
Files and commits 88d4f80, f1cf82d, f230999 exist.
