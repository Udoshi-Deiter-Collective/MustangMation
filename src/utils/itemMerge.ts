import type { FieldChange, FieldConflict, ItemId, ItemKind, ItemWrite } from '../types/storage';
import {
  IDENTITY_FIELDS, ITEM_FIELD, LWW_FIELDS, SERVER_OWNED_FIELDS, STRIPPED_FIELDS, applyFieldUpdates, diffItem, isUnsafeFieldName,
  readField, stableEqual, stripStrippedFields,
} from './itemFields';

/** What the store currently holds for an item. A deleted item keeps a tombstone (value null). */
export interface StoredItemState { value: unknown | null; version: number; deleted: boolean }

export type MergeOutcome =
  | { status: 'applied'; value: unknown; deleted: boolean }
  | { status: 'unchanged' }
  | { status: 'conflict'; conflicts: FieldConflict[]; merged: unknown | null }
  | { status: 'rejected'; error: string };

function isLive(current: StoredItemState | null): current is StoredItemState {
  return current !== null && !current.deleted && current.value !== null && current.value !== undefined;
}

function rejectionFor(kind: ItemKind, changes: FieldChange[], expect: ReadonlyArray<{ field: string }>): string | null {
  for (const { field } of [...changes, ...expect]) {
    if (isUnsafeFieldName(field)) return `The field name "${field}" is not allowed.`;
  }
  for (const change of changes) {
    if (change.field === ITEM_FIELD) return 'Use create or delete to add or remove an item.';
    if (IDENTITY_FIELDS[kind].includes(change.field)) return 'The item identity cannot be changed.';
    if (SERVER_OWNED_FIELDS[kind].includes(change.field)) {
      return `"${change.field}" is recorded by the server and cannot be written directly.`;
    }
  }
  return null;
}

function rowsByPlatform(value: unknown): Map<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const rows = new Map<string, unknown>();
  for (const row of value as unknown[]) {
    const platform = typeof row === 'object' && row !== null ? (row as { platform?: unknown }).platform : undefined;
    if (typeof platform !== 'string' || rows.has(platform)) return null;
    rows.set(platform, row);
  }
  return rows;
}

/**
 * Telemetry rows belong to different platforms, and the server fills them in while an editor may be typing in another.
 * Merges them row by row; null (a normal conflict) when both sides changed the same platform.
 */
function mergeTelemetryRows(base: unknown, next: unknown, current: unknown): unknown[] | null {
  const [b, n, c] = [rowsByPlatform(base), rowsByPlatform(next), rowsByPlatform(current)];
  if (!b || !n || !c) return null;
  const merged: unknown[] = [];
  for (const platform of new Set([...c.keys(), ...n.keys()])) {
    const [was, mine, theirs] = [b.get(platform), n.get(platform), c.get(platform)];
    const keepTheirs = stableEqual(was, mine) || stableEqual(mine, theirs);
    if (!keepTheirs && !stableEqual(was, theirs)) return null;
    const row = keepTheirs ? theirs : mine;
    if (row !== undefined) merged.push(row);
  }
  return merged;
}

