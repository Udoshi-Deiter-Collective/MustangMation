import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CREDENTIALS, GEMINI_MODEL_ID_RE, GEMINI_MODELS, ROUTES,
  type AdminSettings, type CredentialId, type GeminiModelKind, type GeminiModelSetting, type ProductionRouting,
} from '../src/types/admin';
import { ensureDirSync, getDataDir } from './storage';

const DEFAULT_ROUTING: ProductionRouting = {
  script: 'gemini', storyboard: 'gemini', sceneClips: 'studio', voiceover: 'studio', captions: 'studio', publishing: 'gemini',
};
const DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb';

interface StoredSettings {
  routing: ProductionRouting;
  elevenLabsVoiceId: string;
  geminiModels: Partial<Record<GeminiModelKind, string>>;
  encryptedKeys: Partial<Record<CredentialId, string>>;
}

function readSettings(): StoredSettings {
  const defaults = {
    routing: { ...DEFAULT_ROUTING, voiceover: environmentCredential('gemini') ? 'gemini' as const : 'studio' as const },
    elevenLabsVoiceId: DEFAULT_VOICE,
    geminiModels: {},
    encryptedKeys: {},
  };
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(getDataDir(), 'admin-settings.json'), 'utf8')) as Partial<StoredSettings>;
    return { ...defaults, ...saved, routing: { ...defaults.routing, ...saved.routing }, geminiModels: { ...saved.geminiModels } };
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

function environmentCredential(id: CredentialId) {
  const value = process.env[CREDENTIALS[id].env]?.trim();
  return value && value !== 'MY_GEMINI_API_KEY' ? value : undefined;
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

export function getAdminSettings(): AdminSettings {
  const { encryptedKeys, routing, elevenLabsVoiceId, geminiModels } = readSettings();
  const credentials = Object.fromEntries(
    (Object.keys(CREDENTIALS) as CredentialId[]).map((id) =>
      [id, encryptedKeys[id] ? 'saved' : environmentCredential(id) ? 'environment' : 'missing']),
  ) as AdminSettings['credentials'];
  const models = Object.fromEntries(
    (Object.keys(GEMINI_MODELS) as GeminiModelKind[]).map((kind) => [kind, resolveModel(kind, geminiModels[kind])]),
  ) as AdminSettings['geminiModels'];
  return { routing, elevenLabsVoiceId, geminiModels: models, credentials };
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

export function updateProductionSettings(routing: unknown, voiceId: unknown, geminiModels?: unknown) {
  if (!routing || typeof routing !== 'object' || typeof voiceId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(voiceId)) {
    return false;
  }
  const models = geminiModels === undefined ? undefined : parseGeminiModels(geminiModels);
  if (models === null) return false;
  const values = routing as Record<string, unknown>;
  const keys = Object.keys(ROUTES) as (keyof typeof ROUTES)[];
  if (keys.some((name) => !(ROUTES[name].choices as readonly unknown[]).includes(values[name]))) return false;
  const settings = readSettings();
  settings.routing = Object.fromEntries(keys.map((name) => [name, values[name]])) as ProductionRouting;
  settings.elevenLabsVoiceId = voiceId;
  if (models) settings.geminiModels = models;
  saveSettings(settings);
  return true;
}
