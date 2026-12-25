import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { getLogger } from './server/logger';
import { correlationMiddleware, newCorrelationId } from './server/requestContext';
import { resolveTrustProxy } from './server/trustProxy';
import { getDataDir } from './server/storage';
import { PRODUCTION_CSP } from './server/securityHeaders';
import { closeSql, getSql } from './server/db/pool';
import { assertSchemaCurrent } from './server/db/migrate';
import { bootstrapStorage } from './server/db/firstStart';
import { StartupRefusal } from './server/db/errors';
import { initAdminSettings, stopAdminSettingsRefresh } from './server/adminSettingsStore';
import { assertSettingsKeyForStartup, getCredential } from './server/adminSettings';
import { assertUserZernioKeysReadable } from './server/userZernio';
import { startBackupScheduler, startIdempotencySweep } from './server/backupScheduler';
import { startTelemetryCollector } from './server/analytics/telemetryCollector';
import { startAutoPublishScheduler } from './server/calendar/autoPublishScheduler';
import { startCalendarSyncScheduler } from './server/calendar/syncService';
import { startRetentionScheduler } from './server/retention';
import { createStudioApp, installApi } from './server/registerRoutes';
import { assertDevLoginNotExposed, assertNoProviderEndpointOverride, assertProductionAccountStartup, startupWarnings } from './server/auth/startupGuards';
import { devLoginInfo, seedDevAdmin } from './server/auth/devSeed';
import { oidcEnvState } from './server/auth/oidc';
import { purgeEndedSessions } from './server/auth/sessions';
import { logSwallowedError } from './server/logger';
import { jobConfig } from './server/jobs/config';
import { createJobHandlers } from './server/jobs/handlers';
import { recoverJobs } from './server/jobs/recovery';
import { createJobRuntime, setCurrentJobRuntime } from './server/jobs/runtime';
import { assertDataDirWritable } from './server/dataDirCheck';
import { ensureRenderTempDir } from './server/remotion/tempDir';
import { adoptLegacyArtifacts } from './server/provenance/adoption';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function createApp() {
  const app = createStudioApp();
  const studioOrigin = process.env.STUDIO_ORIGIN ? new URL(process.env.STUDIO_ORIGIN) : undefined;
  const configuredHost = studioOrigin?.host;
  const remoteOrigin = studioOrigin && !['localhost', '127.0.0.1', '[::1]'].includes(studioOrigin.hostname);
  if (remoteOrigin && (process.env.NODE_ENV !== 'production' ||
      studioOrigin.protocol !== 'https:' || process.env.STUDIO_SECURE_COOKIES !== 'true')) {
    throw new Error('A non-local studio origin requires the production build, HTTPS and secure cookies.');
  }
  // The studio serves plain HTTP, so an HTTPS origin always sits behind a reverse proxy. Without trust proxy every
  // client would share the proxy's address, and 8 bad sign-ins from anyone would lock everyone out.
  if (remoteOrigin && !process.env.STUDIO_TRUST_PROXY?.trim()) {
    throw new Error('A non-local studio origin requires STUDIO_TRUST_PROXY (usually 1) so sign-in limits apply per client.');
  }
  assertNoProviderEndpointOverride();
  assertDataDirWritable(getDataDir());
  // Runtime never applies DDL: refuse to serve unless the schema is current, then seed/migrate before listening.
  let sql: ReturnType<typeof getSql>;
  try {
    sql = getSql();
  } catch (err) {
    throw new StartupRefusal(err instanceof Error ? err.message : 'DATABASE_URL is not set.');
  }
  await assertSchemaCurrent(sql);
  const dataDir = getDataDir();
  await bootstrapStorage(sql, { dataDir });
  await initAdminSettings(sql);
  assertSettingsKeyForStartup();
  await assertUserZernioKeysReadable();
  const bindHost = process.env.STUDIO_BIND_HOST || '127.0.0.1';
  if (process.env.NODE_ENV !== 'production') await seedDevAdmin(sql);
  assertDevLoginNotExposed({ bindHost, usesDefaultLogin: devLoginInfo().usesDefaultLogin });
  await assertProductionAccountStartup(sql, { oidcState: oidcEnvState() });
  for (const warning of startupWarnings({ legacyMcpTokenConfigured: Boolean(getCredential('mcp')) })) getLogger().warn(warning);
  app.set('trust proxy', resolveTrustProxy(process.env.STUDIO_TRUST_PROXY));
  app.use(correlationMiddleware);
  app.use((req, res, next) => {
    const host = req.get('host');
    if (host !== configuredHost && (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host))) {
      res.status(400).send('Unrecognized studio host.');
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Content-Security-Policy', PRODUCTION_CSP);
    }
    next();
  });
  const jobs = jobConfig();
  // Before the worker starts: whatever writes to os.tmpdir() from here on uses the data volume.
  const tempDir = ensureRenderTempDir(dataDir);
  getLogger().info({ renderEngine: jobs.renderEngine, tempDir }, 'render engine selected');
  // Adoption failure must never block boot; it retries on the next start.
  await adoptLegacyArtifacts(sql, { dataDir }).catch((err: unknown) => logSwallowedError(err, 'legacy artifact adoption failed; it will retry on the next start'));
  const handlers = createJobHandlers({ sql, dataDir });
  const runtime = jobs.workerEnabled ? createJobRuntime({ sql, handlers, config: jobs, dataDir }) : null;
  if (runtime) {
    await recoverJobs(sql, handlers, { leaseSeconds: jobs.leaseSeconds, maxRecoveries: jobs.maxRecoveries });
    setCurrentJobRuntime(runtime);
  }
  installApi(app, { dataDir, sql });
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: studioOrigin ? [studioOrigin.hostname] : [],
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  httpServer.listen(port, bindHost, () => {
    getLogger().info({ port, bindHost }, 'MustangMation Studio server listening');
  });
  runtime?.start();
  getLogger().info({ workerEnabled: jobs.workerEnabled, concurrency: jobs.concurrency, instanceId: runtime?.instanceId ?? null }, 'job runtime started');
  const stopBackups = startBackupScheduler(sql, dataDir);
  const stopSweep = startIdempotencySweep(sql);
  // Worker instances own maintenance; API-only instances never purge or auto-publish.
  const stopRetention = jobs.workerEnabled ? startRetentionScheduler(sql, dataDir, jobs.retention) : () => {};
  const stopAutoPublish = jobs.workerEnabled ? startAutoPublishScheduler(sql, dataDir) : () => {};
  const stopTelemetry = jobs.workerEnabled ? startTelemetryCollector(sql) : () => {};
  const stopCalendarSync = jobs.workerEnabled ? startCalendarSyncScheduler(sql) : () => {};
  // Ended sessions are kept for the audit trail for a while, then removed so the table does not grow forever.
  const sessionPurge = setInterval(() => {
    purgeEndedSessions(sql).catch((err: unknown) => logSwallowedError(err, 'purging ended sessions failed'));
  }, 60 * 60 * 1000);
  sessionPurge.unref();
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    getLogger().info({ signal }, 'MustangMation Studio shutting down');
    stopBackups();
    stopRetention();
    stopAutoPublish();
    stopTelemetry();
    stopCalendarSync();
    stopSweep();
    clearInterval(sessionPurge);
    stopAdminSettingsRefresh();
    httpServer.close();
    httpServer.closeAllConnections();
    // Drain the worker (releasing leases by the restart rules) before the pool closes.
    Promise.resolve(runtime?.stop(jobs.shutdownGraceMs))
      .catch((err: unknown) => getLogger().error({ err }, 'stopping the job runtime failed'))
      .then(() => closeSql())
      .catch((err: unknown) => getLogger().error({ err }, 'closing the database pool failed'))
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Last line of defence (SEC-02-01): Express 4 does not catch rejected promises from async middleware, and Node's
// default for an unhandled rejection is to exit, which takes the studio down for every editor. Log it and keep serving.
process.on('unhandledRejection', (reason) => {
  getLogger().error({ err: reason }, 'unhandled promise rejection; the studio keeps serving');
});

createApp().catch((err) => {
  if (err instanceof StartupRefusal) {
    const correlationId = typeof err.details.correlationId === 'string' ? err.details.correlationId : newCorrelationId();
    getLogger().fatal({ refusal: err.message, details: err.details, correlationId }, 'studio refused to start');
    process.stderr.write(`MustangMation Studio refused to start: ${err.message} (reference ${correlationId})\n`);
  } else {
    getLogger().fatal({ err }, 'Failed to start MustangMation Studio server');
  }
  process.exit(1);
});
