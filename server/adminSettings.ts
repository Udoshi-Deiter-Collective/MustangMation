import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLAUDE_CLI_MODEL, CREDENTIALS, GEMINI_MODEL_ID_RE, GEMINI_MODELS, isValidLlmModelId, LLM_PROVIDER_IDS, LLM_PROVIDERS, ROUTES,
  type AdminSettings, type CredentialId, type GeminiModelKind, type GeminiModelSetting,
  type LlmProviderId, type ProductionRouting, type ProviderModelSetting,
  type PublishPlatformId, type PublishingAccountConfig,
} from '../src/types/admin';
import {
  DEFAULT_SCHEDULING_CONFIG,
  type BlackoutDateRule,
  type CalendarProviderReadiness,
  type PreferredPublishWindow,
  type SchedulingConfig,
} from '../src/types/calendar';
import { isValidTimeZone } from '../src/utils/timelinessMetrics';
import type { VideoProviderReadiness } from '../src/utils/wholeVideo';
import type { TxSql } from './db/pool';
import { getSql } from './db/pool';
import { StartupRefusal } from './db/errors';
import { mutateAdminSettings, readAdminSnapshot, writeCredentialCiphertext } from './adminSettingsStore';
import { openArtSignedIn } from './openartSignIn';
import { ensureDirSync, getDataDir } from './storage';

/** The only scene-clip route (D-04). Earlier versions saved others, so the stored value is replaced, never trusted. */
const SCENE_CLIPS_ROUTE = 'one-pass' as const;
/** Values from before one-pass video ('omni', 'runway', 'veo') are not routes and load as the automatic one. */
const isSceneClipsRoute = (value: unknown): value is ProductionRouting['sceneClips'] =>
  (ROUTES.sceneClips.choices as readonly unknown[]).includes(value);

const DEFAULT_ROUTING: ProductionRouting = {
  parser: 'gemini', script: 'gemini', storyboard: 'gemini', sceneClips: SCENE_CLIPS_ROUTE, voiceover: 'studio', captions: 'studio', publishing: 'gemini',
};
const DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb';

const DEFAULT_PUBLISHING: PublishingAccountConfig = {
  transport: 'direct',
  youtubeDefaultPrivacy: 'unlisted',
  tiktokDefaultMode: 'inbox_draft',
  instagramUserId: '',
  facebookPageId: '',
  metaGraphVersion: 'v21.0',
};

const NUMERIC_ID_RE = /^\d{5,32}$/;
const GRAPH_VERSION_RE = /^v\d{2}\.\d$/;
// Local copy: server/publishers imports this module, so importing its list here would create a cycle.
const PUBLISH_PLATFORMS: readonly PublishPlatformId[] = ['youtube', 'tiktok', 'instagram', 'facebook'];

function isPublishPlatform(value: string): value is PublishPlatformId {
  return (PUBLISH_PLATFORMS as readonly string[]).includes(value);
}

interface StoredSettings {
  routing: ProductionRouting;
  elevenLabsVoiceId: string;
  geminiModels: Partial<Record<GeminiModelKind, string>>;
  providerModels: Partial<Record<LlmProviderId, string>>;
  claudeCliModel?: string;
  publishing: PublishingAccountConfig;
  scheduling: SchedulingConfig;
  encryptedKeys: Partial<Record<CredentialId, string>>;
}

function readSettings(): StoredSettings {
  return readSettingsFrom(readAdminSnapshot().settings, readAdminSnapshot().credentials);
}

