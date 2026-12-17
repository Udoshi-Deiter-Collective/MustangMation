import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  CREDENTIALS,
  GEMINI_MODELS,
  isLlmProviderId,
  LLM_PROVIDERS,
  type CredentialId,
  type GeminiModelKind,
  type LlmProviderId,
  type ServiceCheckId,
} from '../src/types/admin';
import {
  getAdminSettings,
  getCredential,
  updateClaudeCliModel,
  updateCredential,
  updateProductionSettings,
  updateProviderModel,
  updatePublishingSettings,
} from './adminSettings';
import { checkMultipleServices, checkServiceConnectivity, isServiceCheckId, SERVICE_CHECK_IDS } from './connectivityChecker';
import { toStorageError } from './db/errors';
import { logSwallowedError } from './logger';
import { getCorrelationId } from './requestContext';
import {
  checkClaudeCliModel,
  checkGeminiModel,
  checkProviderModel,
  isProviderError,
  listGeminiModels,
  listProviderModels,
} from './providerClient';

const COOKIE = 'mustangmation_session';
const MAX_AGE = 8 * 60 * 60 * 1000;
const sessions = new Map<string, number>();
const failures = new Map<string, { count: number; expires: number }>();
const WINDOW = 15 * 60 * 1000;
/** Failed attempts allowed per client address, and per account across all addresses, in each window. */
const PER_CLIENT_LIMIT = 8;
const PER_ACCOUNT_LIMIT = 20;

/** Bounds the limiter's memory; the oldest entries go first once it is full. */
const MAX_TRACKED = 10_000;

/**
 * The address the per-client limit counts. IPv6 clients are grouped by /64, the usual allocation for one
 * site, so rotating addresses inside it does not reset the limit; IPv4-mapped IPv6 counts as IPv4.
 */
export function limiterClientKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1];
  if (isIP(ip) !== 6) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => Number.parseInt(group || '0', 16).toString(16)).join(':')}::/64`;
}

/** Clears login limits. For tests, which share this module's state. */
export function resetLoginLimits() {
  failures.clear();
}
const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, secure: process.env.STUDIO_SECURE_COOKIES === 'true', path: '/' };
const digest = (value: string) => createHash('sha256').update(value).digest();

function sessionId(req: Request) {
  const cookie = req.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`));
  const token = cookie?.slice(COOKIE.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? digest(token).toString('hex') : '';
}

export function isSignedIn(req: Request) {
  const id = sessionId(req);
  const expires = sessions.get(id) ?? 0;
  if (expires > Date.now()) return true;
  sessions.delete(id);
  return false;
}

/** The configured single session user (named accounts arrive in a later phase). */
export function sessionUser(req: Request): string | null {
  return isSignedIn(req) ? (process.env.STUDIO_ADMIN_USERNAME || 'admin') : null;
}

export function requireSession(req: Request, res: Response, next: NextFunction) {
  if (!isSignedIn(req)) {
    res.status(401).json({ error: 'Sign in to continue.' });
    return;
  }
  next();
}

export function sameOriginMutation(req: Request, res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  const expected = process.env.STUDIO_ORIGIN || `${req.protocol}://${req.get('host')}`;
  if (req.get('X-Studio-Request') !== '1' || (origin && origin !== expected) || req.get('sec-fetch-site') === 'cross-site') {
    res.status(403).json({ error: 'This action requires a same-origin studio request.' });
    return;
  }
  next();
}

function attempt(req: Request, res: Response, username: unknown, password: unknown, scope: string) {
  const now = Date.now();
  for (const [key, entry] of failures) if (entry.expires <= now) failures.delete(key);
  const configuredUser = process.env.STUDIO_ADMIN_USERNAME || 'admin';
  const configuredPassword = process.env.STUDIO_ADMIN_PASSWORD || 'admin';
  const validUser = typeof username === 'string' && timingSafeEqual(digest(username), digest(configuredUser));
  // req.ip is the client only when 'trust proxy' matches the deployment (STUDIO_TRUST_PROXY).
  const limits = [{ key: `${scope}:ip:${limiterClientKey(req.ip)}`, limit: PER_CLIENT_LIMIT }];
  // Only attempts on the real account count against it, so made-up usernames cannot fill this map or lock it.
  if (validUser) limits.push({ key: `${scope}:account`, limit: PER_ACCOUNT_LIMIT });
  const blocked = limits
    .map(({ key, limit }) => ({ entry: failures.get(key), limit }))
    .find(({ entry, limit }) => entry && entry.count >= limit);
  if (blocked?.entry) {
    res.setHeader('Retry-After', String(Math.ceil((blocked.entry.expires - now) / 1000)));
    res.status(429).json({ error: 'Too many attempts. Try again later.' });
    return false;
  }
  const validPassword = typeof password === 'string' && timingSafeEqual(digest(password), digest(configuredPassword));
  if (!validUser || !validPassword) {
    for (const { key } of limits) {
      const current = failures.get(key);
      if (!current && failures.size >= MAX_TRACKED) {
        // Evict the oldest client entry, never an account counter, so a flood of addresses cannot reset it.
        for (const candidate of failures.keys()) {
          if (!candidate.endsWith(':account')) {
            failures.delete(candidate);
            break;
          }
        }
      }
      failures.set(key, { count: (current?.count ?? 0) + 1, expires: current?.expires ?? now + WINDOW });
    }
    res.status(401).json({ error: 'Check your username and password.' });
    return false;
  }
  // A success clears this client's count; the account count expires on its own so one success cannot reset it.
  failures.delete(limits[0].key);
  return true;
}

