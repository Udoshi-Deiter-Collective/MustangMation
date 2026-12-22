# 261222-nlk: Per-user Zernio credentials (summary)

**Status:** built and verified on `feature/per-user-zernio`; not pushed, merged or deployed.
**Commits:** 6ff2b20 (feature), 3e34503 (stale browser tests), 5f74882 (review fixes)

- Each user saves their own Zernio key and account choices in Account → Zernio (`server/userZernio.ts`, `server/auth/zernioAccountRoutes.ts`, migration `0010`).
- Keys use the existing AES-256-GCM settings key with AAD `user-zernio:<userId>`. Rotation, restore and the production startup check cover them.
- Publishing never falls back to `ZERNIO_API_KEY` or a stored admin credential. The variable only makes `zernio` the default transport while none is saved.
- Auto-publish uses the library owner's connection; without one the slot is marked failed. Platforms that had to be skipped are named on the slot.
- Zernio 401 is returned as 400, because the browser treats 401 as an ended session.

**Deploying:** needs `--migrate`, then the cutover in HANDOFF.md. The previous release cannot start once 0010 is recorded (including `deploy.sh`'s automatic rollback) until its `schema_migrations` row is removed; steps are in HANDOFF.md.

**Known limit:** two users can enter the same Zernio key; nothing detects it.