function readSettingsFrom(savedRaw: Record<string, unknown>, credentials: Record<string, string> = {}): StoredSettings {
  const defaults: StoredSettings = {
    routing: { ...DEFAULT_ROUTING, voiceover: environmentCredential('gemini') ? 'gemini' as const : 'studio' as const },
    elevenLabsVoiceId: DEFAULT_VOICE,
    geminiModels: {},
    providerModels: {},
    publishing: {
      ...DEFAULT_PUBLISHING,
      // The variable only selects the default transport; each user publishes with their own key (server/userZernio.ts).
      transport: process.env.ZERNIO_API_KEY?.trim() ? 'zernio' : 'direct',
      instagramUserId: process.env.IG_BUSINESS_ACCOUNT_ID?.trim() || '',
      facebookPageId: process.env.FB_PAGE_ID?.trim() || '',
    },
    scheduling: {
      ...DEFAULT_SCHEDULING_CONFIG,
      outlookTenantId: process.env.OUTLOOK_TENANT_ID?.trim() || DEFAULT_SCHEDULING_CONFIG.outlookTenantId,
      preferredWindows: DEFAULT_SCHEDULING_CONFIG.preferredWindows.map((w) => ({ ...w, daysOfWeek: [...w.daysOfWeek], platforms: [...w.platforms] })),
      blackoutDates: [],
      defaultReminderMinutes: [...DEFAULT_SCHEDULING_CONFIG.defaultReminderMinutes],
    },
    encryptedKeys: {},
  };
  const saved = savedRaw as Partial<StoredSettings>;
  // Studio-wide Zernio account ids predate per-user connections; drop them so they are neither used nor sent out.
  const { zernioAccountIds: _legacyIds, ...savedPublishing } = (saved.publishing ?? {}) as Partial<PublishingAccountConfig> & { zernioAccountIds?: unknown };
  const parsedScheduling = saved.scheduling
    ? parseSchedulingConfig(saved.scheduling, defaults.scheduling) ?? defaults.scheduling
    : defaults.scheduling;
  return {
    ...defaults,
    ...saved,
    routing: { ...defaults.routing, ...saved.routing, sceneClips: isSceneClipsRoute(saved.routing?.sceneClips) ? saved.routing.sceneClips : SCENE_CLIPS_ROUTE },
    geminiModels: { ...saved.geminiModels },
    providerModels: { ...saved.providerModels },
    publishing: {
      ...defaults.publishing,
      ...savedPublishing,
      transport:
        saved.publishing?.transport === 'direct' || saved.publishing?.transport === 'zernio'
          ? saved.publishing.transport
          : defaults.publishing.transport,
      instagramUserId: saved.publishing?.instagramUserId?.trim() || defaults.publishing.instagramUserId,
      facebookPageId: saved.publishing?.facebookPageId?.trim() || defaults.publishing.facebookPageId,
    },
    scheduling: parsedScheduling,
    encryptedKeys: { ...credentials } as StoredSettings['encryptedKeys'],
  };
}

const isProduction = () => process.env.NODE_ENV === 'production';
const SETTINGS_KEY_FILE = 'admin-settings.key';

/**
 * Production refuses to start without an external key, while a legacy key file sits on the data volume, or when the
 * key cannot decrypt a stored credential. Call after initAdminSettings so the credential snapshot is loaded.
 */
export function assertSettingsKeyForStartup(): void {
  if (!isProduction()) return;
  const supplied = process.env.STUDIO_SETTINGS_KEY;
  if (!supplied) {
    throw new StartupRefusal('STUDIO_SETTINGS_KEY is required in production. Install it in a root-only env file under /etc/mustangmation/ (see HANDOFF.md "Settings key").');
  }
  if (!/^[0-9a-f]{64}$/i.test(supplied)) throw new StartupRefusal('STUDIO_SETTINGS_KEY must contain 64 hexadecimal characters.');
  if (fs.existsSync(path.join(getDataDir(), SETTINGS_KEY_FILE))) {
    throw new StartupRefusal(
      'DATA_DIR/admin-settings.key exists on the data volume. Production keeps the settings key outside DATA_DIR. '
      + 'Re-encrypt any credentials it protects with: npm run settings:rotate-key -- --current-key-file <DATA_DIR>/admin-settings.key '
      + '--new-key-out <path outside DATA_DIR>, install the new key, then delete the file.',
    );
  }
  // A valid-looking key that cannot open the stored credentials would let the studio start and then fail every
  // provider and publish call (WR-B05). Name the credential, never its value.
  const key = Buffer.from(supplied, 'hex');
  for (const [id, ciphertext] of Object.entries(readAdminSnapshot().credentials)) {
    try {
      decryptCredential(id, ciphertext, key);
    } catch {
      throw new StartupRefusal(
        `Stored credential "${id}" does not decrypt with STUDIO_SETTINGS_KEY. Install the key that was in use when it was `
        + 'saved, or re-encrypt with npm run settings:rotate-key -- --current-key-file <old key> --new-key-out <path>.',
      );
    }
  }
}

