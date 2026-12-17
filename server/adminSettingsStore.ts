import fs from 'node:fs';
import { getSql, type Sql } from './db/pool';
import { StartupRefusal, StorageUnavailableError, toStorageError } from './db/errors';
import { getLogger, logSwallowedError } from './logger';
import { resolveConfinedPath } from './storage';

/** The persisted partial: everything the legacy file held except encryptedKeys. */
export type SavedSettings = Record<string, unknown>;

export interface AdminSnapshot {
  settings: SavedSettings;
  credentials: Record<string, string>;
  initialized: boolean;
}

const EMPTY: AdminSnapshot = Object.freeze({ settings: Object.freeze({}), credentials: Object.freeze({}), initialized: false }) as AdminSnapshot;
let snapshot: AdminSnapshot = EMPTY;
let timer: NodeJS.Timeout | null = null;

const CREDENTIAL_ID_RE = /^[A-Za-z][A-Za-z0-9]{1,63}$/;
const CIPHERTEXT_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MIN_CIPHERTEXT = 40;

/** Test-only seam to prove the migration transaction rolls back as a unit. */
export const adminMigrationTestHooks: { afterCredentialInsert?: (index: number) => void } = {};

export function readAdminSnapshot(): AdminSnapshot {
  return snapshot;
}

function refreshMsFromEnv(): number {
  const raw = process.env.ADMIN_SETTINGS_REFRESH_MS?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? Math.min(600000, Math.max(1000, Math.trunc(value))) : 5000;
}

async function load(sql: Sql): Promise<AdminSnapshot> {
  const settingsRows = await sql<{ value: SavedSettings }[]>`select value from studio.admin_settings where id = 1`;
  const credentialRows = await sql<{ credential_id: string; ciphertext: string }[]>`
    select credential_id, ciphertext from studio.admin_credentials`;
  const credentials: Record<string, string> = {};
  for (const row of credentialRows) credentials[row.credential_id] = row.ciphertext;
  return Object.freeze({
    settings: Object.freeze({ ...(settingsRows[0]?.value ?? {}) }),
    credentials: Object.freeze(credentials),
    initialized: true,
  }) as AdminSnapshot;
}

export async function refreshAdminSettings(sql: Sql = getSql()): Promise<void> {
  try {
    snapshot = await load(sql);
  } catch (err) {
    // Stale settings are safer than none; the next tick retries.
    logSwallowedError(toStorageError(err), 'admin settings refresh failed');
  }
}

export function stopAdminSettingsRefresh(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function initAdminSettings(sql: Sql = getSql(), opts: { refreshMs?: number } = {}): Promise<void> {
  stopAdminSettingsRefresh();
  try {
    snapshot = await load(sql);
  } catch (err) {
    throw toStorageError(err);
  }
  const every = opts.refreshMs ?? refreshMsFromEnv();
  if (every > 0) {
    timer = setInterval(() => void refreshAdminSettings(sql), every);
    timer.unref();
  }
}

function assertInitialized(): void {
  if (!snapshot.initialized) throw new StorageUnavailableError();
}

/** Returns false when the mutator rejects the change (null); otherwise persists atomically. */
export async function mutateAdminSettings(
  mutator: (current: SavedSettings) => SavedSettings | null,
  sql: Sql = getSql(),
): Promise<boolean> {
  assertInitialized();
  let changed = false;
  try {
    await sql.begin(async (tx) => {
      await tx`insert into studio.admin_settings (id, value) values (1, '{}'::jsonb) on conflict (id) do nothing`;
      const rows = await tx<{ value: SavedSettings }[]>`select value from studio.admin_settings where id = 1 for update`;
      const next = mutator({ ...(rows[0]?.value ?? {}) });
      if (next === null) return;
      await tx`update studio.admin_settings set value = ${tx.json(next as never)}, version = version + 1, updated_at = now() where id = 1`;
      changed = true;
    });
  } catch (err) {
    throw toStorageError(err);
  }
  if (changed) await refreshAdminSettings(sql);
  return changed;
}

export async function writeCredentialCiphertext(id: string, ciphertext: string | null, sql: Sql = getSql()): Promise<void> {
  assertInitialized();
  try {
    if (ciphertext === null) {
      await sql`delete from studio.admin_credentials where credential_id = ${id}`;
    } else {
      await sql`
        insert into studio.admin_credentials (credential_id, ciphertext) values (${id}, ${ciphertext})
        on conflict (credential_id) do update set ciphertext = excluded.ciphertext, updated_at = now()`;
    }
  } catch (err) {
    throw toStorageError(err);
  }
  await refreshAdminSettings(sql);
}

export function resetAdminSettingsCacheForTests(): void {
  stopAdminSettingsRefresh();
  snapshot = EMPTY;
}

const FILE = 'admin-settings.json';

/** Copies the legacy file into PostgreSQL once; ciphertext is moved verbatim and never decrypted. */
export async function migrateAdminSettingsFile(sql: Sql, dataDir: string): Promise<{ migrated: boolean; renamedTo?: string }> {
  const file = resolveConfinedPath(dataDir, FILE);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { migrated: false };
    throw new StartupRefusal(`DATA_DIR/${FILE} could not be read. Fix its permissions, then start the studio again. The file was not changed.`, { file: FILE });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new StartupRefusal(`DATA_DIR/${FILE} is not valid JSON. Fix or restore it, then start the studio again. The file was not changed.`, { file: FILE });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new StartupRefusal(`DATA_DIR/${FILE} is not a settings object. Fix or restore it, then start the studio again. The file was not changed.`, { file: FILE });
  }
  const { encryptedKeys, ...settings } = parsed as Record<string, unknown>;
  const keys = encryptedKeys ?? {};
  if (typeof keys !== 'object' || Array.isArray(keys) || keys === null) {
    throw new StartupRefusal(`DATA_DIR/${FILE} has an invalid credential section. The file was not changed.`, { file: FILE });
  }
  const entries = Object.entries(keys as Record<string, unknown>);
  for (const [id, value] of entries) {
    if (!CREDENTIAL_ID_RE.test(id) || typeof value !== 'string' || value.length < MIN_CIPHERTEXT || !CIPHERTEXT_RE.test(value)) {
      throw new StartupRefusal(`Credential "${id.slice(0, 64)}" in ${FILE} is not valid stored ciphertext. The file was not changed.`, { file: FILE });
    }
  }
  try {
    await sql.begin(async (tx) => {
      const existing = await tx`select 1 from studio.admin_settings where id = 1`;
      if (existing.length > 0) {
        getLogger().warn({ file: FILE }, 'admin settings already migrated; finishing rename of the leftover file');
        return;
      }
      await tx`insert into studio.admin_settings (id, value) values (1, ${tx.json(settings as never)})`;
      let index = 0;
      for (const [id, value] of entries) {
        await tx`insert into studio.admin_credentials (credential_id, ciphertext) values (${id}, ${value as string})`;
        adminMigrationTestHooks.afterCredentialInsert?.(index);
        index += 1;
      }
    });
  } catch (err) {
    throw toStorageError(err);
  }
  const renamedTo = resolveConfinedPath(dataDir, `admin-settings.migrated-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.renameSync(file, renamedTo);
  getLogger().info({ credentials: entries.length }, 'admin settings migrated to PostgreSQL');
  return { migrated: true, renamedTo };
}
