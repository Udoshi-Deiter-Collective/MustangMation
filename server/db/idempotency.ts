import { createHash } from 'node:crypto';
import { canonicalJson } from '../../src/utils/itemFields';
import { toStorageError } from './errors';
import type { Sql } from './pool';

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export interface IdempotencySettings {
  ttlHours: number;
  lockSeconds: number;
  maxStoredBytes: number;
}

export interface IdempotencyRef {
  scope: string;
  key: string;
  requestHash: string;
}

export type BeginResult =
  | { state: 'new' }
  | { state: 'replay'; status: number; body: unknown }
  | { state: 'replay_unavailable'; status: number }
  | { state: 'in_progress' }
  | { state: 'mismatch' };

function clampedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw?.trim());
  return raw?.trim() && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function idempotencySettings(env: NodeJS.ProcessEnv = process.env): IdempotencySettings {
  return {
    ttlHours: clampedInt(env.IDEMPOTENCY_KEY_TTL_HOURS, 24, 1, 168),
    lockSeconds: clampedInt(env.IDEMPOTENCY_IN_PROGRESS_TIMEOUT_SECONDS, 900, 30, 3600),
    maxStoredBytes: clampedInt(env.IDEMPOTENCY_MAX_STORED_KB, 512, 16, 8192) * 1024,
  };
}

export function hashRequest(method: string, path: string, body: unknown): string {
  return createHash('sha256').update(`${method.toUpperCase()}\n${path}\n${canonicalJson(body ?? null)}`).digest('hex');
}

interface KeyRow {
  request_hash: string;
  state: 'in_progress' | 'completed';
  response_status: number | null;
  response_body: unknown;
  locked: boolean;
}

export async function beginIdempotent(sql: Sql, ref: IdempotencyRef, settings: IdempotencySettings = idempotencySettings()): Promise<BeginResult> {
  try {
    return await sql.begin(async (tx): Promise<BeginResult> => {
      await tx`delete from studio.idempotency_keys where scope = ${ref.scope} and key = ${ref.key} and expires_at < now()`;
      const inserted = await tx`
        insert into studio.idempotency_keys (scope, key, request_hash, state, locked_until, expires_at)
        values (${ref.scope}, ${ref.key}, ${ref.requestHash}, 'in_progress',
          now() + ${settings.lockSeconds} * interval '1 second', now() + ${settings.ttlHours} * interval '1 hour')
        on conflict (scope, key) do nothing
        returning key`;
      if (inserted.length > 0) return { state: 'new' };
      const rows = await tx<KeyRow[]>`
        select request_hash, state, response_status, response_body, locked_until > now() as locked
        from studio.idempotency_keys where scope = ${ref.scope} and key = ${ref.key} for update`;
      const row = rows[0];
      // Deleted between the insert conflict and the select (swept): retry as a fresh key.
      if (!row) {
        await tx`
          insert into studio.idempotency_keys (scope, key, request_hash, state, locked_until, expires_at)
          values (${ref.scope}, ${ref.key}, ${ref.requestHash}, 'in_progress',
            now() + ${settings.lockSeconds} * interval '1 second', now() + ${settings.ttlHours} * interval '1 hour')
          on conflict (scope, key) do nothing`;
        return { state: 'new' };
      }
      if (row.request_hash !== ref.requestHash) return { state: 'mismatch' };
      if (row.state === 'completed') {
        const status = row.response_status ?? 200;
        const body = row.response_body;
        if (body && typeof body === 'object' && (body as { __notReplayable?: unknown }).__notReplayable === true) {
          return { state: 'replay_unavailable', status };
        }
        return { state: 'replay', status, body };
      }
      if (row.locked) return { state: 'in_progress' };
      await tx`
        update studio.idempotency_keys set locked_until = now() + ${settings.lockSeconds} * interval '1 second'
        where scope = ${ref.scope} and key = ${ref.key}`;
      return { state: 'new' };
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function completeIdempotent(
  sql: Sql,
  ref: IdempotencyRef,
  status: number,
  body: unknown,
  settings: IdempotencySettings = idempotencySettings(),
): Promise<void> {
  try {
    const serialized = JSON.stringify(body ?? null);
    const stored = Buffer.byteLength(serialized) > settings.maxStoredBytes ? { __notReplayable: true } : JSON.parse(serialized);
    await sql`
      update studio.idempotency_keys
      set state = 'completed', response_status = ${status}, response_body = ${sql.json(stored)}
      where scope = ${ref.scope} and key = ${ref.key} and request_hash = ${ref.requestHash}`;
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function extendIdempotentLock(sql: Sql, ref: IdempotencyRef, settings: IdempotencySettings = idempotencySettings()): Promise<boolean> {
  try {
    const rows = await sql`
      update studio.idempotency_keys set locked_until = now() + ${settings.lockSeconds} * interval '1 second'
      where scope = ${ref.scope} and key = ${ref.key} and request_hash = ${ref.requestHash} and state = 'in_progress'
      returning key`;
    return rows.length > 0;
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function releaseIdempotent(sql: Sql, ref: IdempotencyRef): Promise<void> {
  try {
    await sql`
      delete from studio.idempotency_keys
      where scope = ${ref.scope} and key = ${ref.key} and request_hash = ${ref.requestHash} and state = 'in_progress'`;
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function sweepExpiredIdempotencyKeys(sql: Sql): Promise<number> {
  try {
    const rows = await sql`delete from studio.idempotency_keys where expires_at < now() returning key`;
    return rows.length;
  } catch (err) {
    throw toStorageError(err);
  }
}
