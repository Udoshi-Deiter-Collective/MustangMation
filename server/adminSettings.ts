import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLAUDE_CLI_MODEL, CREDENTIALS, GEMINI_MODEL_ID_RE, GEMINI_MODELS, isValidLlmModelId, LLM_PROVIDER_IDS, LLM_PROVIDERS, ROUTES,
  type AdminSettings, type CredentialId, type GeminiModelKind, type GeminiModelSetting,
  type LlmProviderId, type ProductionRouting, type ProviderModelSetting,
  type PublishPlatformId, type PublishingAccountConfig,
} from '../src/types/admin';
import { ensureDirSync, getDataDir } from './storage';

const DEFAULT_ROUTING: ProductionRouting = {
  script: 'gemini', storyboard: 'gemini', sceneClips: 'studio', voiceover: 'studio', captions: 'studio', publishing: 'gemini',
};
const DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb';

const DEFAULT_PUBLISHING: PublishingAccountConfig = {
  youtubeDefaultPrivacy: 'unlisted',
  tiktokDefaultMode: 'inbox_draft',
  instagramUserId: '',
  facebookPageId: '',
  metaGraphVersion: 'v21.0',
};

const NUMERIC_ID_RE = /^\d{5,32}$/;
const GRAPH_VERSION_RE = /^v\d{2}\.\d$/;

interface StoredSettings {
  routing: ProductionRouting;
  elevenLabsVoiceId: string;
  geminiModels: Partial<Record<GeminiModelKind, string>>;
  providerModels: Partial<Record<LlmProviderId, string>>;
  claudeCliModel?: string;
  publishing: PublishingAccountConfig;
  encryptedKeys: Partial<Record<CredentialId, string>>;
}

function readSettings(): StoredSettings {
  const defaults: StoredSettings = {
    routing: { ...DEFAULT_ROUTING, voiceover: environmentCredential('gemini') ? 'gemini' as const : 'studio' as const },
    elevenLabsVoiceId: DEFAULT_VOICE,
    geminiModels: {},
    providerModels: {},
    publishing: {
      ...DEFAULT_PUBLISHING,
      instagramUserId: process.env.IG_BUSINESS_ACCOUNT_ID?.trim() || '',
      facebookPageId: process.env.FB_PAGE_ID?.trim() || '',
    },
    encryptedKeys: {},
  };
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(getDataDir(), 'admin-settings.json'), 'utf8')) as Partial<StoredSettings>;
    return {
      ...defaults,
      ...saved,
      routing: { ...defaults.routing, ...saved.routing },
      geminiModels: { ...saved.geminiModels },
      providerModels: { ...saved.providerModels },
      publishing: {
        ...defaults.publishing,
        ...saved.publishing,
        instagramUserId: saved.publishing?.instagramUserId?.trim() || defaults.publishing.instagramUserId,
        facebookPageId: saved.publishing?.facebookPageId?.trim() || defaults.publishing.facebookPageId,
      },
      encryptedKeys: { ...saved.encryptedKeys },
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaults;
    throw new Error('Admin settings could not be loaded.');
  }
}