export function currentSettingsKey(): Buffer {
  return masterKey(false);
}

/** Like currentSettingsKey, but creates the local key file on first use outside production. */
export function settingsKeyForWrite(): Buffer {
  return masterKey(true);
}

/** Non-reversible identifier for a key, safe to log and audit. */
export function settingsKeyFingerprint(key: Buffer): string {
  return createHmac('sha256', key).update('mustangmation/settings-key-id/v1').digest('hex').slice(0, 16);
}

/** Accepts `STUDIO_SETTINGS_KEY=<hex>`, a bare hex line, or the legacy 32-byte raw key file. */
export function parseSettingsKeyFile(content: Buffer): Buffer {
  if (content.length === 32) return Buffer.from(content);
  const text = content.toString('utf8').trim();
  const match = /^(?:STUDIO_SETTINGS_KEY=)?([0-9a-fA-F]{64})$/.exec(text);
  if (!match) throw new Error('Settings key file is not in a recognised format.');
  return Buffer.from(match[1], 'hex');
}

export function encryptCredential(id: string, value: string, key: Buffer): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(id));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptCredential(id: string, ciphertext: string, key: Buffer): string {
  const bytes = Buffer.from(ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(id));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

function masterKey(create: boolean) {
  const supplied = process.env.STUDIO_SETTINGS_KEY;
  if (supplied) {
    if (!/^[0-9a-f]{64}$/i.test(supplied)) throw new Error('STUDIO_SETTINGS_KEY must contain 64 hexadecimal characters.');
    return Buffer.from(supplied, 'hex');
  }
  // Production never falls back to (or creates) a key beside the ciphertexts it protects.
  if (isProduction()) {
    throw Object.assign(new Error('STUDIO_SETTINGS_KEY is not set. Production reads the settings key only from the environment.'), { statusCode: 503 });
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
    return decryptCredential(id, saved, masterKey(false));
  } catch {
    throw new Error('Stored credentials cannot be decrypted. Check the original settings key.');
  }
}

export async function updateCredential(
  id: CredentialId, value: string | null, opts: { onCommit?: (tx: TxSql) => Promise<void> } = {},
): Promise<void> {
  if (value === null) {
    await writeCredentialCiphertext(id, null, getSql(), opts);
    return;
  }
  await writeCredentialCiphertext(id, encryptCredential(id, value, masterKey(true)), getSql(), opts);
}

export function getProductionSettings() {
  const { routing, elevenLabsVoiceId } = readSettings();
  return { routing, elevenLabsVoiceId };
}

export function getPublishingConfig(): PublishingAccountConfig {
  return readSettings().publishing;
}

export function getSchedulingConfig(): SchedulingConfig {
  return readSettings().scheduling;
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
  if (publishing.transport === 'zernio') {
    // Per user under Zernio: platformReadinessFor() in server/userZernio.ts fills this in for the caller.
    return { youtube: false, tiktok: false, instagram: false, facebook: false };
  }
  return {
    youtube: has('youtubeClientId') && has('youtubeClientSecret') && has('youtubeRefreshToken'),
    tiktok:
      has('tiktokAccessToken') ||
      (has('tiktokClientKey') && has('tiktokClientSecret') && has('tiktokRefreshToken')),
    instagram: has('instagramAccessToken') && NUMERIC_ID_RE.test(publishing.instagramUserId),
    facebook: has('facebookPageAccessToken') && NUMERIC_ID_RE.test(publishing.facebookPageId),
  };
}

function computeCalendarProviderReadiness(
  credentials: AdminSettings['credentials'],
): CalendarProviderReadiness {
  const has = (id: CredentialId) => credentials[id] !== 'missing';
  return {
    google: has('googleCalendarClientId') && has('googleCalendarClientSecret'),
    outlook: has('outlookClientId') && has('outlookClientSecret'),
  };
}

/** Which providers can make a whole video now: a saved key, or for OpenArt the CLI's sign-in on this server. */
export function videoProviderReadiness(): VideoProviderReadiness {
  const has = (id: CredentialId): boolean => Boolean(getCredential(id));
  return { runway: has('runway'), higgsfield: has('higgsfield'), fal: has('fal'), omni: has('gemini'), openart: openArtSignedIn() };
}

export function getAdminSettings(): AdminSettings {
  const { encryptedKeys, routing, elevenLabsVoiceId, geminiModels, providerModels, claudeCliModel, publishing, scheduling } = readSettings();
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
    scheduling,
    credentials,
    platformReadiness: computePlatformReadiness(credentials, publishing),
    videoProviders: videoProviderReadiness(),
    calendarProviderReadiness: computeCalendarProviderReadiness(credentials),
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
  const transport = raw.transport === undefined ? current.transport : raw.transport;
  if (transport !== 'direct' && transport !== 'zernio') return null;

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
    transport,
    youtubeDefaultPrivacy,
    tiktokDefaultMode,
    instagramUserId,
    facebookPageId,
    metaGraphVersion,
  };
}

