import type { Request, RequestHandler, Response } from 'express';
import {
  IDEMPOTENCY_KEY_RE, beginIdempotent, completeIdempotent, extendIdempotentLock, hashRequest, idempotencySettings,
  releaseIdempotent, type BeginResult, type IdempotencyLease, type IdempotencyRef, type IdempotencySettings,
} from './db/idempotency';
import { toStorageError } from './db/errors';
import { getSql } from './db/pool';
import { getLogger, logSwallowedError } from './logger';
import { getCorrelationId, getRequestContext, newCorrelationId } from './requestContext';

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

const BAD_KEY_MESSAGE = 'The Idempotency-Key header must be 8–128 letters, digits, dot, underscore, colon or dash.';

function malformedKeyError(): Error {
  return Object.assign(new Error(BAD_KEY_MESSAGE), { statusCode: 400 });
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

function sendError(res: Response, err: Error & { statusCode: number; code?: string; retryable?: boolean }): void {
  res.status(err.statusCode).json({
    error: err.message,
    ...(err.code ? { code: err.code } : {}),
    ...(err.retryable ? { retryable: true } : {}),
    correlationId: getCorrelationId() ?? newCorrelationId(),
  });
}

function isTransient(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export function idempotent(scopeName: string, options: IdempotentOptions = {}): RequestHandler {
  return async (req, res, next) => {
    const key = req.get('Idempotency-Key');
    if (key === undefined) {
      next();
      return;
    }
    if (!IDEMPOTENCY_KEY_RE.test(key)) {
      sendError(res, malformedKeyError() as Error & { statusCode: number });
      return;
    }
    const settings = resolveSettings(options.settings);
    const ref: IdempotencyRef = {
      scope: `${scopeName}|${getRequestContext()?.user ?? 'anonymous'}`,
      key,
      requestHash: hashRequest(req.method, req.originalUrl, req.body),
    };
    let result: BeginResult;
    try {
      result = await beginIdempotent(getSql(), ref, settings);
    } catch (err) {
      next(toStorageError(err));
      return;
    }
    if (result.state === 'replay') {
      try {
        const body = options.expand ? await options.expand(result.body, req) : result.body;
        res.status(result.status).set('Idempotent-Replayed', 'true').json(body);
      } catch (err) {
        next(err);
      }
      return;
    }
    const failure = errorFor(result);
    if (failure || result.state !== 'new') {
      sendError(res, (failure ?? new IdempotencyInProgressError()) as Error & { statusCode: number });
      return;
    }
    const lease: IdempotencyLease = { ...ref, owner: result.owner };

    const stopHeartbeat = startHeartbeat(lease, settings, scopeName);
    let captured: { status: number; body: unknown } | null = null;
    let settled = false;
    const originalJson = res.json.bind(res);
    res.json = ((body?: unknown) => {
      captured = { status: res.statusCode, body };
      return originalJson(body);
    }) as Response['json'];

    const settle = (finished: boolean): void => {
      if (settled) return;
      settled = true;
      stopHeartbeat();
      const outcome = captured as { status: number; body: unknown } | null;
      const work =
        finished && outcome && !isTransient(outcome.status)
          ? completeIdempotent(getSql(), lease, outcome.status, options.compact ? options.compact(outcome.body, req) : outcome.body, settings)
          : releaseIdempotent(getSql(), lease);
      work.catch((err: unknown) => logSwallowedError(err, 'idempotency bookkeeping failed', { scope: scopeName }));
    };
    res.once('finish', () => settle(true));
    res.once('close', () => settle(false));
    next();
  };
}

interface StoredToolError {
  __error: { statusCode: number; message: string; code?: string };
}

function isStoredToolError(body: unknown): body is StoredToolError {
  return typeof body === 'object' && body !== null && '__error' in body;
}

export async function runIdempotentTool<T>(
  scopeName: string,
  key: unknown,
  args: unknown,
  fn: () => Promise<T>,
  options: Pick<IdempotentOptions, 'settings'> = {},
): Promise<T> {
  if (key === undefined) return fn();
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY_RE.test(key)) throw malformedKeyError();
  const settings = resolveSettings(options.settings);
  const { idempotencyKey: _ignored, ...rest } = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const ref: IdempotencyRef = {
    scope: `${scopeName}|${getRequestContext()?.user ?? 'anonymous'}`,
    key,
    requestHash: hashRequest('MCP', scopeName, rest),
  };
  const result = await beginIdempotent(getSql(), ref, settings);
  if (result.state === 'replay') {
    if (isStoredToolError(result.body)) {
      const { statusCode, message, code } = result.body.__error;
      throw Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
    }
    return result.body as T;
  }
  const failure = errorFor(result);
  if (failure || result.state !== 'new') throw failure ?? new IdempotencyInProgressError();
  const lease: IdempotencyLease = { ...ref, owner: result.owner };

  const stopHeartbeat = startHeartbeat(lease, settings, scopeName);
  try {
    const value = await fn();
    stopHeartbeat();
    await completeIdempotent(getSql(), lease, 200, value, settings);
    return value;
  } catch (err) {
    stopHeartbeat();
    const e = err as { statusCode?: unknown; message?: unknown; code?: unknown };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 0;
    if (status >= 400 && !isTransient(status)) {
      const stored: StoredToolError = {
        __error: { statusCode: status, message: String(e.message ?? ''), ...(typeof e.code === 'string' ? { code: e.code } : {}) },
      };
      await completeIdempotent(getSql(), lease, status, stored, settings).catch((storeErr: unknown) =>
        logSwallowedError(storeErr, 'idempotency bookkeeping failed', { scope: scopeName }),
      );
    } else {
      await releaseIdempotent(getSql(), lease).catch((storeErr: unknown) =>
        logSwallowedError(storeErr, 'idempotency bookkeeping failed', { scope: scopeName }),
      );
    }
    throw err;
  }
}
