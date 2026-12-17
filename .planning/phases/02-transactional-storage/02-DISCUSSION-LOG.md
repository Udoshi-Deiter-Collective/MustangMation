# Phase 2: Transactional Storage - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md; this log preserves the alternatives considered.

**Date:** 2026-12-17
**Phase:** 2-transactional-storage
**Areas discussed:** Database engine, Concurrent-edit behavior, Cutover & rollback, Shared vs per-editor view state

---

## Database engine

| Option | Description | Selected |
|--------|-------------|----------|
| PostgreSQL | Matches the stack; row locks and SKIP LOCKED; reusable for Phase 4 jobs; multiple instances | ✓ |
| SQLite | One file in the volume; single writer; one instance; Phase 4 needs a separate queue | |

| Prod location | Description | Selected |
|--------|-------------|----------|
| Host PG on kylo-ren | Dedicated DB and least-privilege role on the existing host PG | ✓ |
| Compose container | Enable the postgres:16 compose service with a named volume | |
| Both, by config | `DATABASE_URL`: container for self-hosters, host PG in prod | |

| Tests | Description | Selected |
|--------|-------------|----------|
| Real PG everywhere | CI service container plus a local scratch DB; concurrency tests need the real engine | ✓ |
| In-memory fakes for unit tests | Faster, but two code paths to keep in sync | |

**User's choice:** PostgreSQL on host PG (kylo-ren), real PG in all tests.

---

## Concurrent-edit behavior

| Same item, concurrent | Description | Selected |
|--------|-------------|----------|
| Merge fields, flag clashes | Different fields merge; a same-field clash keeps the loser's value as a draft | ✓ |
| Item-level notice | Any concurrent change to the item triggers a notice | |
| Last write wins | Silent overwrite (violates DATA-03) | |

| Different items | Description | Selected |
|--------|-------------|----------|
| Always succeed | Independent saves, no notice | ✓ |
| Succeed, plus a heads-up | "X also edited Topic 014" notice | |

| Freshness | Description | Selected |
|--------|-------------|----------|
| Background refresh | ~10–15 s poll while visible, plus on focus | ✓ |
| Only on reload | Changes appear after reload or own save | |
| Realtime push | SSE or websockets | |

| MCP writes | Description | Selected |
|--------|-------------|----------|
| Same rules | Same transactional path; a clash returns an error with correlationId, then re-read and retry | ✓ |
| Humans win | An agent write that clashes with a human is rejected outright | |

---

## Cutover & rollback

| Cutover | Description | Selected |
|--------|-------------|----------|
| One-way, archive original | Single-transaction import; rename to `workspace.migrated-<ts>.json` | ✓ |
| Dual-write for a while | Keep writing workspace.json as a shadow for one release | |

| Backups | Description | Selected |
|--------|-------------|----------|
| Scheduled export + host PG backups | Periodic JSON export to backups/ with existing retention | ✓ |
| Host PG backups only | Drop backups/; restoring needs a DBA step | |

| Bad source | Description | Selected |
|--------|-------------|----------|
| Refuse to start, explain | Log the failure and list backups; the operator names one explicitly | ✓ |
| Auto-use newest valid backup | Automatic fallback with a warning | |

| Partial fail | Description | Selected |
|--------|-------------|----------|
| All-or-nothing | Roll back, refuse to start, name the failing record | ✓ |
| Import what's valid, report the rest | Quarantine file; the studio starts with gaps | |

---

## Shared vs per-editor view state

| View state | Description | Selected |
|--------|-------------|----------|
| Per browser now, per user later | localStorage now; per-user preference in Phase 3 | ✓ |
| Per browser, permanently | Never stored server-side | |
| Shared, as today | Editors pull each other around | |

| Import | Description | Selected |
|--------|-------------|----------|
| Replace all, with a safety net | Confirm, pre-import snapshot, single transaction | ✓ |
| Merge by ID | Upsert by ID; not a clean round-trip | |

---

## Claude's Discretion

- Query layer and migration tooling
- Schema shape (normalized vs jsonb, per-item versions, merge granularity)
- Idempotency-key design
- Poll interval and change-feed mechanism
- Moving admin settings and credentials into the DB (keep AES-256-GCM and key handling)
- The browser's local draft cache, which must never overwrite newer server data
- Connection pooling and per-request transactions

## Deferred Ideas

- Realtime push (SSE or websockets)
- Presence indicator ("X is editing")
- Per-user view state and admin-only Import (Phase 3)
