import fs from 'node:fs';
import { canonicalJson } from '../src/utils/itemFields';
import { FIRST_START_LOCK } from './db/locks';
import { getSql, type Sql, type TxSql } from './db/pool';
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

/** Test-only seam: runs after a refresh has read the database and before it may apply the result. */
export const adminRefreshTestHooks: { afterLoad?: (generation: number) => Promise<void> } = {};

// Every load gets a generation when it starts; a result is applied only if no later-started load was applied first,
// so a slow periodic tick can never put back the values a mutation's own refresh just replaced.
let issuedGeneration = 0;
let appliedGeneration = 0;

export function readAdminSnapshot(): AdminSnapshot {
  return snapshot;
}

function refreshMsFromEnv(): number {
  const raw = process.env.ADMIN_SETTINGS_REFRESH_MS?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? Math.min(600000, Math.max(1000, Math.trunc(value))) : 5000;
}

async function load(sql: Sql): Promise<AdminSnapshot> {
  // One snapshot for both tables, so settings and credentials always come from the same moment.
  const { settingsRows, credentialRows } = await sql.begin('isolation level repeatable read read only', async (tx) => ({
    settingsRows: await tx<{ value: SavedSettings }[]>`select value from studio.admin_settings where id = 1`,
    credentialRows: await tx<{ credential_id: string; ciphertext: string }[]>`select credential_id, ciphertext from studio.admin_credentials`,
  }));
  const credentials: Record<string, string> = {};
  for (const row of credentialRows) credentials[row.credential_id] = row.ciphertext;
  return Object.freeze({
    settings: Object.freeze({ ...(settingsRows[0]?.value ?? {}) }),
    credentials: Object.freeze(credentials),
    initialized: true,
  }) as AdminSnapshot;
}

async function loadAndApply(sql: Sql): Promise<void> {
  issuedGeneration += 1;
  const generation = issuedGeneration;
  const next = await load(sql);
  await adminRefreshTestHooks.afterLoad?.(generation);
  if (generation > appliedGeneration) {
    appliedGeneration = generation;
    snapshot = next;
  }
}