function saveSettings(settings: StoredSettings) {
  const dir = getDataDir();
  ensureDirSync(dir);
  const temporary = path.join(dir, `.admin-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, path.join(dir, 'admin-settings.json'));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function masterKey(create: boolean) {
  const supplied = process.env.STUDIO_SETTINGS_KEY;
  if (supplied) {
    if (!/^[0-9a-f]{64}$/i.test(supplied)) throw new Error('STUDIO_SETTINGS_KEY must contain 64 hexadecimal characters.');
    return Buffer.from(supplied, 'hex');
  }
  const dir = getDataDir();
  const filename = path.join(dir, 'admin-settings.key');
  if (create && !fs.existsSync(filename)) {
    ensureDirSync(dir);
    const temporary = path.join(dir, `.admin-key-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, randomBytes(32), { mode: 0o600, flag: 'wx' });
      fs.linkSync(temporary, filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  const key = fs.readFileSync(filename);
  if (key.length !== 32) throw new Error('Credential storage key is invalid.');
  return key;
}

function environmentCredential(id: CredentialId): string | undefined {
  const direct = process.env[CREDENTIALS[id].env]?.trim();
  if (direct && direct !== 'MY_GEMINI_API_KEY') return direct;
  // Shared Meta Page/Graph token fallback for IG Reels and FB Reels
  if (id === 'instagramAccessToken' || id === 'facebookPageAccessToken') {
    const sharedMeta = process.env.META_PAGE_ACCESS_TOKEN?.trim();
    if (sharedMeta) return sharedMeta;
  }
  return undefined;
}

export function getCredential(id: CredentialId): string | undefined {
  const saved = readSettings().encryptedKeys[id];
  if (!saved) return environmentCredential(id);
  try {
    const bytes = Buffer.from(saved, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', masterKey(false), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Stored credentials cannot be decrypted. Check the original settings key.');
  }
}

export function updateCredential(id: CredentialId, value: string | null) {
  const settings = readSettings();
  if (value === null) {
    delete settings.encryptedKeys[id];
  } else {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', masterKey(true), nonce);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    settings.encryptedKeys[id] = Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
  }
  saveSettings(settings);
}

export function getProductionSettings() {
  const { routing, elevenLabsVoiceId } = readSettings();
  return { routing, elevenLabsVoiceId };
}

export function getPublishingConfig(): PublishingAccountConfig {
  return readSettings().publishing;
}

function resolveModel(kind: GeminiModelKind, saved: string | undefined): GeminiModelSetting {
  const environment = process.env[GEMINI_MODELS[kind].env]?.trim();
  if (saved) return { saved, effective: saved, source: 'saved' };
  if (environment) return { saved: '', effective: environment, source: 'environment' };
  return { saved: '', effective: GEMINI_MODELS[kind].fallback, source: 'default' };
}

/** Saved Admin value, then the environment variable, then the built-in default. */
export function resolveGeminiModel(kind: GeminiModelKind): GeminiModelSetting {
  return resolveModel(kind, readSettings().geminiModels[kind]);
}

function resolveLlmModel(provider: LlmProviderId, saved: string | undefined): ProviderModelSetting {
  const environment = process.env[LLM_PROVIDERS[provider].env]?.trim();
  if (saved) return { saved, effective: saved, source: 'saved' };
  if (environment) return { saved: '', effective: environment, source: 'environment' };
  return { saved: '', effective: LLM_PROVIDERS[provider].fallback, source: 'default' };
}

/** Saved Admin value, then the environment variable, then the provider's built-in default. */
export function resolveProviderModel(provider: LlmProviderId): ProviderModelSetting {
  return resolveLlmModel(provider, readSettings().providerModels[provider]);
}

function resolveClaudeCliModelValue(saved: string | undefined): ProviderModelSetting {
  const environment = process.env[CLAUDE_CLI_MODEL.env]?.trim();
  if (saved) return { saved, effective: saved, source: 'saved' };
  if (environment) return { saved: '', effective: environment, source: 'environment' };
  return { saved: '', effective: CLAUDE_CLI_MODEL.fallback, source: 'default' };
}

/** Saved Admin value, then CLAUDE_CLI_MODEL env var, then 'sonnet'. */
export function resolveClaudeCliModel(): ProviderModelSetting {
  return resolveClaudeCliModelValue(readSettings().claudeCliModel);
}

function computePlatformReadiness(
  credentials: AdminSettings['credentials'],
  publishing: PublishingAccountConfig,
): Record<PublishPlatformId, boolean> {
  const has = (id: CredentialId) => credentials[id] !== 'missing';
  return {
    youtube: has('youtubeClientId') && has('youtubeClientSecret') && has('youtubeRefreshToken'),
    tiktok:
      has('tiktokAccessToken') ||
      (has('tiktokClientKey') && has('tiktokClientSecret') && has('tiktokRefreshToken')),
    instagram: has('instagramAccessToken') && NUMERIC_ID_RE.test(publishing.instagramUserId),
    facebook: has('facebookPageAccessToken') && NUMERIC_ID_RE.test(publishing.facebookPageId),
  };
}

export function getAdminSettings(): AdminSettings {
  const { encryptedKeys, routing, elevenLabsVoiceId, geminiModels, providerModels, claudeCliModel, publishing } = readSettings();
  const credentials = Object.fromEntries(
    (Object.keys(CREDENTIALS) as CredentialId[]).map((id) =>
      [id, encryptedKeys[id] ? 'saved' : environmentCredential(id) ? 'environment' : 'missing']),
  ) as AdminSettings['credentials'];
  const models = Object.fromEntries(
    (Object.keys(GEMINI_MODELS) as GeminiModelKind[]).map((kind) => [kind, resolveModel(kind, geminiModels[kind])]),
  ) as AdminSettings['geminiModels'];
  const resolvedProviderModels = Object.fromEntries(
    LLM_PROVIDER_IDS.map((provider) => [provider, resolveLlmModel(provider, providerModels[provider])]),
  ) as AdminSettings['providerModels'];
  return {
    routing,
    elevenLabsVoiceId,
    geminiModels: models,
    providerModels: resolvedProviderModels,
    claudeCliModel: resolveClaudeCliModelValue(claudeCliModel),
    publishing,
    credentials,
    platformReadiness: computePlatformReadiness(credentials, publishing),
  };
}

/** Returns the cleaned model map, or null when any value is not a plausible model ID. Empty clears the override. */
function parseGeminiModels(input: unknown): Partial<Record<GeminiModelKind, string>> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const values = input as Record<string, unknown>;
  const result: Partial<Record<GeminiModelKind, string>> = {};
  for (const kind of Object.keys(GEMINI_MODELS) as GeminiModelKind[]) {
    const value = values[kind] ?? '';
    if (typeof value !== 'string') return null;
    const cleaned = value.trim();
    if (cleaned && !GEMINI_MODEL_ID_RE.test(cleaned)) return null;
    if (cleaned) result[kind] = cleaned;
  }
  return result;
}