/** The persisted shape: StoredSettings view with defaults applied, minus encryptedKeys. */
function persistable(settings: StoredSettings): Record<string, unknown> {
  const { encryptedKeys: _omit, ...rest } = settings;
  return rest;
}

/** Runs `edit` against the current merged settings inside the serialized write; null from edit rejects. */
function mutateStored(edit: (settings: StoredSettings) => boolean): Promise<boolean> {
  return mutateAdminSettings((current) => {
    const base = readSettingsFrom(current);
    return edit(base) ? persistable(base) : null;
  });
}

export async function updateProductionSettings(
  routing: unknown,
  voiceId: unknown,
  geminiModels?: unknown,
  publishing?: unknown,
  providerModels?: unknown,
  claudeCliModel?: unknown,
): Promise<boolean> {
  if (!routing || typeof routing !== 'object' || typeof voiceId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(voiceId)) {
    return false;
  }
  const models = geminiModels === undefined ? undefined : parseGeminiModels(geminiModels);
  if (models === null) return false;
  let cliModel: string | null | undefined = undefined;
  if (claudeCliModel !== undefined) {
    if (typeof claudeCliModel !== 'string') return false;
    const cleaned = claudeCliModel.trim();
    if (cleaned && !isValidLlmModelId(cleaned)) return false;
    cliModel = cleaned || null;
  }
  const values = routing as Record<string, unknown>;
  const keys = Object.keys(ROUTES) as (keyof typeof ROUTES)[];
  const optionalLegacyRoutes = new Set<keyof typeof ROUTES>(['parser', 'sceneClips']);
  if (keys.some((name) => {
    if (values[name] === undefined && optionalLegacyRoutes.has(name)) return false;
    if (name === 'sceneClips') return !isSceneClipsRoute(values[name]);
    return !(ROUTES[name].choices as readonly unknown[]).includes(values[name]);
  })) return false;
  return mutateStored((settings) => {
    const nextProviderModels =
      providerModels === undefined ? undefined : parseProviderModels(providerModels, settings.providerModels);
    if (nextProviderModels === null) return false;
    const nextPublishing = publishing === undefined ? settings.publishing : parsePublishingConfig(publishing, settings.publishing);
    if (nextPublishing === null) return false;
    // An omitted route keeps its current value, which for scene clips is already SCENE_CLIPS_ROUTE from the load.
    settings.routing = Object.fromEntries(
      keys.map((name) => [name, values[name] === undefined ? settings.routing[name] : values[name]]),
    ) as ProductionRouting;
    settings.elevenLabsVoiceId = voiceId;
    if (models) settings.geminiModels = models;
    if (nextProviderModels) settings.providerModels = nextProviderModels;
    if (cliModel !== undefined) {
      if (cliModel === null) delete settings.claudeCliModel;
      else settings.claudeCliModel = cliModel;
    }
    settings.publishing = nextPublishing;
    return true;
  });
}

