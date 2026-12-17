# Phase 3: Identity, Secrets & Access Control - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-17
**Phase:** 03-identity-secrets-access-control
**Areas discussed:** Sign-in method, Accounts & onboarding, Editor vs admin powers, Sessions, key & backup ops

---

## Sign-in method

| Option | Description | Selected |
|--------|-------------|----------|
| Local accounts + optional Authentik | Local baseline; OIDC additive per deployment | ✓ |
| Local accounts only | SSO later | |
| Authentik only + break-glass admin | Everyone needs Authentik | |

| Basic Auth gate | | |
|---|---|---|
| Retire after cutover | Sign in once | ✓ |
| Keep as outer layer | Two passwords | |
| Option, off by default | Dev only | |

| First SSO sign-in | | |
|---|---|---|
| Must match invited account (verified email) | Invite-only preserved | ✓ |
| Auto-create from Authentik group | Access managed in Authentik | |

| SSO timing | | |
|---|---|---|
| Build in Phase 3 | Off unless OIDC_* set | ✓ |
| Defer | | |

## Accounts & onboarding

| Question | Options | Selected |
|---|---|---|
| First admin | CLI creates it / env-seeded once / first-visit setup screen | CLI creates it |
| Invites | one-time invite link / admin-set temp password / studio emails invite | One-time invite link |
| Passwords | NIST length-first / stricter 16+ complexity / you decide | NIST length-first |
| 2FA | not in Phase 3 / required for admins / optional for all | Not in Phase 3 |
| Identifier | email / username | Email |
| Offboarding | disable only / disable + hard delete | Disable only |

## Editor vs admin powers

| Question | Options | Selected |
|---|---|---|
| Publishing | editors publish / editors draft-unlisted only / admins only | Editors publish |
| Spending | all editors, no caps / per-user daily cap | All editors, no caps |
| Admin-only (multi) | Import / Export / Pillars-ban list-playbook / Delete artifacts | Import, Export, Delete artifacts |
| MCP auth | per-user personal tokens / shared service token | Per-user tokens |

**Notes:** Export made admin-only, against the recommendation. Pillars, ban list and playbook rules stay editor-editable, against the recommendation.

## Sessions, key & backup ops

| Question | Options | Selected |
|---|---|---|
| Lifetimes | 12 h/7 d / 8 h/24 h / 30 d/90 d | 30 d idle / 90 d absolute |
| Key home | root-only env file / systemd LoadCredential | Root-only env file |
| Rotation | operator CLI / Admin UI button | Operator CLI |
| Backup | DB + data dir + key (separate) one script / DB + key only | DB + data dir + key |
| Step-up | recent auth for sensitive actions / only credential reveal | Only credential reveal |
| Rollout | final kylo-ren checkpoint / ship to main only | Ship to main only |

## Claude's Discretion
KDF, token and cookie format, table shapes, OIDC library and env names, rate-limit keying, UI layout, log user field, service identity representation.

## Deferred Ideas
TOTP/2FA; per-user spend caps; SMTP invites; broader step-up auth; Authentik group auto-provisioning; viewer role.
