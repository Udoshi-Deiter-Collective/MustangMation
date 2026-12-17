---
phase: 03-identity-secrets-access-control
plan: 10
subsystem: secrets
tags: [settings-key, rotation, aes-gcm, audit]
requires: [03-04]
provides: [assertSettingsKeyForStartup, rotateStoredCredentials, settings:rotate-key CLI, updateCredential onCommit hook]
affects: [03-11, 03-15]
key-files:
  modified: [server/adminSettings.ts, server/adminSettingsStore.ts]
  created: [server/settingsKey.test.ts, scripts/settings-rotate-key.ts]
requirements: [SEC-01, SEC-02, AUTH-06]
completed: 2026-12-17
---

# Phase 3 Plan 10: Settings key policy and rotation Summary

Production now takes the settings key only from STUDIO_SETTINGS_KEY (never creating or reading DATA_DIR/admin-settings.key), and `npm run settings:rotate-key` re-encrypts all credentials atomically with a 0600 key file outside DATA_DIR.

## Tasks
1. Key policy, explicit-key crypto, HMAC fingerprints, key-file parser, transactional `writeCredentialCiphertext` with `onCommit`, `rotateStoredCredentials` (FOR UPDATE, verify with new key) - e1f91d9
2. `scripts/settings-rotate-key.ts` (parseArgs, wx 0600 file written before commit, removed on failure, pg_stat_activity running-server check, --dry-run, audit `settings.key_rotated` with fingerprints only) plus CLI tests - 9c70460

## Notes
- `assertSettingsKeyForStartup` is not yet wired into startup; 03-11/03-15 do that, as planned.
- No `onCommit` callers yet in production code (03-15 wires audit).
- CLI tests run against scratch `mustangmation_test_*` databases and temp dirs only.

## Deviations from Plan
None - plan executed as written.

## Verification
- `npm run lint` clean; `npm test` 478/478 pass; `npm run build` succeeds.
- Playwright e2e not run (expected red until 03-18).

## Self-Check: PASSED