function mergeFields(
  kind: ItemKind,
  id: ItemId,
  current: StoredItemState,
  changes: FieldChange[],
  expect: ReadonlyArray<{ field: string; base?: unknown }>,
): MergeOutcome {
  const rejected = rejectionFor(kind, changes, expect);
  if (rejected) return { status: 'rejected', error: rejected };
  const lww = LWW_FIELDS[kind];
  const stripped = STRIPPED_FIELDS[kind];
  const applied: FieldChange[] = [];
  const conflicts: FieldConflict[] = [];
  const conflicted = new Set<string>();
  for (const change of changes) {
    if (stripped.includes(change.field)) continue;
    const cur = readField(kind, id, current.value, change.field);
    if (stableEqual(cur, change.next)) continue;
    if (lww.includes(change.field) || stableEqual(cur, change.base)) {
      applied.push(change);
      continue;
    }
    const mergedRows = change.field === 'stage5.telemetry' ? mergeTelemetryRows(change.base, change.next, cur) : null;
    if (mergedRows) {
      applied.push({ ...change, next: mergedRows });
      continue;
    }
    conflicted.add(change.field);
    const conflict: FieldConflict = { field: change.field };
    if (change.next !== undefined) conflict.yours = change.next;
    if (cur !== undefined) conflict.theirs = cur;
    if (change.base !== undefined) conflict.base = change.base;
    conflicts.push(conflict);
  }
  for (const expectation of expect) {
    if (conflicted.has(expectation.field)) continue;
    const cur = readField(kind, id, current.value, expectation.field);
    if (stableEqual(cur, expectation.base)) continue;
    conflicted.add(expectation.field);
    const conflict: FieldConflict = { field: expectation.field };
    if (cur !== undefined) conflict.theirs = cur;
    if (expectation.base !== undefined) conflict.base = expectation.base;
    conflicts.push(conflict);
  }
  if (conflicts.length > 0) {
    return { status: 'conflict', conflicts, merged: applyFieldUpdates(kind, id, current.value, applied) };
  }
  if (applied.length === 0) return { status: 'unchanged' };
  return { status: 'applied', value: applyFieldUpdates(kind, id, current.value, applied), deleted: false };
}

export function mergeItem(kind: ItemKind, id: ItemId, current: StoredItemState | null, write: ItemWrite): MergeOutcome {
  if (write.op === 'delete') {
    if (!isLive(current)) return { status: 'unchanged' };
    if (current.version === write.baseVersion) return { status: 'applied', value: null, deleted: true };
    return {
      status: 'conflict',
      conflicts: [{ field: ITEM_FIELD, yours: null, theirs: current.value }],
      merged: current.value,
    };
  }

  if (write.op === 'create') {
    const value = stripStrippedFields(kind, write.value);
    const created = diffItem(kind, id, null, value, { includeServerOwned: true });
    const unsafe = created.find((change) => isUnsafeFieldName(change.field));
    if (unsafe) return { status: 'rejected', error: `The field name "${unsafe.field}" is not allowed.` };
    const owned = created.filter((change) => SERVER_OWNED_FIELDS[kind].includes(change.field));
    if (owned.length > 0) {
      return { status: 'rejected', error: `"${owned[0].field}" is recorded by the server and cannot be written directly.` };
    }
    if (!isLive(current)) return { status: 'applied', value, deleted: false };
    return mergeFields(kind, id, current, diffItem(kind, id, null, value), []);
  }

  if (!isLive(current)) {
    return { status: 'conflict', conflicts: [{ field: ITEM_FIELD, theirs: null }], merged: null };
  }
  return mergeFields(kind, id, current, write.changes, write.expect ?? []);
}

/**
 * Re-applies an editor's unsynced local edits (base -> local) on top of the latest server copy, field by field.
 * Fields only the editor changed are kept, fields only the server changed are taken, and fields both changed
 * differently are returned as conflicts with the server value kept.
 */
export function rebaseItem(
  kind: ItemKind,
  id: ItemId,
  base: unknown | null,
  local: unknown | null,
  server: unknown | null,
): { value: unknown | null; conflicts: FieldConflict[] } {
  if (local === null && base !== null) {
    if (server === null || stableEqual(server, base)) return { value: null, conflicts: [] };
    return { value: server, conflicts: [{ field: ITEM_FIELD, yours: null, theirs: server, base }] };
  }
  const changes = diffItem(kind, id, base, local);
  if (changes.length === 0) return { value: server, conflicts: [] };
  if (server === null) return { value: null, conflicts: [{ field: ITEM_FIELD, yours: local, theirs: null }] };
  const outcome = mergeFields(kind, id, { value: server, version: 0, deleted: false }, changes, []);
  if (outcome.status === 'applied') return { value: outcome.value, conflicts: [] };
  if (outcome.status === 'conflict') return { value: outcome.merged, conflicts: outcome.conflicts };
  return { value: server, conflicts: [] };
}
