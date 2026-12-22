import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getLogger, normalizePathForLog } from './logger';

export interface RequestContext {
  correlationId: string;
  user: string | null;
  userId?: string | null;
  role?: string | null;
  tool?: string;
  workspaceId?: string;
  /** Whose publishing connection a background job uses. Separate from userId, which is the acting user. */
  publisherUserId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

// The server always generates the ID; inbound X-Correlation-Id / X-Request-Id are never trusted or echoed.
export function newCorrelationId(): string {
  return randomUUID();
}

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** Runs `fn` with no request context, e.g. a background timer that must not inherit the job or request that armed it. */
export function runOutsideContext<T>(fn: () => T): T {
  return storage.exit(fn);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

export function getCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

export function setContextUser(user: string | null): void {
  const ctx = storage.getStore();
  if (ctx) ctx.user = user;
}

export function setContextPrincipal(p: { userId: string | null; displayName: string; role: string } | null): void {
  const ctx = storage.getStore();
  if (!ctx) return;
  ctx.user = p?.displayName ?? null;
  ctx.userId = p?.userId ?? null;
  ctx.role = p?.role ?? null;
}

export function setContextTool(tool: string): void {
  const ctx = storage.getStore();
  if (ctx) ctx.tool = tool;
}

function completionRoute(req: Request): string {
  const routePath = (req.route as { path?: unknown } | undefined)?.path;
  if (typeof routePath === 'string') return `${req.method} ${req.baseUrl}${routePath}`;
  return `${req.method} ${normalizePathForLog(req.originalUrl)}`;
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ctx: RequestContext = { correlationId: newCorrelationId(), user: null };
  const { correlationId } = ctx;
  res.locals.requestContext = ctx;
  res.locals.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);

  const originalJson = res.json.bind(res);
  res.json = ((body?: unknown) => {
    if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      if ('jsonrpc' in record && record.error && typeof record.error === 'object') {
        const rpcError = record.error as Record<string, unknown>;
        const data = (rpcError.data && typeof rpcError.data === 'object' ? rpcError.data : {}) as Record<string, unknown>;
        return originalJson({ ...record, error: { ...rpcError, data: { ...data, correlationId } } });
      }
      if (!('correlationId' in record)) return originalJson({ ...record, correlationId });
    }
    return originalJson(body);
  }) as Response['json'];

  const started = process.hrtime.bigint();
  res.once('finish', () => {
    const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
    const pathOnly = req.originalUrl.split('?')[0];
    const quiet = !pathOnly.startsWith('/api/') || (req.method === 'GET' && pathOnly === '/api/health');
    const status = res.statusCode;
    const level = quiet ? 'debug' : status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    getLogger()[level](
      {
        correlationId,
        route: completionRoute(req),
        status,
        durationMs,
        user: ctx.user,
        userId: ctx.userId ?? null,
        ...(ctx.tool ? { tool: ctx.tool } : {}),
      },
      'request completed',
    );
  });

  runWithContext(ctx, () => next());
}

// body-parser resumes the chain from IncomingMessage stream callbacks whose async context predates our
// middleware, so the ALS store is lost after body parsing; re-entering restores it for route handlers.
export function rebindRequestContext(_req: Request, res: Response, next: NextFunction): void {
  const ctx = res.locals.requestContext as RequestContext | undefined;
  if (ctx) runWithContext(ctx, () => next());
  else next();
}