/** Returns the merged per-provider model map, or null when any provided value is malformed. Empty clears that override. */
function parseProviderModels(
  input: unknown,
  current: Partial<Record<LlmProviderId, string>>,
): Partial<Record<LlmProviderId, string>> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const values = input as Record<string, unknown>;
  const result: Partial<Record<LlmProviderId, string>> = { ...current };
  for (const provider of LLM_PROVIDER_IDS) {
    if (!Object.hasOwn(values, provider)) continue;
    const value = values[provider];
    if (typeof value !== 'string') return null;
    const cleaned = value.trim();
    if (cleaned && !isValidLlmModelId(cleaned)) return null;
    if (cleaned) result[provider] = cleaned;
    else delete result[provider];
  }
  return result;
}

function parsePublishingConfig(input: unknown, current: PublishingAccountConfig): PublishingAccountConfig | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const youtubeDefaultPrivacy =
    raw.youtubeDefaultPrivacy === undefined ? current.youtubeDefaultPrivacy : raw.youtubeDefaultPrivacy;
  if (youtubeDefaultPrivacy !== 'unlisted' && youtubeDefaultPrivacy !== 'private') return null;

  const tiktokDefaultMode =
    raw.tiktokDefaultMode === undefined ? current.tiktokDefaultMode : raw.tiktokDefaultMode;
  if (
    tiktokDefaultMode !== 'inbox_draft' &&
    tiktokDefaultMode !== 'direct_private' &&
    tiktokDefaultMode !== 'direct_public'
  ) {
    return null;
  }

  const instagramUserId =
    raw.instagramUserId === undefined
      ? current.instagramUserId
      : typeof raw.instagramUserId === 'string'
        ? raw.instagramUserId.trim()
        : null;
  if (instagramUserId === null || (instagramUserId !== '' && !NUMERIC_ID_RE.test(instagramUserId))) {
    return null;
  }

  const facebookPageId =
    raw.facebookPageId === undefined
      ? current.facebookPageId
      : typeof raw.facebookPageId === 'string'
        ? raw.facebookPageId.trim()
        : null;
  if (facebookPageId === null || (facebookPageId !== '' && !NUMERIC_ID_RE.test(facebookPageId))) {
    return null;
  }

  const metaGraphVersion =
    raw.metaGraphVersion === undefined
      ? current.metaGraphVersion
      : typeof raw.metaGraphVersion === 'string'
        ? raw.metaGraphVersion.trim()
        : null;
  if (!metaGraphVersion || !GRAPH_VERSION_RE.test(metaGraphVersion)) return null;

  return {
    youtubeDefaultPrivacy,
    tiktokDefaultMode,
    instagramUserId,
    facebookPageId,
    metaGraphVersion,
  };
}

