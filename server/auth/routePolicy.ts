import type { RequestHandler } from 'express';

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

  // editor
  { method: 'GET', path: '/api/workspace', access: 'editor' },
  { method: 'PUT', path: '/api/workspace', access: 'editor' },
  { method: 'GET', path: '/api/workspace/changes', access: 'editor' },
  { method: 'POST', path: '/api/workspace/batch', access: 'editor' },
  { method: 'POST', path: '/api/workspace/ids', access: 'editor' },
  { method: 'PATCH', path: '/api/workspace/items/:kind/:id', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/script', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/storyboard', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/critic', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/tts', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/publish-package', access: 'editor' },
  { method: 'POST', path: '/api/pipeline/feedback', access: 'editor' },
  { method: 'GET', path: '/api/media/artifacts', access: 'editor' },
  { method: 'GET', path: '/api/media/artifacts/:topicCode', access: 'editor' },
  { method: 'GET', path: '/api/media/download/:topicCode/:filename', access: 'editor' },
  { method: 'GET', path: '/api/media/scene-clips/:topicCode/:sceneNumber', access: 'editor' },
  { method: 'POST', path: '/api/media/scene-clips/:topicCode/:sceneNumber', access: 'editor' },
  { method: 'POST', path: '/api/media/probe', access: 'editor' },
  { method: 'POST', path: '/api/media/render-headless', access: 'editor' },
  { method: 'POST', path: '/api/media/transcode', access: 'editor' },
  { method: 'POST', path: '/api/media/upload', access: 'editor' },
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
  { method: 'GET', path: '/api/account/preferences', access: 'editor' },
  { method: 'PUT', path: '/api/account/preferences', access: 'editor' },
  { method: 'GET', path: '/api/settings/summary', access: 'editor' },

  // admin
  { method: 'GET', path: '/api/workspace/export', access: 'admin' },
  { method: 'POST', path: '/api/workspace/import', access: 'admin' },
  { method: 'DELETE', path: '/api/media/artifacts/:topicCode', access: 'admin' },
  { method: 'GET', path: '/api/admin/settings', access: 'admin' },
  { method: 'PUT', path: '/api/admin/settings', access: 'admin' },
  { method: 'PUT', path: '/api/admin/publishing', access: 'admin' },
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

/** Looks up the access level for a method and an Express path or a concrete request path. */
export function policyFor(method: string, expressPath: string): RouteAccess | undefined {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  for (const c of COMPILED) {
    if (c.method === m && c.re.test(expressPath)) return c.access;
  }
  // An Express pattern ("/api/media/artifacts/:topicCode") also matches its own entry via [^/]+.
  return undefined;
}

export function enforceRoutePolicy(deps: {
  requireRole: (required: 'editor' | 'admin') => RequestHandler;
}): RequestHandler {
  const editor = deps.requireRole('editor');
  const admin = deps.requireRole('admin');
  return (req, res, next) => {
    if (!req.path.startsWith('/api/') || req.method === 'OPTIONS') {
      next();
      return;
    }
    const access = policyFor(req.method, req.path);
    if (access === 'public') {
      next();
      return;
    }
    if (access === 'admin' || (access === undefined && req.path.startsWith('/api/admin/'))) {
      admin(req, res, next);
      return;
    }
    editor(req, res, next);
  };
}
