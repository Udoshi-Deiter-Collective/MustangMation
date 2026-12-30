import type { RequestHandler } from 'express';
import { normalizeRoutePath } from '../requestLimits';

/**
 * Central authorization table for every /api route (D-12..D-14). Adding a route without an entry here
 * fails the coverage test in 03-15; unlisted /api/admin paths default to admin, other unlisted /api
 * paths to editor (a signed-in user), so a forgotten route is never public.
 */
export type RouteAccess = 'public' | 'editor' | 'admin';
export type PolicyMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface RoutePolicyEntry {
  method: PolicyMethod;
  path: string;
  access: RouteAccess;
  /** Registered only when the feature is enabled (OIDC). */
  optional?: boolean;
}

const e = (method: PolicyMethod, path: string, access: RouteAccess, optional?: boolean): RoutePolicyEntry =>
  optional ? { method, path, access, optional } : { method, path, access };

export const ROUTE_POLICY: readonly RoutePolicyEntry[] = [
  // public
  { method: 'GET', path: '/api/health', access: 'public' },
  { method: 'GET', path: '/api/auth/session', access: 'public' },
  { method: 'POST', path: '/api/auth/login', access: 'public' },
  { method: 'POST', path: '/api/auth/logout', access: 'public' },
  { method: 'POST', path: '/api/auth/links/inspect', access: 'public' },
  { method: 'POST', path: '/api/auth/links/accept', access: 'public' },
  e('GET', '/api/auth/oidc/start', 'public', true),
  e('GET', '/api/auth/oidc/callback', 'public', true),
  // own bearer authentication (resolveMcpBearer)
  { method: 'POST', path: '/api/mcp', access: 'public' },
  // own handshake / feed token authentication
  { method: 'GET', path: '/api/calendar/oauth/:provider/callback', access: 'public' },
  { method: 'GET', path: '/api/calendar/ical/:token', access: 'public' },

  // editor
  e('GET', '/api/campaigns', 'editor'),
  e('PUT', '/api/campaigns/documents/:id', 'editor'),
  e('DELETE', '/api/campaigns/documents/:id', 'editor'),
  e('GET', '/api/campaigns/documents/:id/versions', 'editor'),
  e('POST', '/api/campaigns/documents/:id/approve', 'editor'),
  e('POST', '/api/campaigns/documents/:id/review', 'editor'),
  e('GET', '/api/campaigns/reviews', 'editor'),
  e('GET', '/api/campaigns/reviews/:id', 'editor'),
  e('GET', '/api/campaigns/reviews/:id/assets/:asset', 'editor'),
  e('POST', '/api/campaigns/reviews/:id', 'editor'),
  e('DELETE', '/api/campaigns/reviews/:id', 'editor'),
  e('GET', '/api/campaigns/assets/:id', 'editor'),
  e('POST', '/api/campaigns/assets', 'editor'),
  e('DELETE', '/api/campaigns/assets/:id', 'editor'),
  e('POST', '/api/campaigns/product', 'editor'),
  e('POST', '/api/campaigns/generate', 'editor'),
  e('POST', '/api/campaigns/readthrough', 'editor'),
  e('POST', '/api/campaigns/encode', 'editor'),
  { method: 'GET', path: '/api/workspace', access: 'editor' },
  { method: 'PUT', path: '/api/workspace', access: 'editor' },
  { method: 'GET', path: '/api/workspace/changes', access: 'editor' },
  { method: 'POST', path: '/api/workspace/batch', access: 'editor' },
  { method: 'POST', path: '/api/workspace/ids', access: 'editor' },
  { method: 'PATCH', path: '/api/workspace/items/:kind/:id', access: 'editor' },
  { method: 'GET', path: '/api/topics/import/templates/:format', access: 'editor' },
  { method: 'POST', path: '/api/topics/import/parse', access: 'editor' },
  { method: 'POST', path: '/api/topics/import/commit', access: 'editor' },
  { method: 'GET', path: '/api/topics/:topicId/provenance', access: 'editor' },
  { method: 'POST', path: '/api/topics/:topicId/approvals', access: 'editor' },
  { method: 'POST', path: '/api/topics/:topicId/claims/review', access: 'editor' },
  { method: 'POST', path: '/api/topics/:topicId/claims/skip', access: 'editor' },
  { method: 'POST', path: '/api/topics/:topicId/citations/find', access: 'editor' },
  { method: 'DELETE', path: '/api/topics/:topicId/versions/:versionId', access: 'editor' },
  { method: 'POST', path: '/api/topics/:topicId/video-takes/:versionId/select', access: 'editor' },
  { method: 'GET', path: '/api/topics/:topicId/caption-timings', access: 'editor' },
  { method: 'PUT', path: '/api/topics/:topicId/caption-timings', access: 'editor' },
  { method: 'POST', path: '/api/topics/:topicId/master/requalify', access: 'editor' },
  { method: 'GET', path: '/api/jobs', access: 'editor' },
  { method: 'POST', path: '/api/jobs', access: 'editor' },
  { method: 'GET', path: '/api/jobs/:jobId', access: 'editor' },
  { method: 'POST', path: '/api/jobs/:jobId/cancel', access: 'editor' },
  { method: 'POST', path: '/api/jobs/:jobId/retry', access: 'editor' },
  { method: 'POST', path: '/api/jobs/generate-video/plan', access: 'editor' },
  { method: 'POST', path: '/api/jobs/generate-video', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/script-reference', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/script-reference/link-preview', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/script', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/panel', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/storyboard', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/critic', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/tts', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/publish-package', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/feedback', access: 'editor' },
  { method: 'GET', path: '/api/media/artifacts', access: 'editor' },
  { method: 'GET', path: '/api/media/artifacts/:topicCode', access: 'editor' },
  { method: 'GET', path: '/api/media/download/:topicCode/:filename', access: 'editor' },
  { method: 'GET', path: '/api/media/timeline/:topicCode', access: 'editor' },
  { method: 'GET', path: '/api/media/scene-clips/:topicCode/:sceneNumber', access: 'editor' },
  { method: 'POST', path: '/api/media/scene-clips/:topicCode/:sceneNumber', access: 'editor' },
  { method: 'POST', path: '/api/media/probe', access: 'editor' },
  { method: 'POST', path: '/api/media/render-headless', access: 'editor' },
  { method: 'POST', path: '/api/media/transcode', access: 'editor' },
  { method: 'POST', path: '/api/media/upload', access: 'editor' },
  { method: 'POST', path: '/api/media/presenter-image/:topicCode', access: 'editor' },
  { method: 'POST', path: '/api/publish/all', access: 'editor' },
  { method: 'POST', path: '/api/publish/:platform', access: 'editor' },
  { method: 'GET', path: '/api/account', access: 'editor' },
  { method: 'POST', path: '/api/account/password', access: 'editor' },
  { method: 'GET', path: '/api/account/sessions', access: 'editor' },
  { method: 'DELETE', path: '/api/account/sessions/:sessionId', access: 'editor' },
  { method: 'POST', path: '/api/account/sessions/revoke-others', access: 'editor' },
  { method: 'GET', path: '/api/account/tokens', access: 'editor' },
  { method: 'POST', path: '/api/account/tokens', access: 'editor' },
  { method: 'DELETE', path: '/api/account/tokens/:tokenId', access: 'editor' },
  { method: 'PUT', path: '/api/account/preferences', access: 'editor' },
  { method: 'GET', path: '/api/account/zernio', access: 'editor' },
  { method: 'PUT', path: '/api/account/zernio/key', access: 'editor' },
  { method: 'POST', path: '/api/account/zernio/refresh', access: 'editor' },
  { method: 'PUT', path: '/api/account/zernio/accounts', access: 'editor' },
  { method: 'DELETE', path: '/api/account/zernio', access: 'editor' },
  { method: 'GET', path: '/api/settings/summary', access: 'editor' },
  { method: 'GET', path: '/api/docs/:filename', access: 'editor' },
  { method: 'GET', path: '/api/styles', access: 'editor' },
  { method: 'POST', path: '/api/styles', access: 'editor' },
  { method: 'PUT', path: '/api/styles/default', access: 'editor' },
  { method: 'PATCH', path: '/api/styles/:styleId', access: 'editor' },
  { method: 'DELETE', path: '/api/styles/:styleId', access: 'editor' },
  { method: 'GET', path: '/api/schedule', access: 'editor' },
  { method: 'POST', path: '/api/schedule', access: 'editor' },
  { method: 'PATCH', path: '/api/schedule/:scheduleId', access: 'editor' },
  { method: 'DELETE', path: '/api/schedule/:scheduleId', access: 'editor' },
  { method: 'POST', path: '/api/schedule/mark-published', access: 'editor' },
  { method: 'GET', path: '/api/schedule/analytics', access: 'editor' },
  { method: 'GET', path: '/api/schedule/export.ics', access: 'editor' },
  { method: 'GET', path: '/api/calendar/connections', access: 'editor' },
  { method: 'POST', path: '/api/calendar/connections/ical', access: 'editor' },
  { method: 'PATCH', path: '/api/calendar/connections/:connectionId', access: 'editor' },
  { method: 'DELETE', path: '/api/calendar/connections/:connectionId', access: 'editor' },
  { method: 'GET', path: '/api/calendar/connections/:connectionId/calendars', access: 'editor' },
  { method: 'POST', path: '/api/calendar/connections/:connectionId/sync', access: 'editor' },
  { method: 'POST', path: '/api/calendar/conflicts/:scheduleId/resolve', access: 'editor' },
  { method: 'GET', path: '/api/calendar/events', access: 'editor' },
  { method: 'GET', path: '/api/calendar/feeds', access: 'editor' },
  { method: 'POST', path: '/api/calendar/feeds', access: 'editor' },
  { method: 'DELETE', path: '/api/calendar/feeds/:feedId', access: 'editor' },
  { method: 'GET', path: '/api/calendar/oauth/:provider/start', access: 'editor' },

  // admin
  { method: 'GET', path: '/api/workspace/export', access: 'admin' },
  { method: 'POST', path: '/api/workspace/import', access: 'admin' },
  { method: 'DELETE', path: '/api/media/artifacts/:topicCode', access: 'admin' },
  { method: 'GET', path: '/api/admin/settings', access: 'admin' },
  { method: 'PUT', path: '/api/admin/settings', access: 'admin' },
  { method: 'PUT', path: '/api/admin/publishing', access: 'admin' },
  { method: 'PUT', path: '/api/admin/scheduling', access: 'admin' },
  { method: 'GET', path: '/api/admin/calendar/status', access: 'admin' },
  { method: 'POST', path: '/api/admin/connectivity', access: 'admin' },
  { method: 'POST', path: '/api/admin/connectivity/:service', access: 'admin' },
  { method: 'GET', path: '/api/admin/gemini-models', access: 'admin' },
  { method: 'POST', path: '/api/admin/gemini-models/check', access: 'admin' },
  { method: 'PUT', path: '/api/admin/providers/:provider/model', access: 'admin' },
  { method: 'GET', path: '/api/admin/providers/:provider/models', access: 'admin' },
  { method: 'POST', path: '/api/admin/providers/:provider/check', access: 'admin' },
  { method: 'PUT', path: '/api/admin/claude-cli/model', access: 'admin' },
  { method: 'POST', path: '/api/admin/claude-cli/check', access: 'admin' },
  { method: 'PUT', path: '/api/admin/keys/:credential', access: 'admin' },
  { method: 'POST', path: '/api/admin/keys/:credential/reveal', access: 'admin' },
  { method: 'GET', path: '/api/admin/users', access: 'admin' },
  { method: 'POST', path: '/api/admin/invites', access: 'admin' },
  { method: 'POST', path: '/api/admin/users/:userId/invite', access: 'admin' },
  { method: 'DELETE', path: '/api/admin/users/:userId/invite', access: 'admin' },
  { method: 'PATCH', path: '/api/admin/users/:userId/role', access: 'admin' },
  { method: 'POST', path: '/api/admin/users/:userId/disable', access: 'admin' },
  { method: 'POST', path: '/api/admin/users/:userId/enable', access: 'admin' },
  { method: 'POST', path: '/api/admin/users/:userId/sessions/revoke', access: 'admin' },
  { method: 'POST', path: '/api/admin/users/:userId/reset', access: 'admin' },
  { method: 'GET', path: '/api/admin/audit', access: 'admin' },
  { method: 'GET', path: '/api/admin/audit/actors', access: 'admin' },
];

interface Compiled {
  method: PolicyMethod;
  access: RouteAccess;
  re: RegExp;
  literal: boolean;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const COMPILED: readonly Compiled[] = (() => {
  const compiled = ROUTE_POLICY.map((entry) => {
    const literal = !entry.path.includes(':');
    const source = entry.path
      .split('/')
      .map((seg) => (seg.startsWith(':') ? '[^/]+' : escapeRe(seg)))
      .join('/');
    return { method: entry.method, access: entry.access, re: new RegExp(`^${source}/?$`), literal };
  });
  // Literal routes first so /api/publish/all never falls into /api/publish/:platform.
  return [...compiled.filter((c) => c.literal), ...compiled.filter((c) => !c.literal)];
})();

/**
 * The form the policy classifies on: lower-case, duplicate slashes collapsed, trailing slash stripped. Express 4
 * tolerates a trailing slash, and before case-sensitive routing was enabled it also matched any letter case
 * (CR-A01/CR-B01), so the policy must never depend on the exact spelling of a request path.
 */
export function canonicalApiPath(rawPath: string): string {
  return normalizeRoutePath(rawPath.replace(/\/{2,}/g, '/'));
}

/** Looks up the access level for a method and an Express path or a concrete request path (any case). */
export function policyFor(method: string, expressPath: string): RouteAccess | undefined {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  const path = canonicalApiPath(expressPath);
  for (const c of COMPILED) {
    if (c.method === m && c.re.test(path)) return c.access;
  }
  // An Express pattern ("/api/media/artifacts/:topicCode") also matches its own entry via [^/]+.
  return undefined;
}

const isApiPath = (p: string): boolean => p === '/api' || p.startsWith('/api/');
const isAdminPath = (p: string): boolean => p === '/api/admin' || p.startsWith('/api/admin/');
const RANK: Record<RouteAccess, number> = { public: 0, editor: 1, admin: 2 };

/** Unlisted paths are never public: /api/admin/* needs admin, anything else under /api a signed-in editor. */
function effectiveAccess(method: string, path: string): RouteAccess {
  return policyFor(method, path) ?? (isAdminPath(path) ? 'admin' : 'editor');
}

export function enforceRoutePolicy(deps: {
  requireRole: (required: 'editor' | 'admin') => RequestHandler;
}): RequestHandler {
  const editor = deps.requireRole('editor');
  const admin = deps.requireRole('admin');
  return (req, res, next) => {
    // Classify both the lightly normalised path (case, trailing slash) and the slash-collapsed one, and apply the
    // stricter verdict, so no spelling of a path can be "public" or "editor" while another spelling is "admin".
    const light = normalizeRoutePath(req.path);
    const canonical = canonicalApiPath(req.path);
    if (req.method === 'OPTIONS' || (!isApiPath(light) && !isApiPath(canonical))) {
      next();
      return;
    }
    const a = effectiveAccess(req.method, light);
    const b = effectiveAccess(req.method, canonical);
    const access = RANK[a] >= RANK[b] ? a : b;
    if (access === 'public') {
      next();
      return;
    }
    if (access === 'admin') {
      admin(req, res, next);
      return;
    }
    editor(req, res, next);
  };
}