export function updateProductionSettings(
  routing: unknown,
  voiceId: unknown,
  geminiModels?: unknown,
  publishing?: unknown,
  providerModels?: unknown,
  claudeCliModel?: unknown,
) {
  if (!routing || typeof routing !== 'object' || typeof voiceId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(voiceId)) {
    return false;
  }
  const models = geminiModels === undefined ? undefined : parseGeminiModels(geminiModels);
  if (models === null) return false;
  const settings = readSettings();
  const nextProviderModels =
    providerModels === undefined ? undefined : parseProviderModels(providerModels, settings.providerModels);
  if (nextProviderModels === null) return false;
  let nextClaudeCliModel: string | undefined | null = undefined;
  if (claudeCliModel !== undefined) {
    if (typeof claudeCliModel !== 'string') return false;
    const cleaned = claudeCliModel.trim();
    if (cleaned && !isValidLlmModelId(cleaned)) return false;
    nextClaudeCliModel = cleaned || null;
  }
  const nextPublishing = publishing === undefined ? settings.publishing : parsePublishingConfig(publishing, settings.publishing);
  if (nextPublishing === null) return false;

  const values = routing as Record<string, unknown>;
  const keys = Object.keys(ROUTES) as (keyof typeof ROUTES)[];
  if (keys.some((name) => !(ROUTES[name].choices as readonly unknown[]).includes(values[name]))) return false;
  settings.routing = Object.fromEntries(keys.map((name) => [name, values[name]])) as ProductionRouting;
  settings.elevenLabsVoiceId = voiceId;
  if (models) settings.geminiModels = models;
  if (nextProviderModels) settings.providerModels = nextProviderModels;
  if (nextClaudeCliModel !== undefined) {
    if (nextClaudeCliModel === null) delete settings.claudeCliModel;
    else settings.claudeCliModel = nextClaudeCliModel;
  }
  settings.publishing = nextPublishing;
  saveSettings(settings);
  return true;
}

export function updateClaudeCliModel(model: unknown): boolean {
  if (typeof model !== 'string') return false;
  const cleaned = model.trim();
  if (cleaned && !isValidLlmModelId(cleaned)) return false;
  const settings = readSettings();
  if (cleaned) settings.claudeCliModel = cleaned;
  else delete settings.claudeCliModel;
  saveSettings(settings);
  return true;
}

export function updateProviderModel(provider: LlmProviderId, model: unknown): boolean {
  if (typeof model !== 'string') return false;
  const cleaned = model.trim();
  if (cleaned && !isValidLlmModelId(cleaned)) return false;
  const settings = readSettings();
  if (cleaned) settings.providerModels[provider] = cleaned;
  else delete settings.providerModels[provider];
  saveSettings(settings);
  return true;
}

export function updatePublishingSettings(publishing: unknown): boolean {
  const settings = readSettings();
  const parsed = parsePublishingConfig(publishing, settings.publishing);
  if (!parsed) return false;
  settings.publishing = parsed;
  saveSettings(settings);
  return true;
}
