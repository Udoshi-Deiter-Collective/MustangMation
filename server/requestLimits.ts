import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { getMaxVideoUploadBytes } from './mediaEngine';
import { getLogger } from './logger';
import { formatApiError } from './pipelineService';
import { rebindRequestContext } from './requestContext';

// Sign-in and Admin bodies are tiny; a small fixed limit also curbs payload abuse on those routes.
export const ACCOUNT_JSON_LIMIT_KB = 16;

export type BodyLimitKind = 'upload' | 'account' | 'media' | 'standard';

export interface RequestLimits {
  standardJsonMb: number;
  mediaJsonMb: number;
  accountJsonKb: number;
  videoUploadMb: number;
}

// Express 4 routes case-insensitively and tolerates a trailing slash (neither `case sensitive
// routing` nor `strict routing` is enabled), so classify on the same normalized form. Otherwise
// `/API/AUTH/LOGIN` would reach the sign-in route with the 10 MB standard limit.
export function normalizeRoutePath(rawPath: string): string {
  return rawPath.toLowerCase().replace(/\/+$/, '') || '/';
}

export function classifyBodyLimit(rawPath: string): BodyLimitKind {
  const path = normalizeRoutePath(rawPath);
  if (path === '/api/media/upload' || path === '/api/topics/import/parse') return 'upload';
  if (/^\/api\/(auth|admin)(?:\/|$)/.test(path)) return 'account';
  if (path === '/api/media/transcode') return 'media';
  return 'standard';
}

function clampedInt(raw: string | undefined, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (raw === undefined || raw.trim() === '' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

// express.json decodes the body into one string; V8 caps strings near 512 MiB and raw-body
// throws that RangeError inside a stream listener (process crash). 256 MB keeps the string plus
// the parsed object well inside the heap. Larger masters belong on the streaming upload route.
export const MEDIA_JSON_LIMIT_MAX_MB = 256;

export function resolveRequestLimits(env: NodeJS.ProcessEnv = process.env): RequestLimits {
  return {
    standardJsonMb: clampedInt(env.STUDIO_JSON_LIMIT_MB, 1, 200, 10),
    mediaJsonMb: clampedInt(env.STUDIO_MEDIA_JSON_LIMIT_MB, 1, MEDIA_JSON_LIMIT_MAX_MB, 50),
    accountJsonKb: ACCOUNT_JSON_LIMIT_KB,
    videoUploadMb: Math.round(getMaxVideoUploadBytes() / (1024 * 1024)),
  };
}

export function bodyLimitErrorHandler(limits: RequestLimits): ErrorRequestHandler {
  return (err, req, res, next) => {
    const type = (err as { type?: unknown } | null)?.type;
    if (res.headersSent || (type !== 'entity.too.large' && type !== 'entity.parse.failed')) {
      next(err);
      return;
    }
    const kind = classifyBodyLimit(req.path);
    let status: number;
    let error: string;
    let limit: string;
    if (type === 'entity.parse.failed') {
      status = 400;
      error = 'The request body is not valid JSON.';
      limit = 'n/a';
    } else {
      status = 413;
      if (kind === 'account') {
        error = `This sign-in or Admin request is larger than the ${limits.accountJsonKb} KB limit.`;
        limit = `${limits.accountJsonKb} KB`;
      } else if (kind === 'media') {
        error = `This media request is larger than the ${limits.mediaJsonMb} MB limit for browser-recorded masters. Use Master MP4 (FFmpeg) instead, or ask an operator to raise STUDIO_MEDIA_JSON_LIMIT_MB.`;
        limit = `${limits.mediaJsonMb} MB`;
      } else {
        error = `This request is larger than the studio's ${limits.standardJsonMb} MB limit. Remove large inline media from the request, or ask an operator to raise STUDIO_JSON_LIMIT_MB.`;
        limit = `${limits.standardJsonMb} MB`;
      }
    }
    // body-parser runs error middleware outside the request's async context, so pass the ID explicitly.
    getLogger().warn({ correlationId: res.locals.correlationId, kind, limit, status }, 'request body rejected');
    res.status(status).json({ error });
  };
}

/**
 * Studio bodies nest about a dozen levels (an import document is the deepest). express.json parses any depth
 * without recursion, but everything downstream (request hashing, Zod, JSON.stringify) recurses, so a 10 KB body of
 * nested arrays could overflow the stack (SEC-02-01). Bodies deeper than this are refused before any route runs.
 */
export const MAX_JSON_BODY_DEPTH = 64;

/** True when arrays/objects nest more than `maxDepth` levels. Iterative, so hostile depth cannot overflow the stack. */
export function jsonDepthExceeds(value: unknown, maxDepth: number): boolean {
  if (value === null || typeof value !== 'object') return false;
  const stack: Array<{ node: object; depth: number }> = [{ node: value, depth: 1 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (depth > maxDepth) return true;
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) {
      if (child !== null && typeof child === 'object') stack.push({ node: child as object, depth: depth + 1 });
    }
  }
  return false;
}

/**
 * True when any object in the value has an own "__proto__" key. JSON.parse creates such keys as plain own
 * properties, but any later `target[key] = value` copy would swap the target's prototype instead (SEC-02-02).
 * No studio body ever needs one. Iterative, like jsonDepthExceeds.
 */
export function hasPrototypeKey(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const stack: object[] = [value];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!Array.isArray(node) && Object.prototype.hasOwnProperty.call(node, '__proto__')) return true;
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) {
      if (child !== null && typeof child === 'object') stack.push(child as object);
    }
  }
  return false;
}

