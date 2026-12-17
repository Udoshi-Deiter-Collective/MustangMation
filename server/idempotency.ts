import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  IDEMPOTENCY_KEY_RE, beginIdempotent, completeIdempotent, extendIdempotentLock, hashRequest, idempotencySettings,
  releaseIdempotent, type BeginResult, type IdempotencyLease, type IdempotencyRef, type IdempotencySettings,
} from './db/idempotency';
import { toStorageError } from './db/errors';
import { getSql } from './db/pool';
import { getLogger, logSwallowedError } from './logger';
import { runWithSpendTracking, type SpendState } from './idempotencySpend';
import { formatApiError } from './pipelineService';
import { getRequestContext } from './requestContext';

export class IdempotencyInProgressError extends Error {
  readonly statusCode = 409;
  readonly code = 'IDEMPOTENCY_IN_PROGRESS';
  readonly retryable = true;
  constructor() {
    super('This request is still being processed. Retry shortly with the same Idempotency-Key.');
    this.name = 'IdempotencyInProgressError';
  }
}

export class IdempotencyKeyReusedError extends Error {
  readonly statusCode = 422;
  readonly code = 'IDEMPOTENCY_KEY_REUSED';
  constructor() {
    super('This Idempotency-Key was already used for a different request.');
    this.name = 'IdempotencyKeyReusedError';
  }
}

export class IdempotencyResultUnavailableError extends Error {
  readonly statusCode = 409;
  readonly code = 'IDEMPOTENCY_RESULT_UNAVAILABLE';
  constructor() {
    super('This request already completed, but its result is too large to replay. Reload to see it.');
    this.name = 'IdempotencyResultUnavailableError';
  }
}

export class IdempotencyKeyInvalidError extends Error {
  readonly statusCode = 400;
  readonly code = 'IDEMPOTENCY_KEY_INVALID';
  constructor() {
    super('The Idempotency-Key header must be 8–128 letters, digits, dot, underscore, colon or dash.');
    this.name = 'IdempotencyKeyInvalidError';
  }
}

function malformedKeyError(): Error {
  return new IdempotencyKeyInvalidError();
}

export interface IdempotentOptions {
  compact?: (body: unknown, req: Request) => unknown;
  expand?: (stored: unknown, req: Request) => Promise<unknown> | unknown;
  settings?: Partial<IdempotencySettings> & { heartbeatMs?: number };
}

function resolveSettings(over: IdempotentOptions['settings']): IdempotencySettings & { heartbeatMs: number } {
  const base = { ...idempotencySettings(), ...over };
  const heartbeatMs = over?.heartbeatMs ?? Math.max(1000, Math.floor((base.lockSeconds * 1000) / 3));
  return { ttlHours: base.ttlHours, lockSeconds: base.lockSeconds, maxStoredBytes: base.maxStoredBytes, heartbeatMs };
}

// The lock only lapses for a crashed process: a live handler keeps pushing locked_until forward.
// Scoped per account id (SEC-04): one user can never replay another user's stored response.
// The built-in Service identity has no id and scopes as 'Service'.
function idempotencyOwner(): string {
  const ctx = getRequestContext();
  return ctx?.userId ?? ctx?.user ?? 'anonymous';
}

function startHeartbeat(lease: IdempotencyLease, settings: IdempotencySettings & { heartbeatMs: number }, scope: string): () => void {
  const timer = setInterval(() => {
    extendIdempotentLock(getSql(), lease, settings).then((owned) => {
      if (!owned) getLogger().warn({ scope }, 'idempotency heartbeat found the key taken over or settled');
    }).catch((err: unknown) => logSwallowedError(err, 'idempotency heartbeat failed', { scope }));
  }, settings.heartbeatMs);
  timer.unref();
  return () => clearInterval(timer);
}

function errorFor(result: BeginResult): Error | null {
  switch (result.state) {
    case 'in_progress': return new IdempotencyInProgressError();
    case 'mismatch': return new IdempotencyKeyReusedError();
    case 'replay_unavailable': return new IdempotencyResultUnavailableError();
    default: return null;
  }
}

// One serializer for every error body (error, code, retryable, correlationId), and its warn log.
function sendError(res: Response, err: Error): void {
  const { status, ...body } = formatApiError(err);
  res.status(status).json(body);
}

const BOOKKEEPING_WAITS_MS = [100, 400, 1600];

/** A lost completion would let the work run (and be paid for) again once the lock lapses, so it is retried briefly. */
async function withBookkeepingRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= BOOKKEEPING_WAITS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, BOOKKEEPING_WAITS_MS[attempt]));
    }
  }
}

