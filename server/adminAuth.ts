import type { Express, NextFunction, Request, Response } from 'express';
import {
  CREDENTIALS,
  GEMINI_MODELS,
  isLlmProviderId,
  LLM_PROVIDERS,
  type AdminSettings,
  type CredentialId,
  type GeminiModelKind,
  type LlmProviderId,
  type ServiceCheckId,
} from '../src/types/admin';
import type { SettingsSummary } from '../src/types/auth';
import {
  getAdminSettings,
  getCredential,
  updateClaudeCliModel,
  updateCredential,
  updateProductionSettings,
  updateProviderModel,
  updatePublishingSettings,
} from './adminSettings';
import { recordAudit, recordAuditBestEffort, principalToActor } from './auth/audit';
import { limiterClientKey } from './auth/clientKey';
import { getPrincipal, requireUserPrincipal } from './auth/context';
import { ACCOUNT_MESSAGES, AccountError } from './auth/errors';
import { resetAuthLimitsForTests } from './auth/authRoutes';
import { createLoginLimiter } from './auth/loginLimiter';
import { verifyPassword } from './auth/passwords';
import { consumeReauth } from './auth/sessions';
import { findUserById } from './auth/users';
import { checkMultipleServices, checkServiceConnectivity, isServiceCheckId, SERVICE_CHECK_IDS } from './connectivityChecker';
import { getSql } from './db/pool';
import { toStorageError } from './db/errors';
import { logSwallowedError } from './logger';
import { getCorrelationId } from './requestContext';
import { platformReadinessFor } from './userZernio';
import {
  checkClaudeCliModel,
  checkGeminiModel,
  checkProviderModel,
  isProviderError,
  listGeminiModels,
  listProviderModels,
} from './providerClient';

export { limiterClientKey };

/** Reveal attempts are limited like sign-in: per client address and per account. */
const revealLimiter = createLoginLimiter({ perClient: 8, perAccount: 20 });

/** Clears login and reveal limits. For tests, which share this module's state. */
export function resetLoginLimits() {
  resetAuthLimitsForTests();
  revealLimiter.reset();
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

/** Admin settings with platform readiness as it applies to the caller (per user under Zernio). */
export async function adminSettingsFor(res: Response): Promise<AdminSettings> {
  return { ...getAdminSettings(), platformReadiness: await platformReadinessFor(getPrincipal(res)?.userId) };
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
    // A missing or insufficient principal is the caller's problem, not a storage fault (IN-B01).
    if (err instanceof AccountError && (err.statusCode === 401 || err.statusCode === 403)) {
      res.status(err.statusCode).json({ error: err.message, code: err.code, correlationId: getCorrelationId() });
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
  // CSRF (sameOriginMutation) and authorization are applied centrally in registerRoutes.ts.
  app.use('/api/admin', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Editor-safe projection: routing and readiness, never credential status.
  app.get('/api/settings/summary', (_req, res) => settingsAction(res, async () => {
    const { routing, platformReadiness, publishing, videoProviders } = await adminSettingsFor(res);
    const summary: SettingsSummary = {
      routing, platformReadiness, publishTransport: publishing.transport,
      publishDefaults: { youtube: publishing.youtubeDefaultPrivacy, tiktok: publishing.tiktokDefaultMode },
      videoProviders,
    };
    res.json(summary);
  }));

  app.get('/api/admin/settings', (_req, res) => settingsAction(res, async () => { res.json(await adminSettingsFor(res)); }));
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
    res.json(await adminSettingsFor(res));
  }));

  app.put('/api/admin/publishing', (req, res) => settingsAction(res, async () => {
    if (!(await updatePublishingSettings(req.body))) {
      res.status(400).json({ error: 'Enter numeric Instagram/Facebook IDs (or leave blank), a valid Meta Graph API version (e.g. v21.0), and valid default upload modes.' });
      return;
    }
    res.json(await adminSettingsFor(res));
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
    res.json(await adminSettingsFor(res));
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
    res.json(await adminSettingsFor(res));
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
    const principal = requireUserPrincipal(res);
    const id = req.params.credential as CredentialId;
    // The audit row commits in the same transaction as the credential write: if it fails, nothing changes.
    await updateCredential(id, value === null ? null : value.trim(), {
      onCommit: (tx) => recordAudit(tx, {
        action: value === null ? 'credential.removed' : 'credential.saved',
        outcome: 'success',
        actor: principalToActor(principal),
        method: 'session',
        target: { type: 'credential', id, label: CREDENTIALS[id].label },
        clientAddress: limiterClientKey(req.ip),
        correlationId: getCorrelationId() ?? null,
      }),
    });
    res.json(await adminSettingsFor(res));
  }));

  app.post('/api/admin/keys/:credential/reveal', async (req, res, next) => {
    try {
      await reveal(req, res);
    } catch (err) {
      if (err instanceof AccountError) {
        next(err);
        return;
      }
      await settingsAction(res, () => { throw err; });
    }
  });
}

async function reveal(req: Request, res: Response): Promise<void> {
  const principal = requireUserPrincipal(res);
  const id = req.params.credential as CredentialId;
  const sql = getSql();
  const clientKey = limiterClientKey(req.ip);
  const verdict = revealLimiter.check(clientKey, principal.userId);
  if (verdict.blocked) {
    res.setHeader('Retry-After', String(verdict.retryAfterSeconds));
    throw Object.assign(
      new AccountError(429, 'RATE_LIMITED', `Too many attempts. Wait ${Math.max(1, Math.ceil(verdict.retryAfterSeconds / 60))} minutes and try again.`),
      { details: { retryAfterSeconds: verdict.retryAfterSeconds } },
    );
  }
  const target = { type: 'credential', id, label: CREDENTIALS[id].label };
  const failure = (): Promise<void> => recordAuditBestEffort({
    action: 'credential.revealed', outcome: 'failure', actor: principalToActor(principal), method: 'session', target, clientAddress: clientKey,
  });

  if (req.body?.reauth === true) {
    // Single-use marker set by a fresh Authentik round trip within the last 60 seconds (D-19).
    if (!principal.sessionId || !(await consumeReauth(sql, principal.sessionId))) {
      await failure();
      throw new AccountError(401, 'REAUTH_REQUIRED', ACCOUNT_MESSAGES.REAUTH_FAILED);
    }
  } else {
    const user = await findUserById(sql, principal.userId);
    if (!user?.passwordHash) {
      throw new AccountError(400, 'REAUTH_REQUIRED', 'Your account signs in with Authentik. Re-authenticate with Authentik to reveal.');
    }
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 1024) : '';
    if (!(await verifyPassword(password, user.passwordHash))) {
      revealLimiter.recordFailure(clientKey, principal.userId);
      await failure();
      throw new AccountError(401, 'INVALID_CREDENTIALS', ACCOUNT_MESSAGES.REVEAL_WRONG_PASSWORD);
    }
  }

  const value = getCredential(id);
  if (!value) {
    res.status(404).json({ error: 'No key is configured.' });
    return;
  }
  // Fail closed: the value leaves only after the audit row is stored.
  await recordAudit(sql, {
    action: 'credential.revealed', outcome: 'success', actor: principalToActor(principal), method: 'session', target, clientAddress: clientKey,
  });
  revealLimiter.recordSuccess(clientKey);
  res.json({ value });
}
