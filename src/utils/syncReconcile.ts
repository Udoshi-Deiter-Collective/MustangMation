import type { FieldChange, FieldConflict, ItemWrite, WorkspaceData } from '../types/storage';
import { ITEM_FIELD, applyFieldUpdates, diffItem, readField, stableEqual } from './itemFields';
import { rebaseItem } from './itemMerge';
import { itemValue, setItemValue } from './workspaceDiff';

/** Field-level changes a write carries; a create is every field of the new value. */
function writeChanges(write: ItemWrite): FieldChange[] {
  if (write.op === 'update') return write.changes;
  if (write.op === 'create') return diffItem(write.kind, write.id, null, write.value);
  return [];
}

/**
 * What this client should treat as the agreed copy of an item once the server answered `write`: the fields the server
 * took hold the value this client sent, the others keep the base the write was formed against. Rebasing local edits
 * on this (not on the pre-write baseline) means a field the editor kept typing in during the save is a plain local
 * change, never a conflict with the editor's own earlier value, while a field the server refused still clashes with
 * whatever the server holds.
 */
export function sentBase(write: ItemWrite, baseItem: unknown | null, server: unknown | null): unknown | null {
  if (write.op === 'delete' || server === null) return baseItem;
  const changes = writeChanges(write);
  const taken = (change: FieldChange) => stableEqual(readField(write.kind, write.id, server, change.field), change.next);
  if (write.op === 'create') {
    // All of it landed: the stored copy (with its identity fields) is exactly what was sent.
    if (changes.every(taken)) return server;
    const landed = changes.filter(taken);
    return landed.length === 0 ? baseItem : applyFieldUpdates(write.kind, write.id, baseItem, landed);
  }
  const updates = changes.map((change): FieldChange => {
    if (taken(change)) return change;
    const rollback: FieldChange = { field: change.field };
    if (change.base !== undefined) rollback.next = change.base;
    return rollback;
  });
  return applyFieldUpdates(write.kind, write.id, baseItem, updates);
}

export interface Rollback {
  /** The item value to keep locally. */
  value: unknown | null;
  /** One entry per refused change that was rolled back; these become "Not saved" drafts. */
  drafted: FieldConflict[];
}

/**
 * Undoes a refused write on the editor's current copy of the item, touching only the fields that write carried.
 * Edits to other fields, and fields the editor already changed again since the write was formed, are kept.
 */
export function rollbackWrite(write: ItemWrite, localItem: unknown | null, baseItem: unknown | null): Rollback {
  if (write.op === 'delete') {
    if (localItem !== null) return { value: localItem, drafted: [] };
    return { value: baseItem, drafted: [{ field: ITEM_FIELD, yours: null }] };
  }
  if (write.op === 'create') {
    // The draft holds the newest copy so nothing typed after the save started is lost.
    return { value: null, drafted: [{ field: ITEM_FIELD, yours: localItem ?? write.value }] };
  }
  if (localItem === null) {
    return { value: null, drafted: write.changes.map((change) => conflictFor(change)) };
  }
  const reverted: FieldChange[] = [];
  const drafted: FieldConflict[] = [];
  for (const change of write.changes) {
    const current = readField(write.kind, write.id, localItem, change.field);
    // Changed again after the write was formed: that newer value is the editor's intent and is sent next.
    if (!stableEqual(current, change.next)) continue;
    const rollback: FieldChange = { field: change.field };
    if (change.base !== undefined) rollback.next = change.base;
    reverted.push(rollback);
    drafted.push(conflictFor(change));
  }
  const value = reverted.length === 0 ? localItem : applyFieldUpdates(write.kind, write.id, localItem, reverted);
  return { value, drafted };
}

function conflictFor(change: FieldChange): FieldConflict {
  const conflict: FieldConflict = { field: change.field };
  if (change.next !== undefined) conflict.yours = change.next;
  if (change.base !== undefined) conflict.base = change.base;
  return conflict;
}

/**
 * Shows a not-yet-confirmed write in the editor's copy (a batch kept across a reload). Result handling rebases on what
 * was sent, so the copy must already contain it; the server still decides, and a clash comes back as a draft.
 */
export function applyWriteOptimistic(local: WorkspaceData, write: ItemWrite): WorkspaceData {
  if (write.op === 'delete') return setItemValue(local, write.kind, write.id, null, 'end');
  if (write.op === 'create') {
    if (itemValue(local, write.kind, write.id) !== null) return local;
    return setItemValue(local, write.kind, write.id, write.value, write.placement ?? 'end');
  }
  const current = itemValue(local, write.kind, write.id);
  if (current === null) return local;
  return setItemValue(local, write.kind, write.id, applyFieldUpdates(write.kind, write.id, current, write.changes), 'end');
}

export interface IntentResult {
  local: WorkspaceData;
  conflicts: FieldConflict[];
  /** True when the item no longer exists, so the conflicts are "deleted by someone else". */
  missing: boolean;
}

/**
 * Re-applies an unsent edit kept from an earlier page (reload, closed tab) onto the current copy, field by field,
 * against the base it was made from: fields nobody else changed take the edit, fields changed differently by someone
 * else keep theirs and return a conflict. `knownVersion` is the server version this page holds for the item.
 */
export function rebaseIntent(local: WorkspaceData, write: ItemWrite, knownVersion: number | undefined): IntentResult {
  const current = itemValue(local, write.kind, write.id);
  if (write.op === 'delete') {
    if (current === null) return { local, conflicts: [], missing: false };
    if (knownVersion !== undefined && knownVersion !== write.baseVersion) {
      return { local, conflicts: [{ field: ITEM_FIELD, yours: null, theirs: current }], missing: false };
    }
    return { local: setItemValue(local, write.kind, write.id, null, 'end'), conflicts: [], missing: false };
  }
  if (write.op === 'create') {
    // Not on the server yet (only this browser's unconfirmed copy, if any): the newest local value simply wins.
    if (current === null || knownVersion === undefined) {
      return { local: setItemValue(local, write.kind, write.id, write.value, write.placement ?? 'end'), conflicts: [], missing: false };
    }
    const rebased = rebaseItem(write.kind, write.id, null, write.value, current);
    return { local: setItemValue(local, write.kind, write.id, rebased.value, 'end'), conflicts: rebased.conflicts, missing: false };
  }
  if (current === null) return { local, conflicts: write.changes.map((change) => conflictFor(change)), missing: true };
  const base = applyFieldUpdates(write.kind, write.id, current, write.changes.map((change) => {
    const rollback: FieldChange = { field: change.field };
    if (change.base !== undefined) rollback.next = change.base;
    return rollback;
  }));
  const mine = applyFieldUpdates(write.kind, write.id, current, write.changes);
  const rebased = rebaseItem(write.kind, write.id, base, mine, current);
  return { local: setItemValue(local, write.kind, write.id, rebased.value, 'end'), conflicts: rebased.conflicts, missing: false };
}
