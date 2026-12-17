# Phase 3 Plan 20: Operations documentation and rollout runbook Summary

Operator documentation for Phase 3 (accounts, recovery CLI, external settings key and rotation, backup/restore) plus the not-yet-executed six-step kylo-ren rollout runbook, backup timer unit files and a compose file that requires `STUDIO_SETTINGS_KEY`.

## Tasks and commits
1. 0a89178 HANDOFF.md: new endpoints and MCP identities in section 3, security invariants in section 6 (the `isValidMcpAuth` bullet replaced), and new subsections Accounts and roles, Operator recovery, Settings key, Backup and restore, and the Phase 3 rollout runbook with rollback.
2. fc5038e `docker-compose.yml` (required `STUDIO_SETTINGS_KEY`, first-admin command in a comment), `deploy/systemd/mustangmation-backup.{service,timer}`, Identity and access section in APPLICATION_ARCHITECTURE.md, README sign-in notes, DEVELOPMENT_CHECKLIST.md and BETA_READINESS.md status (built, rollout pending).

## Notes
- Flags, exit codes, env names and refusal messages were checked against `scripts/*.ts`, `server/auth/startupGuards.ts`, `routePolicy.ts` and `.env.example`, not copied from the plan text.
- Runbook step 1 applies migration 0003 as the owner before using the CLI, because the CLI needs the accounts tables; it is additive, so the running old process is unaffected.
- The service unit leaves `User=` and `WorkingDirectory=` commented out; the operator copies them from the live unit during rollout (I did not read the live unit).
- Production was not touched: no runbook command was run, no access to the `mustangmation` database, `/etc`, systemd, Apache or `data/production`, no sudo.

## Deviations from Plan
- The plan's retention hint was written as a `find ... -mtime` example in HANDOFF (documentation only, not shipped as a unit).
- Plan text said rotate-key exit 3 relates to decrypt failures; the code uses 3 for "studio still connected". HANDOFF documents the actual behavior.
- Only files in files_modified were touched (plus the new `deploy/systemd/` directory the plan names).

## Verification
- `npm run lint`: clean
- `npm test`: 590 / 590 pass
- `npm run build`: succeeds (existing chunk-size warning only)
- `docker compose config -q` passes with `STUDIO_SETTINGS_KEY` and `POSTGRES_PASSWORD` set, and fails with the intended message when the key is missing.
- Acceptance greps: 6 numbered runbook steps, no bare `sudo`, no `isValidMcpAuth` left in HANDOFF. `systemd-analyze verify` could not be run meaningfully (permission denied on host unit files); the unit files were not installed or tested.
- Playwright e2e and `test:render` not run.

## Known Stubs
None.

## Self-Check: PASSED
HANDOFF.md, deploy/systemd/mustangmation-backup.service, deploy/systemd/mustangmation-backup.timer exist; commits 0a89178 and fc5038e present.
