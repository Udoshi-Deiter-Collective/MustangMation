import fs from 'node:fs';
import { BACKUP_LOCK } from './db/locks';
import type { Sql } from './db/pool';
import { sweepExpiredIdempotencyKeys } from './db/idempotency';
import { writeWorkspaceBackupIn } from './db/workspaceExport';
import { currentCursor } from './db/workspaceRepository';
import { getLogger, logSwallowedError } from './logger';
import { WORKSPACE_BACKUP_RE, resolveConfinedPath } from './storage';

const FIRST_RUN_DELAY_MS = 5_000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

function nonNegativeIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** Deletes the oldest scheduled backups beyond `limit`. Pre-import snapshots and other files never match. */
export function pruneScheduledBackups(dataDir: string, limit: number): string[] {
  const dir = resolveConfinedPath(dataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  const names = fs.readdirSync(dir).filter((name) => WORKSPACE_BACKUP_RE.test(name)).sort();
  const doomed = names.slice(0, Math.max(0, names.length - limit));
  for (const name of doomed) fs.rmSync(resolveConfinedPath(dir, name), { force: true });
  return doomed;
}

/**
 * Writes one Export-format backup when data changed since the last one. The advisory lock keeps several server
 * processes from writing the same backup; the loser skips instead of waiting. Everything runs on the one connection
 * the transaction holds (a second pooled connection would deadlock with DATABASE_POOL_MAX=1), and REPEATABLE READ
 * makes the cursor and the exported data one consistent snapshot.
 */
export async function runScheduledBackup(sql: Sql, dataDir: string): Promise<{ written: string | null }> {
  try {
    const written = await sql.begin('isolation level repeatable read', async (tx) => {
      const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${BACKUP_LOCK}) as locked`;
      if (!locked) return null;
      const cursor = await currentCursor(tx);
      const [meta] = await tx<{ value: { cursor?: string } }[]>`select value from studio.studio_meta where key = 'last_backup_cursor'`;
      if (meta?.value?.cursor === cursor) return null;
      const { filename } = await writeWorkspaceBackupIn(tx, dataDir, 'scheduled');
      await tx`insert into studio.studio_meta (key, value) values ('last_backup_cursor', ${tx.json({ cursor })})
        on conflict (key) do update set value = excluded.value, updated_at = now()`;
      return filename;
    });
    if (written) pruneScheduledBackups(dataDir, nonNegativeIntegerEnv('WORKSPACE_BACKUP_LIMIT', 48));
    return { written };
  } catch (err) {
    logSwallowedError(err, 'scheduled workspace backup failed');
    return { written: null };
  }
}

export function startBackupScheduler(sql: Sql, dataDir: string): () => void {
  const intervalSeconds = nonNegativeIntegerEnv('WORKSPACE_BACKUP_INTERVAL_SECONDS', 300);
  const limit = nonNegativeIntegerEnv('WORKSPACE_BACKUP_LIMIT', 48);
  if (intervalSeconds === 0 || limit === 0) {
    getLogger().info('scheduled workspace backups are disabled');
    return () => {};
  }
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    void runScheduledBackup(sql, dataDir).finally(() => { running = false; });
  };
  const first = setTimeout(tick, FIRST_RUN_DELAY_MS);
  const timer = setInterval(tick, intervalSeconds * 1000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export function startIdempotencySweep(sql: Sql): () => void {
  const timer = setInterval(() => {
    sweepExpiredIdempotencyKeys(sql).catch((err: unknown) => logSwallowedError(err, 'idempotency key sweep failed'));
  }, SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
