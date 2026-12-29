import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type RequestHandler } from 'express';
import { registerAdminRoutes, sameOriginMutation } from './adminAuth';
import { registerAccountRoutes } from './auth/accountRoutes';
import { registerZernioAccountRoutes } from './auth/zernioAccountRoutes';
import { registerAdminUserRoutes } from './auth/adminUserRoutes';
import { getPrincipal, setPrincipal } from './auth/context';
import { devLoginInfo } from './auth/devSeed';
import { resolveMcpBearer } from './auth/mcpAuth';
import { registerAuthRoutes } from './auth/authRoutes';
import { oidcPublicInfo } from './auth/oidc';
import { registerOidcRoutes } from './auth/oidcRoutes';
import { enforceRoutePolicy } from './auth/routePolicy';
import { authenticate, requireRole } from './auth/sessionMiddleware';
import type { Sql } from './db/pool';
import { withAccountWorkspace } from './db/accountWorkspaces';
import { apiErrorHandler } from './errorHandler';
import { handleMcpJsonRpc, type JsonRpcRequest } from './mcpServer';
import { detectMediaBinaries } from './mediaEngine';
import { formatApiError, hasConfiguredGeminiKey } from './pipelineService';
import { registerPipelineRoutes } from './pipelineRoutes';
import { registerJobRoutes } from './jobs/routes';
import { registerMediaQaRoutes } from './mediaQaRoutes';
import { registerCitationRoutes } from './citationRoutes';
import { registerProvenanceRoutes } from './provenance/routes';
import { registerCampaignRoutes } from './campaign/routes';
import { registerCalendarRoutes } from './calendar/routes';
import { installBodyParsers } from './requestLimits';
import { registerTopicImportRoutes } from './topicImportRoutes';
import { registerVisualStyleRoutes } from './visualStyles';
import { registerWorkspaceRoutes } from './workspaceRoutes';

/**
 * The studio's Express application. Case-sensitive routing must be on before the first app.use(): Express creates its
 * router lazily and captures the setting then. With it off, `/API/workspace/export` reached the lowercase handler
 * while every `/api` mount and the route policy were bypassed (CR-A01/CR-B01).
 */
export function createStudioApp(): Express {
  const app = express();
  app.set('case sensitive routing', true);
  app.disable('x-powered-by');
  return app;
}

interface LazyRouter {
  _router?: { caseSensitive?: boolean };
}

function assertCaseSensitiveRouting(app: Express): void {
  const router = (app as unknown as LazyRouter)._router;
  if (!app.enabled('case sensitive routing') || (router && router.caseSensitive !== true)) {
    throw new Error('installApi needs an app from createStudioApp(): case-sensitive routing must be on before the first middleware.');
  }
}

const ACCOUNT_SCOPED_PATH = /^\/(workspace|pipeline|media|publish|jobs|topics|schedule|calendar|styles)(?:\/|$)/;

/**
 * Mounted on /api. Library-scoped routes run in the signed-in account's workspace. Jobs and provenance (/jobs,
 * /topics/:id/provenance and approvals) are per account too; admins included, an account sees only its own library and
 * its own jobs. The service principal (the shared MCP token) keeps the original library.
 */
export function accountWorkspaceScope(sql: Sql): RequestHandler {
  return (req, res, next) => {
    const principal = getPrincipal(res);
    if (principal?.kind !== 'user' || !ACCOUNT_SCOPED_PATH.test(req.path)) {
      next();
      return;
    }
    void withAccountWorkspace(sql, principal, next).catch(next);
  };
}

const CANONICAL_API_PREFIX = /^\/api(?:\/|$)/;
const ANY_API_PREFIX = /^\/+api(?:\/|$)/i;

/**
 * The complete /api stack in order, shared by server.ts and the route-policy coverage test.
 *
 * Authentication and the route policy run before body parsing so an unauthenticated upload is refused before
 * it is buffered. The CSRF guard follows (everything except the bearer-only /api/mcp), then parsers, then routes.
 */
export function installApi(app: Express, opts: { dataDir: string; sql: Sql }): void {
  const { sql, dataDir } = opts;
  assertCaseSensitiveRouting(app);
  // `/API/...`, `/Api/...` or `//api/...` match no /api mount once routing is case-sensitive; answer them as unknown API
  // routes here instead of letting them fall through to the SPA.
  app.use((req, res, next) => {
    if (!CANONICAL_API_PREFIX.test(req.path) && ANY_API_PREFIX.test(req.path)) {
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(404).json({ error: 'Unknown API route.' });
      return;
    }
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  app.use('/api', authenticate);
  app.use(enforceRoutePolicy({ requireRole }));
  // /api/mcp authenticates with a bearer token and never reads cookies, so the cookie CSRF guard does not apply.
  app.use('/api', (req, res, next) => (req.path === '/mcp' ? next() : sameOriginMutation(req, res, next)));
  // /api/mcp is public in the policy because it carries its own bearer token; check that token here, before the body
  // parsers, so an anonymous client cannot make the server buffer and parse a large JSON body (IN-B02).
  app.post('/api/mcp', async (req, res, next) => {
    let auth: Awaited<ReturnType<typeof resolveMcpBearer>>;
    try {
      auth = await resolveMcpBearer(req.get('authorization'));
    } catch (err) {
      next(err);
      return;
    }
    if (!auth.ok && auth.status === 503) {
      res.status(503).json({ error: 'MCP access settings are unavailable.' });
      return;
    }
    if (!auth.ok) {
      res.status(401).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: invalid or missing MCP Bearer token.' },
      });
      return;
    }
    setPrincipal(res, auth.principal);
    next();
  });
  installBodyParsers(app);
  app.use('/api', accountWorkspaceScope(sql));

  registerAuthRoutes(app, {
    oidc: oidcPublicInfo,
    usesDefaultLogin: () => devLoginInfo().usesDefaultLogin,
    devLoginEmail: () => devLoginInfo().email,
  });
  registerOidcRoutes(app);
  registerAccountRoutes(app);
  registerZernioAccountRoutes(app);
  registerVisualStyleRoutes(app, sql);
  registerAdminUserRoutes(app);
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
  registerTopicImportRoutes(app);
  registerPipelineRoutes(app);
  registerProvenanceRoutes(app, { sql, dataDir });
  registerCitationRoutes(app, { sql });
  registerMediaQaRoutes(app, { sql, dataDir });
  registerJobRoutes(app, { sql, dataDir });
  registerCalendarRoutes(app, sql);
  registerCampaignRoutes(app, sql);

  const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
  const allowedDocs = new Set([
    'Mustangmation_New_User_Onboarding_Guide.pdf',
    'Mustangmation_Admin_Credentials_HOWTO_Guide.pdf',
    'Mustangmation_Zero_API_MCP_Authoring_Guide.pdf',
  ]);
  app.get('/api/docs/:filename', (req, res) => {
    const { filename } = req.params;
    if (!allowedDocs.has(filename)) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const filePath = path.join(docsDir, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.sendFile(filePath);
  });

  // MODEL CONTEXT PROTOCOL (MCP) Streamable HTTP JSON-RPC 2.0 Endpoint
  app.post('/api/mcp', async (req, res) => {
    // Set by the bearer guard above, which runs before the body parsers.
    const identity = getPrincipal(res);
    if (!identity) {
      res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: invalid or missing MCP Bearer token.' } });
      return;
    }
    const body = req.body as JsonRpcRequest;
    let response: Awaited<ReturnType<typeof handleMcpJsonRpc>>;
    try {
      response = await handleMcpJsonRpc(body, { identity });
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
}
