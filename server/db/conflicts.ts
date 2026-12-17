import { describeField, describeItem } from '../../src/utils/itemFields';
import type { ItemId, ItemKind, WorkspaceData } from '../../src/types/storage';

export interface ConflictRef { kind: ItemKind; id: ItemId; field: string }

export class ConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'EDIT_CONFLICT';
  readonly retryable = false;
  constructor(message: string, readonly details: { conflicts: ConflictRef[] }) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class RejectedWriteError extends Error {
  readonly statusCode = 400;
  readonly code = 'INVALID_ITEM';
  constructor(message: string, readonly details: { kind: ItemKind; id: ItemId; problems: string[] }) {
    super(message);
    this.name = 'RejectedWriteError';
  }
}

export function conflictMessage(conflicts: ConflictRef[], data?: Pick<WorkspaceData, 'topics' | 'pillars'>): string {
  const groups = new Map<string, { ref: ConflictRef; fields: string[] }>();
  for (const c of conflicts) {
    const key = `${c.kind}:${c.id}`;
    const group = groups.get(key) ?? { ref: c, fields: [] };
    group.fields.push(describeField(c.kind, c.field));
    groups.set(key, group);
  }
  const all = [...groups.values()];
  const sentences = all.slice(0, 3).map(({ ref, fields }) =>
    `Someone else changed ${describeItem(ref.kind, ref.id, data)} (${[...new Set(fields)].join(', ')}) since it was read.`);
  if (all.length > 3) sentences.push(`and ${all.length - 3} more.`);
  return `${sentences.join(' ')} Re-read the item and try again.`;
}