function isTransient(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/**
 * Express 4 does not catch a rejected promise from async middleware, and Node exits on an unhandled rejection, so
 * nothing thrown in here may escape (SEC-02-01): it becomes an error response or next(err), never a crash.
 */
export function idempotent(scopeName: string, options: IdempotentOptions = {}): RequestHandler {
  const handle = idempotentHandler(scopeName, options);
  return (req, res, next) => {
    handle(req, res, next).catch((err: unknown) => {
      if (res.headersSent) {
        logSwallowedError(err, 'idempotency middleware failed after the response started', { scope: scopeName });
        return;
      }
      next(err);
    });
  };
}

function idempotentHandler(scopeName: string, options: IdempotentOptions): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  return async (req, res, next) => {
    const key = req.get('Idempotency-Key');
    if (key === undefined) {
      next();
      return;
    }
    if (!IDEMPOTENCY_KEY_RE.test(key)) {
      sendError(res, malformedKeyError());
      return;
    }
    let settings: IdempotencySettings & { heartbeatMs: number };
    let ref: IdempotencyRef;
    try {
      settings = resolveSettings(options.settings);
      ref = {
        scope: `${scopeName}|${idempotencyOwner()}`,
        key,
        requestHash: hashRequest(req.method, req.originalUrl, req.body),
      };
    } catch (err) {
      // Typically JsonTooDeepError (400) from hashing a hostile body; anything else becomes a generic 500.
      sendError(res, err instanceof Error ? err : new Error('The request could not be fingerprinted.'));
      return;
    }
    let result: BeginResult;
    try {
      result = await beginIdempotent(getSql(), ref, settings);
    } catch (err) {
      next(toStorageError(err));
      return;
    }
    if (result.state === 'replay') {
      try {
        // compact/expand only ever apply to successful bodies; a stored error replays exactly as it was sent.
        const body = options.expand && result.status < 300 ? await options.expand(result.body, req) : result.body;
        res.status(result.status).set('Idempotent-Replayed', 'true').json(body);
      } catch (err) {
        next(err);
      }
      return;
    }
    const failure = errorFor(result);
    if (failure || result.state !== 'new') {
      sendError(res, failure ?? new IdempotencyInProgressError());
      return;
    }
    const lease: IdempotencyLease = { ...ref, owner: result.owner };

    const stopHeartbeat = startHeartbeat(lease, settings, scopeName);
    let settled = false;
    let jsonHandled = false;
    const spend: SpendState = { spent: false };

    // The key's lifetime follows the handler, never the socket. When the client or a proxy drops the connection,
    // Node emits 'close' while the handler is still awaiting the provider; releasing the key then would let a
    // same-key retry pay (or publish) a second time. So the heartbeat keeps running until the handler produces its
    // outcome, and that outcome is stored whether or not anyone is still listening.
    const settle = async (outcome: { status: number; body: unknown } | null): Promise<void> => {
      if (settled) return;
      settled = true;
      stopHeartbeat();
      try {
        // After a paid step (markIdempotencySpent) every outcome is stored, failures included: see idempotencySpend.ts.
        if (outcome && (!isTransient(outcome.status) || spend.spent)) {
          const stored = options.compact && outcome.status < 300 ? options.compact(outcome.body, req) : outcome.body;
          const owned = await withBookkeepingRetry(() => completeIdempotent(getSql(), lease, outcome.status, stored, settings));
          if (!owned) getLogger().warn({ scope: scopeName }, 'idempotency result not stored: the key was taken over');
        } else {
          await withBookkeepingRetry(() => releaseIdempotent(getSql(), lease));
        }
      } catch (err) {
        logSwallowedError(err, 'idempotency bookkeeping failed', { scope: scopeName });
      }
    };

    const originalJson = res.json.bind(res);
    // The outcome is stored before the response is sent, so a client that sees the response can always replay it.
    res.json = ((body?: unknown) => {
      if (jsonHandled) return originalJson(body);
      jsonHandled = true;
      // A failure after the spend is final for this key (a retry replays it), so it must not invite a same-key retry.
      const sent = spend.spent && isTransient(res.statusCode) ? notRetryable(body) : body;
      const outcome = { status: res.statusCode, body: sent };
      void settle(outcome).finally(() => {
        try {
          originalJson(sent);
        } catch (err) {
          logSwallowedError(err, 'idempotent response could not be sent', { scope: scopeName });
        }
      });
      return res;
    }) as Response['json'];

    // Responses that are not JSON (or a handler that ends without a body) carry nothing to replay: release the key
    // once the handler has ended the response.
    const originalEnd = res.end.bind(res) as (...args: unknown[]) => Response;
    res.end = ((...args: unknown[]) => {
      const out = originalEnd(...args);
      if (!jsonHandled) void settle(null);
      return out;
    }) as Response['end'];

    res.once('close', () => {
      if (!settled && !res.writableFinished) {
        getLogger().info({ scope: scopeName }, 'client disconnected; the request keeps running and its result is kept for a same-key retry');
      }
    });
    runWithSpendTracking(spend, () => next());
  };
}

