---
status: partial
phase: 03-identity-secrets-access-control
source: [03-VERIFICATION.md]
started: 2026-12-17T18:52:07Z
updated: 2026-12-17T18:52:07Z
---

## Current Test

[awaiting human testing]

## Tests

### 1. Real Authentik round trip (invite-only SSO sign-in, not_invited / email_unverified refusals, fresh re-auth for credential reveal)
expected: Linked invited user signs in; uninvited user is refused with ?sso=not_invited; SSO-only admin re-authenticates before a credential reveal
result: [pending]

### 2. Two real browser tabs: revoke or disable in one tab, observe the other; sign in as a different user in tab B while tab A is open (WR-C01)
expected: Other tab returns to sign-in with the matching banner on its next request; tab A's queued edits are never saved as user B
result: [pending]

### 3. kylo-ren production rollout and restore drill per HANDOFF runbook (D-24 — scheduled separately)
expected: Rollout steps and restore drill succeed on the real host
result: [pending]

## Summary

total: 3
passed: 0
issues: 0
pending: 3
skipped: 0
blocked: 0

## Gaps
