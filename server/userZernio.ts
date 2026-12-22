import type { PublishPlatformId } from '../src/types/admin';
import type { ZernioAccountSummary, ZernioConnectionStatus } from '../src/types/auth';
import {
  currentSettingsKey, decryptCredential, encryptCredential, getAdminSettings, getPublishingConfig, settingsKeyForWrite,
} from './adminSettings';
import { StartupRefusal } from './db/errors';
import { getSql, type Sql, type TxSql } from './db/pool';
import { publishError, type FetchLike } from './publishers/types';
import { listZernioAccounts, type ZernioAccount, type ZernioConnection } from './publishers/zernioClient';

const PLATFORMS: readonly PublishPlatformId[] = ['youtube', 'tiktok', 'instagram', 'facebook'];
const ACCOUNT_ID_RE = /^[0-9a-f]{24}$/;

export type ZernioAccountIds = Partial<Record<PublishPlatformId, string>>;

interface ConnectionRow {
  ciphertext: string;
  account_ids: Record<string, unknown>;
  accounts: ZernioAccountSummary[];
  checked_at: Date;
}

/** Binds each ciphertext to its user, so a row copied to another user cannot be decrypted. */
export function userZernioAad(userId: string): string {
  return `user-zernio:${userId}`;
}

function isPlatform(value: string): value is PublishPlatformId {
  return (PLATFORMS as readonly string[]).includes(value);
}

/** Keeps only the active accounts the studio can publish to, with bounded text. */
function summarize(accounts: readonly ZernioAccount[]): ZernioAccountSummary[] {
  return accounts.flatMap((a) => {
    if (a.isActive === false || !isPlatform(a.platform) || !ACCOUNT_ID_RE.test(a._id)) return [];
    const name = [a.username, a.displayName].find((v) => typeof v === 'string' && v.trim());
    return [{ id: a._id, platform: a.platform, label: (name ?? a._id).trim().slice(0, 120) }];
  });
}

/** Well-formed choices, including one whose account has since disappeared: publishing must then fail, not switch accounts. */
function storedChoices(raw: Record<string, unknown>): ZernioAccountIds {
  return Object.fromEntries(
    Object.entries(raw).filter(([platform, id]) => isPlatform(platform) && typeof id === 'string' && ACCOUNT_ID_RE.test(id)),
  );
}

function connectedChoices(raw: Record<string, unknown>, accounts: readonly ZernioAccountSummary[]): ZernioAccountIds {
  return Object.fromEntries(
    Object.entries(raw).filter(([platform, id]) => accounts.some((a) => a.platform === platform && a.id === id)),
  );
}

async function readRow(userId: string, sql: Sql | TxSql): Promise<ConnectionRow | null> {
  const [row] = await sql<ConnectionRow[]>`
    select c.ciphertext, c.account_ids, c.accounts, c.checked_at
    from studio.user_zernio_connections c join studio.users u on u.id = c.user_id
    where c.user_id = ${userId} and u.status = 'active'`;
  return row ?? null;
}

function decryptKey(userId: string, ciphertext: string): string {
  try {
    return decryptCredential(userZernioAad(userId), ciphertext, currentSettingsKey());
  } catch {
    throw publishError(503, 'Your saved Zernio key could not be read. Enter it again in Account → Zernio.');
  }
}

/** The active user's own connection, or null. There is deliberately no shared, environment or admin fallback. */
export async function getZernioConnection(userId: string, sql: Sql = getSql()): Promise<ZernioConnection | null> {
  const row = await readRow(userId, sql);
  if (!row) return null;
  return { apiKey: decryptKey(userId, row.ciphertext), accountIds: storedChoices(row.account_ids) };
}

/** Production refuses to start when a user's key does not open with the settings key, as for admin credentials. */
export async function assertUserZernioKeysReadable(sql: Sql = getSql()): Promise<void> {
  if (process.env.NODE_ENV !== 'production') return;
  const rows = await sql<{ user_id: string; ciphertext: string }[]>`select user_id, ciphertext from studio.user_zernio_connections`;
  const key = currentSettingsKey();
  for (const row of rows) {
    try {
      decryptCredential(userZernioAad(row.user_id), row.ciphertext, key);
    } catch {
      throw new StartupRefusal(`The Zernio key saved by user ${row.user_id} does not decrypt with STUDIO_SETTINGS_KEY. Install the key that was in use when it was saved.`);
    }
  }
}

export async function requireZernioConnection(userId: string | null | undefined): Promise<ZernioConnection> {
  const connection = userId ? await getZernioConnection(userId) : null;
  if (!connection) throw publishError(400, 'Connect your Zernio account in Account → Zernio before publishing.');
  return connection;
}