export async function updateClaudeCliModel(model: unknown): Promise<boolean> {
  if (typeof model !== 'string') return false;
  const cleaned = model.trim();
  if (cleaned && !isValidLlmModelId(cleaned)) return false;
  return mutateStored((settings) => {
    if (cleaned) settings.claudeCliModel = cleaned;
    else delete settings.claudeCliModel;
    return true;
  });
}

export async function updateProviderModel(provider: LlmProviderId, model: unknown): Promise<boolean> {
  if (typeof model !== 'string') return false;
  const cleaned = model.trim();
  if (cleaned && !isValidLlmModelId(cleaned)) return false;
  return mutateStored((settings) => {
    if (cleaned) settings.providerModels[provider] = cleaned;
    else delete settings.providerModels[provider];
    return true;
  });
}

const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const TENANT_ID_RE = /^(?:common|consumers|organizations|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9][a-z0-9.-]{1,120})$/i;

function parsePreferredWindows(raw: unknown): PreferredPublishWindow[] | null {
  if (!Array.isArray(raw) || raw.length > 24) return null;
  const out: PreferredPublishWindow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim().length > 0 && rec.id.trim().length <= 64 ? rec.id.trim() : null;
    const label = typeof rec.label === 'string' && rec.label.trim().length > 0 && rec.label.trim().length <= 60 ? rec.label.trim() : null;
    const startTime = typeof rec.startTime === 'string' && TIME_HHMM_RE.test(rec.startTime) ? rec.startTime : null;
    const endTime = typeof rec.endTime === 'string' && TIME_HHMM_RE.test(rec.endTime) ? rec.endTime : null;
    if (!id || !label || !startTime || !endTime || endTime <= startTime) return null;
    if (!Array.isArray(rec.daysOfWeek) || rec.daysOfWeek.length === 0) return null;
    const days = Array.from(new Set(rec.daysOfWeek.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => a - b);
    if (days.length === 0) return null;
    const platforms = Array.isArray(rec.platforms)
      ? Array.from(new Set(rec.platforms.filter((p): p is PublishPlatformId => typeof p === 'string' && isPublishPlatform(p))))
      : [];
    out.push({ id, label, daysOfWeek: days, startTime, endTime, platforms });
  }
  return out;
}

function parseBlackoutDates(raw: unknown): BlackoutDateRule[] | null {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  const out: BlackoutDateRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim().length > 0 && rec.id.trim().length <= 64 ? rec.id.trim() : null;
    const date = typeof rec.date === 'string' && DATE_YMD_RE.test(rec.date) ? rec.date : null;
    const endDate = rec.endDate === undefined || rec.endDate === '' ? undefined : (typeof rec.endDate === 'string' && DATE_YMD_RE.test(rec.endDate) ? rec.endDate : null);
    const reason = typeof rec.reason === 'string' && rec.reason.trim().length > 0 && rec.reason.trim().length <= 120 ? rec.reason.trim() : null;
    const mode = rec.mode === 'warn' || rec.mode === 'block' ? rec.mode : null;
    if (!id || !date || endDate === null || !reason || !mode) return null;
    if (endDate && endDate < date) return null;
    out.push({ id, date, ...(endDate ? { endDate } : {}), reason, mode });
  }
  return out;
}