async function settingsAction(res: Response, action: () => void | Promise<void>) {
  try {
    await action();
  } catch (err) {
    const failure = toStorageError(err);
    logSwallowedError(failure, 'admin settings action failed');
    if (res.headersSent) return;
    const status = (failure as { statusCode?: number }).statusCode;
    if (status === 503 || status === 500) {
      res.status(status).json({ error: failure.message, correlationId: getCorrelationId() });
      return;
    }
    res.status(500).json({ error: 'Could not access admin settings. Check storage permissions and the settings key.' });
  }
}

/** Provider errors raised through providerError() carry a safe message and status; anything else stays generic. */
function providerFailure(res: Response, error: unknown, label = 'Google Gemini') {
  if (isProviderError(error)) {
    res.status(error.statusCode).json({ error: error.message, ...(error.category ? { category: error.category, retryable: error.retryable } : {}) });
    return;
  }
  res.status(502).json({ error: `${label} could not be reached. Try again.` });
}

export function registerAdminRoutes(app: Express) {
  app.use(['/api/auth', '/api/admin'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, sameOriginMutation);

  app.get('/api/auth/session', (req, res) => {
    res.json({ authenticated: isSignedIn(req), usesDefaultLogin: !process.env.STUDIO_ADMIN_USERNAME && !process.env.STUDIO_ADMIN_PASSWORD });
  });

  app.post('/api/auth/login', (req, res) => {
    if (!attempt(req, res, req.body?.username, req.body?.password, 'login')) return;
    const now = Date.now();
    for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id);
    const token = randomBytes(32).toString('hex');
    sessions.delete(sessionId(req));
    sessions.set(digest(token).toString('hex'), now + MAX_AGE);
    res.cookie(COOKIE, token, { ...cookieOptions, maxAge: MAX_AGE });
    res.json({ authenticated: true });
  });

  app.post('/api/auth/logout', (req, res) => {
    sessions.delete(sessionId(req));
    res.clearCookie(COOKIE, cookieOptions);
    res.status(204).end();
  });

  app.use('/api/admin', requireSession);
  app.get('/api/admin/settings', (_req, res) => settingsAction(res, () => { res.json(getAdminSettings()); }));
  app.put('/api/admin/settings', (req, res) => settingsAction(res, async () => {
    if (!(await updateProductionSettings(
      req.body?.routing,
      req.body?.elevenLabsVoiceId,
      req.body?.geminiModels,
      req.body?.publishing,
      req.body?.providerModels,
      req.body?.claudeCliModel,
    ))) {
      res.status(400).json({ error: 'Choose a supported provider for each task, enter a valid ElevenLabs Voice ID, valid model IDs, and valid publishing account settings.' });
      return;
    }
    res.json(getAdminSettings());
  }));

  app.put('/api/admin/publishing', (req, res) => settingsAction(res, async () => {
    if (!(await updatePublishingSettings(req.body))) {
      res.status(400).json({ error: 'Enter numeric Instagram/Facebook IDs (or leave blank), a valid Meta Graph API version (e.g. v21.0), and valid default upload modes.' });
      return;
    }
    res.json(getAdminSettings());
  }));

  app.post('/api/admin/connectivity', async (req, res) => {
    try {
      const requested = Array.isArray(req.body?.services)
        ? (req.body.services as unknown[]).filter((s): s is ServiceCheckId => typeof s === 'string' && isServiceCheckId(s))
        : [...SERVICE_CHECK_IDS];
      if (requested.length === 0) {
        res.status(400).json({ error: 'Specify at least one valid service to check.' });
        return;
      }
      const results = await checkMultipleServices(requested);
      res.json({ results });
    } catch (err) {
      logSwallowedError(err, 'admin connectivity checks failed');
      res.status(500).json({ error: 'Could not run service connectivity checks.' });
    }
  });

  app.post('/api/admin/connectivity/:service', async (req, res) => {
    const service = req.params.service;
    if (!isServiceCheckId(service)) {
      res.status(404).json({ error: 'Unknown service.' });
      return;
    }
    try {
      const result = await checkServiceConnectivity(service);
      res.json(result);
    } catch (err) {
      logSwallowedError(err, 'admin connectivity check failed', { service });
      res.status(500).json({ error: 'Could not check service connectivity.' });
    }
  });

  app.get('/api/admin/gemini-models', async (_req, res) => {
    try {
      res.json({ models: await listGeminiModels() });
    } catch (error) {
      providerFailure(res, error);
    }
  });

  app.post('/api/admin/gemini-models/check', async (req, res) => {
    const kind = req.body?.kind as GeminiModelKind;
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    if (!Object.hasOwn(GEMINI_MODELS, kind) || !model) {
      res.status(400).json({ error: 'Choose a model type and enter a model ID to check.' });
      return;
    }
    try {
      res.json(await checkGeminiModel(kind, model));
    } catch (error) {
      providerFailure(res, error);
    }
  });

  app.param('provider', (req, res, next, value: string) => {
    if (!isLlmProviderId(value)) {
      res.status(404).json({ error: 'Unknown model provider.' });
      return;
    }
    next();
  });

  app.put('/api/admin/providers/:provider/model', (req, res) => settingsAction(res, async () => {
    const provider = req.params.provider as LlmProviderId;
    if (!(await updateProviderModel(provider, req.body?.model ?? ''))) {
      res.status(400).json({ error: `Enter a valid ${LLM_PROVIDERS[provider].label} model ID, or leave blank to use the default.` });
      return;
    }
    res.json(getAdminSettings());
  }));

  app.get('/api/admin/providers/:provider/models', async (req, res) => {
    const provider = req.params.provider as LlmProviderId;
    try {
      res.json({ models: await listProviderModels(provider) });
    } catch (error) {
      providerFailure(res, error, LLM_PROVIDERS[provider].label);
    }
  });

  app.post('/api/admin/providers/:provider/check', async (req, res) => {
    const provider = req.params.provider as LlmProviderId;
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    if (!model) {
      res.status(400).json({ error: 'Enter a model ID to check.' });
      return;
    }
    try {
      res.json(await checkProviderModel(provider, model));
    } catch (error) {
      providerFailure(res, error, LLM_PROVIDERS[provider].label);
    }
  });

  app.put('/api/admin/claude-cli/model', (req, res) => settingsAction(res, async () => {
    if (!(await updateClaudeCliModel(req.body?.model ?? ''))) {
      res.status(400).json({ error: 'Enter a valid Claude Code model alias (sonnet, opus, haiku) or model ID, or leave blank to use the default.' });
      return;
    }
    res.json(getAdminSettings());
  }));

  app.post('/api/admin/claude-cli/check', async (req, res) => {
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    if (!model) {
      res.status(400).json({ error: 'Enter a Claude Code model alias or model ID to check.' });
      return;
    }
    try {
      res.json(await checkClaudeCliModel(model));
    } catch (error) {
      providerFailure(res, error, 'Claude Code CLI');
    }
  });

  app.param('credential', (req, res, next, value: string) => {
    if (!Object.hasOwn(CREDENTIALS, value)) {
      res.status(404).json({ error: 'Unknown credential.' });
      return;
    }
    next();
  });

  app.put('/api/admin/keys/:credential', (req, res) => settingsAction(res, async () => {
    const value = req.body?.value;
    if (value !== null && (typeof value !== 'string' || !/^[!-~]{8,4096}$/.test(value.trim()))) {
      res.status(400).json({ error: 'Enter a valid key, or use Remove to clear the saved value.' });
      return;
    }
    await updateCredential(req.params.credential as CredentialId, value === null ? null : value.trim());
    res.json(getAdminSettings());
  }));

  app.post('/api/admin/keys/:credential/reveal', (req, res) => settingsAction(res, () => {
    if (!attempt(req, res, process.env.STUDIO_ADMIN_USERNAME || 'admin', req.body?.password, 'reveal')) return;
    const value = getCredential(req.params.credential as CredentialId);
    if (!value) {
      res.status(404).json({ error: 'No key is configured.' });
      return;
    }
    res.json({ value });
  }));
}