function notRetryable(body: unknown): unknown {
  return body && typeof body === 'object' && !Array.isArray(body) ? { ...(body as Record<string, unknown>), retryable: false } : body;
}

interface StoredToolError {
  __error: { statusCode: number; message: string; code?: string; retryable?: boolean };
}

const SPENT_FAILURE_MESSAGE = 'The paid step finished, but its result could not be saved. Details are in the server log.';

function isStoredToolError(body: unknown): body is StoredToolError {
  return typeof body === 'object' && body !== null && '__error' in body;
}

function isEditConflict(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'EDIT_CONFLICT';
}

/**
 * MCP counterpart of idempotent(). What is stored under the key:
 * - a successful result (unless `store` says it is a soft failure and no paid step ran);
 * - a non-transient error, except EDIT_CONFLICT, which is released so the agent can re-read and retry the same call;
 * - after markIdempotencySpent(), any failure (see idempotencySpend.ts), so a retry never pays twice.
 * Transient failures before the paid step release the key.
 */
export async function runIdempotentTool<T>(
  scopeName: string,
  key: unknown,
  args: unknown,
  fn: () => Promise<T>,
  options: Pick<IdempotentOptions, 'settings'> & { store?: (value: T) => boolean } = {},
): Promise<T> {
  if (key === undefined) return fn();
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY_RE.test(key)) throw malformedKeyError();
  const settings = resolveSettings(options.settings);
  const { idempotencyKey: _ignored, ...rest } = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const ref: IdempotencyRef = {
    scope: `${scopeName}|${idempotencyOwner()}`,
    key,
    requestHash: hashRequest('MCP', scopeName, rest),
  };
  const result = await beginIdempotent(getSql(), ref, settings);
  if (result.state === 'replay') {
    if (isStoredToolError(result.body)) {
      const { statusCode, message, code, retryable } = result.body.__error;
      throw Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}), ...(retryable === false ? { retryable } : {}) });
    }
    return result.body as T;
  }
  const failure = errorFor(result);
  if (failure || result.state !== 'new') throw failure ?? new IdempotencyInProgressError();
  const lease: IdempotencyLease = { ...ref, owner: result.owner };

  const stopHeartbeat = startHeartbeat(lease, settings, scopeName);
  const bookkeeping = (work: () => Promise<unknown>): Promise<void> =>
    withBookkeepingRetry(work).then(() => undefined, (storeErr: unknown) =>
      logSwallowedError(storeErr, 'idempotency bookkeeping failed', { scope: scopeName }));
  const spend: SpendState = { spent: false };
  const running = runWithSpendTracking(spend, () => fn());
  try {
    const value = await running;
    stopHeartbeat();
    if (options.store && !options.store(value) && !spend.spent) {
      await bookkeeping(() => releaseIdempotent(getSql(), lease));
    } else {
      await bookkeeping(() => completeIdempotent(getSql(), lease, 200, value, settings));
    }
    return value;
  } catch (err) {
    stopHeartbeat();
    const e = err as { statusCode?: unknown; message?: unknown; code?: unknown };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 0;
    if (isEditConflict(err)) {
      // The workspace moved under the tool; the agent is told to re-read and call again, so the key must be free.
      await bookkeeping(() => releaseIdempotent(getSql(), lease));
    } else if (status >= 400 && !isTransient(status)) {
      const stored: StoredToolError = {
        __error: { statusCode: status, message: String(e.message ?? ''), ...(typeof e.code === 'string' ? { code: e.code } : {}) },
      };
      await bookkeeping(() => completeIdempotent(getSql(), lease, status, stored, settings));
    } else if (spend.spent) {
      // Paid work already happened: keep the key and store the failure so a same-key retry cannot pay again.
      const stored: StoredToolError = {
        __error: {
          statusCode: status || 500,
          message: status ? String(e.message ?? '') : SPENT_FAILURE_MESSAGE,
          ...(typeof e.code === 'string' ? { code: e.code } : {}),
          retryable: false,
        },
      };
      await bookkeeping(() => completeIdempotent(getSql(), lease, stored.__error.statusCode, stored, settings));
      if (status) Object.assign(err as object, { retryable: false });
    } else {
      await bookkeeping(() => releaseIdempotent(getSql(), lease));
    }
    throw err;
  }
}
