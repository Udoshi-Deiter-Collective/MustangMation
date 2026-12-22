# Quick Task 261222-nlk: Per-user Zernio credentials - Context

**Gathered:** 2026-12-22
**Status:** Ready for planning

<domain>
## Task Boundary
Every signed-in user has their own Zernio connection. Today one studio-wide key posts every user's videos to the same
social accounts. Direct platform APIs are unchanged.
</domain>

<decisions>
## Implementation Decisions
Source: the owner asked that "each user has their own Zernio" (2026-12-22). D-01 to D-07 are how that is implemented.

- **D-01 Own connection:** each user (editor or admin) saves, checks, replaces and removes their own key and account choices in Account settings.
- **D-02 Secrecy:** AES-256-GCM with the settings key, AAD bound to the user id. The key is write-only: never returned, revealed, logged or audited.
- **D-03 No fallback:** under the `zernio` transport, `ZERNIO_API_KEY` and any stored admin `zernio` credential are never used to publish. No key means a 4xx before any upload.
- **D-04 Schedules:** auto-publish uses the key of the user who owns the schedule's library (`account_workspaces`). No active owner or no key marks the slot failed.
- **D-05 Service identity:** no user id, therefore no key.
- **D-06 Additive:** migration 0010 only adds a table. No existing key is assigned to anyone.
- **D-07 Transport stays studio-wide:** an admin picks direct or zernio. `ZERNIO_API_KEY` in the environment still only selects the default transport, so removing it must follow saving the transport in Admin.
</decisions>