export function parseSchedulingConfig(input: unknown, current: SchedulingConfig): SchedulingConfig | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;

  const defaultTimezone = raw.defaultTimezone === undefined
    ? current.defaultTimezone
    : typeof raw.defaultTimezone === 'string' && isValidTimeZone(raw.defaultTimezone.trim())
      ? raw.defaultTimezone.trim()
      : null;
  if (!defaultTimezone) return null;

  const onTimeMode = raw.onTimeMode === undefined
    ? current.onTimeMode
    : raw.onTimeMode === 'minutes' || raw.onTimeMode === 'same_day'
      ? raw.onTimeMode
      : null;
  if (!onTimeMode) return null;

  const parseIntRange = (v: unknown, fallback: number, min: number, max: number): number | null => {
    if (v === undefined) return fallback;
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
  };

  const onTimeEarlyGraceMinutes = parseIntRange(raw.onTimeEarlyGraceMinutes, current.onTimeEarlyGraceMinutes, 0, 10080);
  const onTimeLateGraceMinutes = parseIntRange(raw.onTimeLateGraceMinutes, current.onTimeLateGraceMinutes, 0, 10080);
  const weeklyCadenceTarget = parseIntRange(raw.weeklyCadenceTarget, current.weeklyCadenceTarget, 1, 70);
  const twoWaySyncIntervalMinutes = parseIntRange(raw.twoWaySyncIntervalMinutes, current.twoWaySyncIntervalMinutes, 0, 1440);
  if (onTimeEarlyGraceMinutes === null || onTimeLateGraceMinutes === null || weeklyCadenceTarget === null || twoWaySyncIntervalMinutes === null) {
    return null;
  }

  let defaultReminderMinutes = current.defaultReminderMinutes;
  if (raw.defaultReminderMinutes !== undefined) {
    if (!Array.isArray(raw.defaultReminderMinutes) || raw.defaultReminderMinutes.length > 5) return null;
    const cleaned = raw.defaultReminderMinutes.filter(
      (m): m is number => typeof m === 'number' && Number.isInteger(m) && m >= 0 && m <= 40320,
    );
    if (cleaned.length !== raw.defaultReminderMinutes.length) return null;
    defaultReminderMinutes = Array.from(new Set(cleaned)).sort((a, b) => b - a);
  }

  const preferredWindows = raw.preferredWindows === undefined ? current.preferredWindows : parsePreferredWindows(raw.preferredWindows);
  if (!preferredWindows) return null;

  const blackoutDates = raw.blackoutDates === undefined ? current.blackoutDates : parseBlackoutDates(raw.blackoutDates);
  if (!blackoutDates) return null;

  const autoPublishEnabled = raw.autoPublishEnabled === undefined
    ? current.autoPublishEnabled
    : typeof raw.autoPublishEnabled === 'boolean' ? raw.autoPublishEnabled : null;
  const icalFeedEnabled = raw.icalFeedEnabled === undefined
    ? current.icalFeedEnabled
    : typeof raw.icalFeedEnabled === 'boolean' ? raw.icalFeedEnabled : null;
  if (autoPublishEnabled === null || icalFeedEnabled === null) return null;

  const outlookTenantId = raw.outlookTenantId === undefined
    ? current.outlookTenantId
    : typeof raw.outlookTenantId === 'string' && TENANT_ID_RE.test(raw.outlookTenantId.trim())
      ? raw.outlookTenantId.trim()
      : null;
  if (!outlookTenantId) return null;

  const calendarConflictStrategy = raw.calendarConflictStrategy === undefined
    ? current.calendarConflictStrategy
    : raw.calendarConflictStrategy === 'studio_wins'
      || raw.calendarConflictStrategy === 'calendar_wins'
      || raw.calendarConflictStrategy === 'flag_conflict'
      ? raw.calendarConflictStrategy
      : null;
  if (!calendarConflictStrategy) return null;

  return {
    defaultTimezone,
    onTimeMode,
    onTimeEarlyGraceMinutes,
    onTimeLateGraceMinutes,
    weeklyCadenceTarget,
    defaultReminderMinutes,
    preferredWindows,
    blackoutDates,
    autoPublishEnabled,
    outlookTenantId,
    icalFeedEnabled,
    twoWaySyncIntervalMinutes,
    calendarConflictStrategy,
  };
}

export async function updatePublishingSettings(publishing: unknown): Promise<boolean> {
  return mutateStored((settings) => {
    const parsed = parsePublishingConfig(publishing, settings.publishing);
    if (!parsed) return false;
    settings.publishing = parsed;
    return true;
  });
}

export async function updateSchedulingSettings(scheduling: unknown): Promise<boolean> {
  return mutateStored((settings) => {
    const parsed = parseSchedulingConfig(scheduling, settings.scheduling);
    if (!parsed) return false;
    settings.scheduling = parsed;
    return true;
  });
}
