---
phase: 02-transactional-storage
plan: 05
subsystem: database
tags: [postgres, admin-settings, credentials, aes-256-gcm]
requires: [02-01]
provides:
  - DB-backed admin settings/credentials with sync cached getters and async serialized writers
  - one-time admin-settings.json migration (verbatim ciphertext, atomic, renamed after commit)
affects: [server bootstrap (must call initAdminSettings), MCP stdio]
key-files:
  created: [server/adminSettingsStore.ts, server/adminSettingsStore.test.ts, server/testSupport/adminSettingsDb.ts]
  modified: [server/adminSettings.ts, server/adminAuth.ts, server/adminProviders.test.ts, server/pipelineService.test.ts, server/publishers.test.ts, server/adminAuth.test.ts, server/claudeCli.test.ts]
requirements-completed: [DATA-06]
completed: 2026-12-16
---

# Phase 2 Plan 05: Admin settings in PostgreSQL Summary

Admin settings and AES-256-GCM credential ciphertext now persist in studio.admin_settings / studio.admin_credentials, served to unchanged synchronous getters from a snapshot refreshed every ADMIN_SETTINGS_REFRESH_MS (default 5000, unref'd) and after each local write.

## Commits
- 0661d40 feat: store (cache/refresh, FOR UPDATE mutate, credential rows, file migration) + test helper
- task 2 commit: adminSettings.ts on the store, async writers, async routes, tests updated

## Gate results
- `npm run lint`: tsc --noEmit clean
- `npx vite build`: built in 295ms
- `npm test` (real PG): tests 198, pass 198, fail 0
- No `mustangmation_%` databases remain on host PG after the run.

## Deviations / notes
- Worktree was at a3310b7; reset --hard to 212b40c as instructed.
- NOT wired: `initAdminSettings()` and `migrateAdminSettingsFile(sql, getDataDir())` must be called at server boot (server.ts / MCP stdio entry) before serving; server.ts is outside this plan's files_modified, so the bootstrap plan must call them (migrate first, then init). Until init runs, getters return defaults/env and writers throw StorageUnavailableError (503 via routes).
- Settings mutator reuses the existing defaults-merge view (readSettingsFrom) so the persisted object keeps today's shape; persisted value deep-equals the legacy file minus encryptedKeys.
- Added a 503 route test (adminAuth.test.ts) and a clear-claudeCliModel-removes-key test.
- adminProviders test 1 now asserts DB ciphertext contents instead of file mode on admin-settings.json (key file mode check kept).

## Known Stubs
None.

## Self-Check: PASSED