export async function getZernioStatus(userId: string, sql: Sql = getSql()): Promise<ZernioConnectionStatus> {
  const row = await readRow(userId, sql);
  const inUse = getPublishingConfig().transport === 'zernio';
  if (!row) return { connected: false, inUse, accounts: [], accountIds: {}, checkedAt: null };
  return {
    connected: true, inUse, accounts: row.accounts,
    accountIds: storedChoices(row.account_ids), checkedAt: row.checked_at.toISOString(),
  };
}

/** Saves a key already proven against Zernio. Existing choices survive only if the new key also sees those accounts. */
export async function saveZernioConnection(
  userId: string, apiKey: string, accounts: readonly ZernioAccount[], onCommit?: (tx: TxSql) => Promise<void>,
): Promise<void> {
  const ciphertext = encryptCredential(userZernioAad(userId), apiKey, settingsKeyForWrite());
  const summary = summarize(accounts);
  await getSql().begin(async (tx) => {
    const [existing] = await tx<{ account_ids: Record<string, unknown> }[]>`
      select account_ids from studio.user_zernio_connections where user_id = ${userId} for update`;
    const accountIds = connectedChoices(existing?.account_ids ?? {}, summary);
    await tx`
      insert into studio.user_zernio_connections (user_id, ciphertext, accounts, account_ids)
      values (${userId}, ${ciphertext}, ${tx.json(summary as never)}, ${tx.json(accountIds as never)})
      on conflict (user_id) do update
      set ciphertext = excluded.ciphertext, accounts = excluded.accounts, account_ids = excluded.account_ids,
          checked_at = now(), updated_at = now()`;
    await onCommit?.(tx);
  });
}

/** Re-reads the connected accounts from Zernio. A key replaced meanwhile wins over this result. */
export async function refreshZernioConnection(userId: string, fetchFn: FetchLike): Promise<void> {
  const sql = getSql();
  const row = await readRow(userId, sql);
  if (!row) throw publishError(400, 'Connect your Zernio account first.');
  const accounts = summarize(await listZernioAccounts(fetchFn, decryptKey(userId, row.ciphertext)));
  await sql`
    update studio.user_zernio_connections
    set accounts = ${sql.json(accounts as never)}, checked_at = now(), updated_at = now()
    where user_id = ${userId} and ciphertext = ${row.ciphertext}`;
}

/** False when a choice is not one of the user's own connected accounts. */
export async function setZernioAccountIds(userId: string, accountIds: ZernioAccountIds): Promise<boolean> {
  return getSql().begin(async (tx) => {
    const [row] = await tx<{ accounts: ZernioAccountSummary[] }[]>`
      select accounts from studio.user_zernio_connections where user_id = ${userId} for update`;
    if (!row || Object.keys(connectedChoices(accountIds, row.accounts)).length !== Object.keys(accountIds).length) return false;
    await tx`update studio.user_zernio_connections set account_ids = ${tx.json(accountIds as never)}, updated_at = now() where user_id = ${userId}`;
    return true;
  });
}

export async function deleteZernioConnection(userId: string, onCommit?: (tx: TxSql) => Promise<void>): Promise<void> {
  await getSql().begin(async (tx) => {
    const removed = await tx`delete from studio.user_zernio_connections where user_id = ${userId} returning user_id`;
    if (removed.length > 0) await onCommit?.(tx);
  });
}

/** Matches publish: a chosen account that is still connected, or exactly one connected account on that platform. */
function usablePlatform(status: ZernioConnectionStatus, platform: PublishPlatformId): boolean {
  const accounts = status.accounts.filter((a) => a.platform === platform);
  const chosen = status.accountIds[platform];
  return chosen ? accounts.some((a) => a.id === chosen) : accounts.length === 1;
}

/** Platforms the user has set up in Zernio that cannot publish until they choose or reconnect an account. */
export async function platformsNeedingAttention(userId: string): Promise<PublishPlatformId[]> {
  const status = await getZernioStatus(userId);
  return PLATFORMS.filter((p) =>
    !usablePlatform(status, p) && (Boolean(status.accountIds[p]) || status.accounts.some((a) => a.platform === p)));
}

/** Studio-wide readiness for the direct APIs; the caller's own connected accounts under Zernio. */
export async function platformReadinessFor(userId: string | null | undefined): Promise<Record<PublishPlatformId, boolean>> {
  if (getPublishingConfig().transport !== 'zernio') return getAdminSettings().platformReadiness;
  const status = userId ? await getZernioStatus(userId) : null;
  const usable = (platform: PublishPlatformId): boolean => status !== null && usablePlatform(status, platform);
  return { youtube: usable('youtube'), tiktok: usable('tiktok'), instagram: usable('instagram'), facebook: usable('facebook') };
}