export class JsonBodyPrototypeKeyError extends Error {
  readonly statusCode = 400;
  readonly code = 'JSON_PROTOTYPE_KEY';
  constructor() {
    super('The request body uses the key "__proto__", which is not allowed.');
    this.name = 'JsonBodyPrototypeKeyError';
  }
}

export class JsonBodyTooDeepError extends Error {
  readonly statusCode = 400;
  readonly code = 'JSON_TOO_DEEP';
  constructor() {
    super(`The request body is nested too deeply (more than ${MAX_JSON_BODY_DEPTH} levels).`);
    this.name = 'JsonBodyTooDeepError';
  }
}

/** Refuses JSON bodies that are nested too deeply (SEC-02-01) or carry a "__proto__" key (SEC-02-02). */
export const jsonBodyGuard: RequestHandler = (req, res, next) => {
  const problem = jsonDepthExceeds(req.body, MAX_JSON_BODY_DEPTH) ? new JsonBodyTooDeepError()
    : hasPrototypeKey(req.body) ? new JsonBodyPrototypeKeyError() : null;
  if (!problem) {
    next();
    return;
  }
  const { status, ...body } = formatApiError(problem);
  if (normalizeRoutePath(req.path) === '/api/mcp') {
    // MCP clients expect a JSON-RPC envelope; -32600 is "Invalid Request".
    res.status(status).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: body.error } });
    return;
  }
  res.status(status).json(body);
};

export function installBodyParsers(app: Express, limits: RequestLimits = resolveRequestLimits()): void {
  const standardJson = express.json({ limit: `${limits.standardJsonMb}mb` });
  const mediaJson = express.json({ limit: `${limits.mediaJsonMb}mb` });
  const accountJson = express.json({ limit: `${limits.accountJsonKb}kb` });
  app.use((req, res, next) => {
    switch (classifyBodyLimit(req.path)) {
      case 'upload':
        next();
        break;
      case 'account':
        accountJson(req, res, next);
        break;
      case 'media':
        mediaJson(req, res, next);
        break;
      default:
        standardJson(req, res, next);
    }
  });
  app.use(rebindRequestContext);
  app.use(jsonBodyGuard);
  app.use(bodyLimitErrorHandler(limits));
}