export async function refreshAdminSettings(sql: Sql = getSql()): Promise<void> {
  try {
    await loadAndApply(sql);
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
    await loadAndApply(sql);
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

export async function writeCredentialCiphertext(
  id: string, ciphertext: string | null, sql: Sql = getSql(), opts: { onCommit?: (tx: TxSql) => Promise<void> } = {},
): Promise<void> {
  assertInitialized();
  try {
    // One transaction so an audit write that fails leaves the credential untouched.
    await sql.begin(async (tx) => {
      if (ciphertext === null) {
        await tx`delete from studio.admin_credentials where credential_id = ${id}`;
      } else {
        await tx`
          insert into studio.admin_credentials (credential_id, ciphertext) values (${id}, ${ciphertext})
          on conflict (credential_id) do update set ciphertext = excluded.ciphertext, updated_at = now()`;
      }
      await opts.onCommit?.(tx);
    });
  } catch (err) {
    throw toStorageError(err);
  }
  await refreshAdminSettings(sql);
}

/** Re-encrypts every stored credential from oldKey to newKey in one transaction; any failure changes nothing. */
export async function rotateStoredCredentials(sql: Sql, params: {
  oldKey: Buffer; newKey: Buffer;
  decrypt: (id: string, ciphertext: string, key: Buffer) => string;
  encrypt: (id: string, value: string, key: Buffer) => string;
  onCommit?: (tx: TxSql, count: number) => Promise<void>;
}): Promise<number> {
  const { oldKey, newKey, decrypt, encrypt, onCommit } = params;
  const count = await sql.begin(async (tx) => {
    const rows = await tx<{ credential_id: string; ciphertext: string }[]>`
      select credential_id, ciphertext from studio.admin_credentials order by credential_id for update`;
    const next: { id: string; ciphertext: string; value: string }[] = [];
    for (const row of rows) {
      let value: string;
      try {
        value = decrypt(row.credential_id, row.ciphertext, oldKey);
      } catch {
        throw new Error(`Credential "${row.credential_id}" cannot be decrypted with the current key. Nothing was changed.`);
      }
      next.push({ id: row.credential_id, value, ciphertext: encrypt(row.credential_id, value, newKey) });
    }
    for (const item of next) {
      await tx`update studio.admin_credentials set ciphertext = ${item.ciphertext}, updated_at = now() where credential_id = ${item.id}`;
    }
    const check = await tx<{ credential_id: string; ciphertext: string }[]>`
      select credential_id, ciphertext from studio.admin_credentials order by credential_id`;
    for (const row of check) {
      const original = next.find((n) => n.id === row.credential_id);
      let ok = false;
      try {
        ok = original !== undefined && decrypt(row.credential_id, row.ciphertext, newKey) === original.value;
      } catch { ok = false; }
      if (!ok) throw new Error(`Credential "${row.credential_id}" failed verification with the new key. Nothing was changed.`);
    }
    // Also rotate any encrypted calendar connection OAuth tokens in the same atomic transaction.
    const [{ hasCalTable }] = await tx<{ hasCalTable: boolean }[]>`
      select to_regclass('studio.calendar_connections') is not null as "hasCalTable"`;
    let rotatedCalTokens = 0;
    if (hasCalTable) {
      const calRows = await tx<{ id: string; access_token_ciphertext: string | null; refresh_token_ciphertext: string | null }[]>`
        select id, access_token_ciphertext, refresh_token_ciphertext
        from studio.calendar_connections
        where access_token_ciphertext is not null or refresh_token_ciphertext is not null
        order by id for update`;
      for (const row of calRows) {
        let nextAccess = row.access_token_ciphertext;
        let nextRefresh = row.refresh_token_ciphertext;
        if (row.access_token_ciphertext) {
          const aad = `cal:${row.id}:access`;
          let plain: string;
          try { plain = decrypt(aad, row.access_token_ciphertext, oldKey); }
          catch { throw new Error(`Calendar connection "${row.id}" access token cannot be decrypted with the current key. Nothing was changed.`); }
          nextAccess = encrypt(aad, plain, newKey);
          if (decrypt(aad, nextAccess, newKey) !== plain) throw new Error(`Calendar connection "${row.id}" access token failed verification.`);
          rotatedCalTokens += 1;
        }
        if (row.refresh_token_ciphertext) {
          const aad = `cal:${row.id}:refresh`;
          let plain: string;
          try { plain = decrypt(aad, row.refresh_token_ciphertext, oldKey); }
          catch { throw new Error(`Calendar connection "${row.id}" refresh token cannot be decrypted with the current key. Nothing was changed.`); }
          nextRefresh = encrypt(aad, plain, newKey);
          if (decrypt(aad, nextRefresh, newKey) !== plain) throw new Error(`Calendar connection "${row.id}" refresh token failed verification.`);
          rotatedCalTokens += 1;
        }
        await tx`update studio.calendar_connections
          set access_token_ciphertext = ${nextAccess}, refresh_token_ciphertext = ${nextRefresh}, updated_at = now()
          where id = ${row.id}`;
      }
    }
    // Per-user Zernio keys share the settings key, so they rotate in the same transaction.
    let rotatedUserKeys = 0;
    const [{ hasUserKeys }] = await tx<{ hasUserKeys: boolean }[]>`
      select to_regclass('studio.user_zernio_connections') is not null as "hasUserKeys"`;
    if (hasUserKeys) {
      const userRows = await tx<{ user_id: string; ciphertext: string }[]>`
        select user_id, ciphertext from studio.user_zernio_connections order by user_id for update`;
      for (const row of userRows) {
        const aad = `user-zernio:${row.user_id}`;
        let plain: string;
        try { plain = decrypt(aad, row.ciphertext, oldKey); }
        catch { throw new Error(`Zernio key of user "${row.user_id}" cannot be decrypted with the current key. Nothing was changed.`); }
        const next = encrypt(aad, plain, newKey);
        if (decrypt(aad, next, newKey) !== plain) throw new Error(`Zernio key of user "${row.user_id}" failed verification. Nothing was changed.`);
        await tx`update studio.user_zernio_connections set ciphertext = ${next}, updated_at = now() where user_id = ${row.user_id}`;
        rotatedUserKeys += 1;
      }
    }
    const total = check.length + rotatedCalTokens + rotatedUserKeys;
    await onCommit?.(tx, total);
    return total;
  });
  return count as number;
}

/**
 * After an ambiguous rotation failure (for example the connection dropped while COMMIT was in flight): did the database
 * end up on the new key? True when the rotation's audit row exists or any stored credential decrypts with the new key.
 * Throws when the database cannot be read, so the caller keeps the new key file (WR-A05).
 */
export async function rotationCommitted(sql: Sql, params: {
  newKey: Buffer; newKeyId: string; decrypt: (id: string, ciphertext: string, key: Buffer) => string;
}): Promise<boolean> {
  const audited = await sql<{ n: number }[]>`
    select count(*)::int as n from studio.audit_events
    where action = 'settings.key_rotated' and outcome = 'success' and details ->> 'newKeyId' = ${params.newKeyId}`;
  if (audited[0].n > 0) return true;
  const rows = await sql<{ credential_id: string; ciphertext: string }[]>`select credential_id, ciphertext from studio.admin_credentials`;
  return rows.some((row) => {
    try {
      params.decrypt(row.credential_id, row.ciphertext, params.newKey);
      return true;
    } catch {
      return false;
    }
  });
}

export function resetAdminSettingsCacheForTests(): void {
  stopAdminSettingsRefresh();
  snapshot = EMPTY;
  // Loads still in flight from before the reset must not repopulate the cache.
  appliedGeneration = issuedGeneration;
  adminRefreshTestHooks.afterLoad = undefined;
}

const FILE = 'admin-settings.json';

function renameAside(file: string, dataDir: string, label: 'migrated' | 'superseded'): string | undefined {
  const target = resolveConfinedPath(dataDir, `admin-settings.${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  try {
    fs.renameSync(file, target);
    return target;
  } catch (err) {
    // Another process booting at the same moment already moved it.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/**
 * Copies the legacy file into PostgreSQL once; ciphertext is moved verbatim and never decrypted. Runs under
 * FIRST_START_LOCK so a server and an mcp-stdio process booting together cannot both import (or both rename). The
 * file is renamed "migrated" only when its content is what the database holds (this run imported it, or an earlier
 * run did and was interrupted before the rename); a different file is set aside as "superseded" and never loaded.
 */
export async function migrateAdminSettingsFile(
  sql: Sql, dataDir: string,
): Promise<{ migrated: boolean; renamedTo?: string; superseded?: boolean }> {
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
  let outcome: 'imported' | 'already-imported' | 'superseded';
  try {
    outcome = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${FIRST_START_LOCK})`;
      const inserted = await tx`insert into studio.admin_settings (id, value) values (1, ${tx.json(settings as never)})
        on conflict (id) do nothing returning id`;
      if (inserted.length === 0) {
        const [row] = await tx<{ value: unknown }[]>`select value from studio.admin_settings where id = 1`;
        const creds = await tx<{ credential_id: string; ciphertext: string }[]>`select credential_id, ciphertext from studio.admin_credentials`;
        const stored = Object.fromEntries(creds.map((c) => [c.credential_id, c.ciphertext]));
        const same = canonicalJson(row?.value ?? {}) === canonicalJson(settings)
          && canonicalJson(stored) === canonicalJson(Object.fromEntries(entries));
        return same ? 'already-imported' as const : 'superseded' as const;
      }
      let index = 0;
      for (const [id, value] of entries) {
        await tx`insert into studio.admin_credentials (credential_id, ciphertext) values (${id}, ${value as string})`;
        adminMigrationTestHooks.afterCredentialInsert?.(index);
        index += 1;
      }
      return 'imported' as const;
    });
  } catch (err) {
    throw toStorageError(err);
  }
  if (outcome === 'superseded') {
    const renamedTo = renameAside(file, dataDir, 'superseded');
    getLogger().warn(
      { file: FILE },
      'admin-settings.json differs from the settings already in the database; it was not loaded and was renamed to '
        + 'admin-settings.superseded-<timestamp>.json. Re-enter any settings or keys you still need in Admin.',
    );
    return { migrated: false, superseded: true, ...(renamedTo ? { renamedTo } : {}) };
  }
  const renamedTo = renameAside(file, dataDir, 'migrated');
  if (outcome === 'already-imported') {
    getLogger().info({ file: FILE }, 'admin settings were already migrated; finished renaming the leftover file');
    return { migrated: false, ...(renamedTo ? { renamedTo } : {}) };
  }
  getLogger().info({ credentials: entries.length }, 'admin settings migrated to PostgreSQL');
  return { migrated: true, ...(renamedTo ? { renamedTo } : {}) };
}
