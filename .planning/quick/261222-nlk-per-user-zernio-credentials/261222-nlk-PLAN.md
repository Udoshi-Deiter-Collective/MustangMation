---
phase: quick-261222-nlk
plan: 01
type: tdd
autonomous: true
requirements: [ZERNIO-PER-USER]
must_haves:
  truths:
    - "Two users with different keys publish with their own Bearer key and account ids only"
    - "A user without a key gets a 4xx and no request leaves the server, even when ZERNIO_API_KEY or a stored admin zernio credential exists"
    - "platformReadiness under zernio is per user and true only for a platform with a usable connected account"
    - "An auto-publish slot uses its library owner's key; no key or a disabled owner marks it failed"
    - "The key never appears in a response, log line or audit row"
    - "Settings-key rotation and backup restore cover the per-user keys"
    - "Direct transport behaviour is unchanged"
  artifacts:
    - path: server/db/migrations/0010_user_zernio_connections.sql
    - path: server/userZernio.ts
    - path: server/auth/zernioAccountRoutes.ts
    - path: server/userZernio.test.ts
    - path: src/components/AccountZernioSection.tsx
  key_links:
    - from: server/publishers/index.ts
      to: server/userZernio.ts
      via: connection resolved from the request context's publisher or signed-in user
    - from: server/calendar/autoPublishScheduler.ts
      to: studio.account_workspaces
      via: library owner lookup
    - from: server/adminSettingsStore.ts
      to: studio.user_zernio_connections
      via: rotateStoredCredentials
---

<task id="1" type="tdd">
<files>server/db/migrations/0010_user_zernio_connections.sql, server/userZernio.ts, server/publishers/*, server/requestContext.ts, server/calendar/autoPublishScheduler.ts, server/adminSettings*.ts, server/backup/backupArchive.ts, scripts/settings-rotate-key.ts, tests</files>
<action>Store, resolve and use per-user connections. Remove the shared zernio credential from the credential list, connectivity checks and publishing config. Extend key rotation and restore.</action>
<verify>npm run lint; tsx --test on the touched test files</verify>
<done>Isolation, no-fallback, scheduler and rotation tests pass</done>
</task>

<task id="2" type="tdd">
<files>server/auth/zernioAccountRoutes.ts, server/auth/routePolicy.ts, server/registerRoutes.ts, server/adminAuth.ts, server/calendar/routes.ts, src/types/*, tests</files>
<action>GET/DELETE /api/account/zernio, PUT .../key, POST .../refresh, PUT .../accounts. Settings responses carry the caller's own readiness.</action>
<verify>route policy coverage and account route tests</verify>
<done>Editors manage only their own connection; the key is never returned</done>
</task>

<task id="3">
<files>src/components/AccountZernioSection.tsx, src/components/AccountSettings.tsx, src/components/AdminZernioTransportCard.tsx, src/components/AdminPanel.tsx, src/App.tsx, readiness hints, HANDOFF.md, .env.example</files>
<action>Account settings section; the Admin card becomes transport choice only; document the cutover.</action>
<verify>npm run lint, npm test, npm run build, npm run test:render</verify>
<done>All gates green</done>
</task>
