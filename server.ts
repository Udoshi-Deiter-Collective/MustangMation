import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { registerAdminRoutes, requireSession, sameOriginMutation, sessionUser } from './server/adminAuth';
import { installBodyParsers } from './server/requestLimits';
import { apiErrorHandler } from './server/errorHandler';
import { getLogger } from './server/logger';
import { correlationMiddleware, newCorrelationId, setContextUser } from './server/requestContext';
import { resolveTrustProxy } from './server/trustProxy';
import { getCredential } from './server/adminSettings';
import { getDataDir } from './server/storage';
import { closeSql, getSql } from './server/db/pool';
import { assertSchemaCurrent } from './server/db/migrate';
import { bootstrapStorage } from './server/db/firstStart';
import { StartupRefusal } from './server/db/errors';
import { initAdminSettings, stopAdminSettingsRefresh } from './server/adminSettingsStore';
import { startBackupScheduler, startIdempotencySweep } from './server/backupScheduler';
import { registerWorkspaceRoutes } from './server/workspaceRoutes';
import { registerPipelineRoutes } from './server/pipelineRoutes';
import { detectMediaBinaries } from './server/mediaEngine';
import { formatApiError, hasConfiguredGeminiKey } from './server/pipelineService';
import { handleMcpJsonRpc, type JsonRpcRequest } from './server/mcpServer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function isValidMcpAuth(req: express.Request): boolean {
  const configuredToken = getCredential('mcp');
  if (!configuredToken) return false;
  const authHeader = req.headers.authorization ?? '';
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) return false;
  const provided = authHeader.slice(prefix.length).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(configuredToken);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  const studioOrigin = process.env.STUDIO_ORIGIN ? new URL(process.env.STUDIO_ORIGIN) : undefined;
  const configuredHost = studioOrigin?.host;
  const remoteOrigin = studioOrigin && !['localhost', '127.0.0.1', '[::1]'].includes(studioOrigin.hostname);
  const defaultPassword = !process.env.STUDIO_ADMIN_PASSWORD || process.env.STUDIO_ADMIN_PASSWORD === 'admin';
  const behindDevelopmentGate = process.env.STUDIO_DEV_PROXY_AUTH === 'true' &&
    (process.env.STUDIO_BIND_HOST ?? '127.0.0.1') === '127.0.0.1';
  if (remoteOrigin && (process.env.NODE_ENV !== 'production' ||
      studioOrigin.protocol !== 'https:' || process.env.STUDIO_SECURE_COOKIES !== 'true' ||
      (defaultPassword && !behindDevelopmentGate))) {
    throw new Error('A non-local studio origin requires the production build, HTTPS and secure cookies. A default password also requires the development proxy gate and a loopback backend.');
  }
  // The studio serves plain HTTP, so an HTTPS origin always sits behind a reverse proxy. Without trust proxy every
  // client would share the proxy's address, and 8 bad sign-ins from anyone would lock everyone out.
  if (remoteOrigin && !process.env.STUDIO_TRUST_PROXY?.trim()) {
    throw new Error('A non-local studio origin requires STUDIO_TRUST_PROXY (usually 1) so sign-in limits apply per client.');
  }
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
  app.set('trust proxy', resolveTrustProxy(process.env.STUDIO_TRUST_PROXY));
  app.use(correlationMiddleware);
  app.use((req, _res, next) => {
    setContextUser(sessionUser(req));
    next();
  });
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
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    }
    next();
  });
  app.use(['/api/workspace', '/api/pipeline', '/api/media', '/api/publish'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  }, requireSession, sameOriginMutation);

  installBodyParsers(app);

  registerAdminRoutes(app);
  // Health & runtime capability probe (used by Docker HEALTHCHECK and Studio UI)
  app.get('/api/health', async (_req, res) => {
    const media = await detectMediaBinaries();
    let timer: NodeJS.Timeout | undefined;
    const database = await Promise.race([
      sql`select 1`.then(() => 'ok' as const, () => 'unavailable' as const),
      new Promise<'unavailable'>((resolve) => { timer = setTimeout(() => resolve('unavailable'), 2000); }),
    ]);
    clearTimeout(timer);
    res.status(database === 'ok' ? 200 : 503).json({
      ok: database === 'ok',
      database,
      hasGeminiKey: hasConfiguredGeminiKey(),
      ffmpegAvailable: media.ffmpegAvailable,
      ffprobeAvailable: media.ffprobeAvailable,
      ffmpegVersion: media.ffmpegVersion,
      mcpEndpoint: '/api/mcp',
      mcpAuthProtected: true,
    });
  });

  registerWorkspaceRoutes(app, { dataDir });

  registerPipelineRoutes(app);

  // MODEL CONTEXT PROTOCOL (MCP) Streamable HTTP JSON-RPC 2.0 Endpoint
  app.post('/api/mcp', async (req, res) => {
    let tokenValid: boolean;
    try {
      tokenValid = isValidMcpAuth(req);
    } catch {
      res.status(503).json({ error: 'MCP access settings are unavailable.' });
      return;
    }
    if (!tokenValid) {
      res.status(401).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: invalid or missing MCP Bearer token.' },
      });
      return;
    }

    setContextUser('mcp-bearer');
    const body = req.body as JsonRpcRequest;
    let response: Awaited<ReturnType<typeof handleMcpJsonRpc>>;
    try {
      response = await handleMcpJsonRpc(body);
    } catch (err) {
      const { status, ...errBody } = formatApiError(err);
      res.status(status).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: errBody.error } });
      return;
    }
    if (response === null) {
      res.status(204).end();
      return;
    }
    res.json(response);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use(apiErrorHandler);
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
  const bindHost = process.env.STUDIO_BIND_HOST || '127.0.0.1';
  httpServer.listen(port, bindHost, () => {
    getLogger().info({ port, bindHost }, 'Mustangmation Studio server listening');
  });
  const stopBackups = startBackupScheduler(sql, dataDir);
  const stopSweep = startIdempotencySweep(sql);
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    getLogger().info({ signal }, 'Mustangmation Studio shutting down');
    stopBackups();
    stopSweep();
    stopAdminSettingsRefresh();
    httpServer.close();
    httpServer.closeAllConnections();
    closeSql().catch((err: unknown) => getLogger().error({ err }, 'closing the database pool failed')).finally(() => process.exit(0));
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
    process.stderr.write(`Mustangmation Studio refused to start: ${err.message} (reference ${correlationId})\n`);
  } else {
    getLogger().fatal({ err }, 'Failed to start Mustangmation Studio server');
  }
  process.exit(1);
});
