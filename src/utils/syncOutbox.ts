import type { ItemId, ItemKind, ItemWrite } from '../types/storage';

/**
 * Per-page storage of everything a page has not yet saved: the keyed batches waiting to be (re)sent, the unsent edits
 * made since, the conflict drafts and the notices the editor has not dismissed. Each page writes only its own record,
 * so two tabs can never delete or overwrite each other's work. A record is handed over ("adopted") to another page
 * only when its owner released it (page closed or reloaded) or stopped writing its heartbeat (crash).
 */

export const OUTBOX_KEY_PREFIX = 'mustangmation_studio_outbox_v3:';
/** Storage keys of the pre-review single-slot format, read once and migrated. */
export const LEGACY_PENDING_KEY = 'mustangmation_studio_pending_v2';
export const LEGACY_DRAFTS_KEY = 'mustangmation_studio_drafts_v1';
/** Hidden tabs can have their timers throttled to once a minute, so staleness must allow several missed beats. */
export const OUTBOX_HEARTBEAT_MS = 30_000;
export const OUTBOX_STALE_MS = 3 * 60_000;

export type SyncStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key'> & { readonly length: number };

export interface ConflictDraft {
  id: string;
  kind: ItemKind;
  itemId: ItemId;
  field: string;
  label: string;
  fieldLabel: string;
  yours?: unknown;
  theirs?: unknown;
  base?: unknown;
  reason: 'conflict' | 'rejected' | 'deleted';
  message?: string;
  createdAt: string;
}

/** A notice that stays until the editor dismisses it. */
export interface SyncAlert {
  id: string;
  message: string;
  correlationId?: string;
}

/** `replayed`: restored from storage, so its results may predate the snapshot this page loaded. */
export interface PendingBatch {
  key: string;
  writes: ItemWrite[];
  replayed?: boolean;
}

export interface OutboxRecord {
  v: 3;
  owner: string;
  updatedAt: number;
  released: boolean;
  queue: PendingBatch[];
  unsent: ItemWrite[];
  drafts: ConflictDraft[];
  alerts: SyncAlert[];
}

export interface Adopted {
  queue: PendingBatch[];
  unsent: ItemWrite[];
  drafts: ConflictDraft[];
  alerts: SyncAlert[];
}

export const outboxKey = (owner: string): string => `${OUTBOX_KEY_PREFIX}${owner}`;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function isWrite(value: unknown): value is ItemWrite {
  return isObject(value) && (value.op === 'create' || value.op === 'update' || value.op === 'delete') && typeof value.kind === 'string';
}

function asBatch(value: unknown): PendingBatch | null {
  if (!isObject(value) || typeof value.key !== 'string' || value.key.length === 0 || !Array.isArray(value.writes)) return null;
  const writes = value.writes.filter(isWrite);
  return writes.length > 0 ? { key: value.key, writes } : null;
}

function asDrafts(value: unknown): ConflictDraft[] {
  if (!Array.isArray(value)) return [];
  return value.filter((d): d is ConflictDraft => isObject(d) && typeof d.id === 'string' && typeof d.kind === 'string');
}

function asAlerts(value: unknown): SyncAlert[] {
  if (!Array.isArray(value)) return [];
  return value.filter((a): a is SyncAlert => isObject(a) && typeof a.id === 'string' && typeof a.message === 'string');
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function readOutbox(storage: SyncStorage, key: string): OutboxRecord | null {
  const parsed = parseJson(storage.getItem(key));
  if (!isObject(parsed) || parsed.v !== 3 || typeof parsed.owner !== 'string') return null;
  return {
    v: 3,
    owner: parsed.owner,
    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    released: parsed.released === true,
    queue: Array.isArray(parsed.queue) ? parsed.queue.map(asBatch).filter((b): b is PendingBatch => b !== null) : [],
    unsent: Array.isArray(parsed.unsent) ? parsed.unsent.filter(isWrite) : [],
    drafts: asDrafts(parsed.drafts),
    alerts: asAlerts(parsed.alerts),
  };
}

export function isEmptyOutbox(record: Pick<OutboxRecord, 'queue' | 'unsent' | 'drafts' | 'alerts'>): boolean {
  return record.queue.length === 0 && record.unsent.length === 0 && record.drafts.length === 0 && record.alerts.length === 0;
}

/** Writes (or, when empty, removes) this page's record. Throws when the browser refuses the write (quota, privacy mode). */
export function writeOutbox(storage: SyncStorage, record: OutboxRecord): void {
  const key = outboxKey(record.owner);
  if (isEmptyOutbox(record)) storage.removeItem(key);
  else storage.setItem(key, JSON.stringify(record));
}

function outboxKeys(storage: SyncStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(OUTBOX_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

/**
 * Takes over every record whose page is gone (released, or silent for longer than OUTBOX_STALE_MS) plus the legacy
 * single-slot keys, removing them from storage. A live page's record is never touched.
 */
export function adoptOutboxes(storage: SyncStorage, self: string, now: number, opts: { includeOwn?: boolean } = {}): Adopted {
  const adopted: Adopted = { queue: [], unsent: [], drafts: [], alerts: [] };
  for (const key of outboxKeys(storage)) {
    const own = key === outboxKey(self);
    if (own && !opts.includeOwn) continue;
    const record = readOutbox(storage, key);
    if (!record) continue;
    if (!own && !record.released && now - record.updatedAt <= OUTBOX_STALE_MS) continue;
    adopted.queue.push(...record.queue);
    adopted.unsent.push(...record.unsent);
    adopted.drafts.push(...record.drafts);
    adopted.alerts.push(...record.alerts);
    storage.removeItem(key);
  }
  const legacyBatch = asBatch(parseJson(storage.getItem(LEGACY_PENDING_KEY)));
  if (legacyBatch) adopted.queue.push(legacyBatch);
  adopted.drafts.push(...asDrafts(parseJson(storage.getItem(LEGACY_DRAFTS_KEY))));
  storage.removeItem(LEGACY_PENDING_KEY);
  storage.removeItem(LEGACY_DRAFTS_KEY);
  adopted.queue = adopted.queue.map((batch) => ({ ...batch, replayed: true }));
  return adopted;
}
