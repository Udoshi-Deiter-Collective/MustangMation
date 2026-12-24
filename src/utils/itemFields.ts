import type { ItemId, ItemKind, FieldChange, SectionName, WorkspaceData } from '../types/storage';

/*
 * Field model shared by the browser, the server routes and MCP. An item (topic, pillar, run, workspace section) is
 * flattened into named fields so two writers changing different fields of the same item can be merged (D-07).
 * Everything here is pure and immutable.
 */

export const ITEM_FIELD = '$item';
export const LIST_FIELD = '$list';
export const RUN_STAGE_KEYS = ['stage2', 'stage3', 'stage4', 'stage5'] as const;

export const IDENTITY_FIELDS: Record<ItemKind, readonly string[]> = {
  topic: ['id'], pillar: ['id'], run: ['topicId'], section: [],
};

/** Never part of the field model: embedded audio is stored outside the item. */
export const STRIPPED_FIELDS: Record<ItemKind, readonly string[]> = {
  topic: [], pillar: [], run: ['stage4.ttsAudioBase64'], section: [],
};

/** Recorded by the server only; writes naming these fields are rejected. */
export const SERVER_OWNED_FIELDS: Record<ItemKind, readonly string[]> = {
  topic: [], pillar: [], run: ['stage5.receipts', 'claimAcknowledgements'], section: [],
};

/**
 * Bounded, intentional exception to "same field, different value = conflict" (D-07): derived bookkeeping that is
 * rewritten wholesale by queue renumbering, so the latest writer wins. Do not extend without a decision.
 */
export const LWW_FIELDS: Record<ItemKind, readonly string[]> = {
  run: ['updatedAt'], topic: ['priority', 'bumpedReason'], pillar: ['topicRange'], section: [],
};

export type ListMode = 'member' | 'keyed' | 'whole';

/** Names that reach Object.prototype when used as a property key (SEC-02-02). Never valid in a field name. */
export const UNSAFE_FIELD_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** True when any part of a field name (`a`, `stage.sub`, `has:phrase`, `id:key`) is a prototype-bearing key. */
export function isUnsafeFieldName(field: string): boolean {
  const body = field.startsWith('has:') ? field.slice(4) : field.startsWith('id:') ? field.slice(3) : field;
  return body.split('.').some((segment) => UNSAFE_FIELD_KEYS.has(segment));
}

/** Defines an own property, so even a "__proto__" key can never swap the target's prototype. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Far beyond any studio item (about a dozen levels), and far below the depth where canonicalize or JSON.stringify
 * would overflow the stack. Hostile input (SEC-02-01) gets a typed 400 instead of a RangeError.
 */
export const MAX_CANONICAL_DEPTH = 512;

export class JsonTooDeepError extends Error {
  readonly statusCode = 400;
  readonly code = 'JSON_TOO_DEEP';
  constructor(limit: number) {
    super(`The request is nested too deeply (more than ${limit} levels).`);
    this.name = 'JsonTooDeepError';
  }
}

export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  return JSON.stringify(canonicalize(value, 1));
}

function canonicalize(value: unknown, depth: number): unknown {
  const container = Array.isArray(value) || isPlainObject(value);
  if (container && depth > MAX_CANONICAL_DEPTH) throw new JsonTooDeepError(MAX_CANONICAL_DEPTH);
  if (Array.isArray(value)) return value.map((entry) => (entry === undefined ? null : canonicalize(entry, depth + 1)));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) setOwn(out, key, canonicalize(value[key], depth + 1));
    }
    return out;
  }
  return value;
}

export function stableEqual(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

function hasKey(value: unknown, key: string): boolean {
  return isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, key);
}

/** How a list section is split into fields, given every list that will be compared (null/undefined are ignored). */
export function listMode(section: SectionName | string, ...lists: unknown[]): ListMode {
  const provided = lists.filter((list) => list !== null && list !== undefined);
  if (section === 'banList') {
    const ok = provided.every((list) => Array.isArray(list)
      && list.every((entry) => typeof entry === 'string')
      && new Set(list).size === list.length);
    return ok ? 'member' : 'whole';
  }
  const keyed = provided.every((list) => {
    if (!Array.isArray(list)) return false;
    const ids = new Set<string>();
    for (const entry of list) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || entry.id === '') return false;
      if (ids.has(entry.id)) return false;
      ids.add(entry.id);
    }
    return true;
  });
  return keyed ? 'keyed' : 'whole';
}

function isListSection(kind: ItemKind, id: ItemId): boolean {
  return kind === 'section' && id !== 'monetization';
}

export function fieldsOf(kind: ItemKind, id: ItemId, value: unknown, mode?: ListMode): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  if (value === null || value === undefined) return fields;
  if (isListSection(kind, id)) {
    if (!Array.isArray(value)) return fields;
    const effective = mode ?? listMode(String(id), value);
    if (effective === 'member') for (const phrase of value as string[]) fields.set(`has:${phrase}`, true);
    else if (effective === 'keyed') for (const entry of value as Array<{ id: string }>) fields.set(`id:${entry.id}`, entry);
    else fields.set(LIST_FIELD, value);
    return fields;
  }
  if (!isPlainObject(value)) return fields;
  const identity = IDENTITY_FIELDS[kind];
  const stripped = STRIPPED_FIELDS[kind];
  for (const [key, entry] of Object.entries(value)) {
    if (identity.includes(key) || entry === undefined) continue;
    if (kind === 'run' && (RUN_STAGE_KEYS as readonly string[]).includes(key) && isPlainObject(entry)) {
      for (const [sub, subValue] of Object.entries(entry)) {
        const name = `${key}.${sub}`;
        if (subValue !== undefined && !stripped.includes(name)) fields.set(name, subValue);
      }
    } else {
      fields.set(key, entry);
    }
  }
  return fields;
}

/** Reads one field straight from an item value; works for any list mode so a writer and the store may differ. */
export function readField(kind: ItemKind, id: ItemId, value: unknown, field: string): unknown {
  if (value === null || value === undefined) return undefined;
  if (isListSection(kind, id)) {
    if (!Array.isArray(value)) return undefined;
    if (field === LIST_FIELD) return value;
    if (field.startsWith('has:')) return (value as unknown[]).includes(field.slice(4)) ? true : undefined;
    if (field.startsWith('id:')) {
      const key = field.slice(3);
      return (value as unknown[]).find((entry) => isPlainObject(entry) && entry.id === key);
    }
    return undefined;
  }
  if (!isPlainObject(value)) return undefined;
  const dot = field.indexOf('.');
  if (kind === 'run' && dot > 0) {
    const stage = field.slice(0, dot);
    if ((RUN_STAGE_KEYS as readonly string[]).includes(stage)) {
      const holder = value[stage];
      return isPlainObject(holder) ? holder[field.slice(dot + 1)] : undefined;
    }
  }
  return hasKey(value, field) ? value[field] : undefined;
}

function insertMember(list: unknown[], entry: unknown, after: string | null | undefined, startCount: { n: number }, positionOf: (candidate: unknown) => string): void {
  if (after === null) {
    list.splice(startCount.n, 0, entry);
    startCount.n += 1;
    return;
  }
  if (after !== undefined) {
    const index = list.findIndex((candidate) => positionOf(candidate) === after);
    if (index >= 0) {
      list.splice(index + 1, 0, entry);
      return;
    }
  }
  list.push(entry);
}

function applyListUpdates(id: SectionName, current: unknown, updates: FieldChange[]): unknown[] {
  let list: unknown[] = Array.isArray(current) ? [...current] : [];
  const startCount = { n: 0 };
  for (const update of updates) {
    if (update.field === LIST_FIELD) {
      list = Array.isArray(update.next) ? [...update.next] : [];
    } else if (update.field.startsWith('has:')) {
      const phrase = update.field.slice(4);
      if (update.next === undefined) list = list.filter((entry) => entry !== phrase);
      else if (!list.includes(phrase)) insertMember(list, phrase, update.after, startCount, (c) => `has:${String(c)}`);
    } else if (update.field.startsWith('id:')) {
      const key = update.field.slice(3);
      const index = list.findIndex((entry) => isPlainObject(entry) && entry.id === key);
      if (update.next === undefined) {
        if (index >= 0) list.splice(index, 1);
      } else if (index >= 0) {
        list[index] = update.next;
      } else {
        insertMember(list, update.next, update.after, startCount, (c) => (isPlainObject(c) ? `id:${String(c.id)}` : ''));
      }
    }
  }
  return list;
}

export function applyFieldUpdates(kind: ItemKind, id: ItemId, current: unknown | null, updates: FieldChange[]): unknown {
  if (isListSection(kind, id)) return applyListUpdates(id as SectionName, current, updates);
  const result: Record<string, unknown> = isPlainObject(current) ? { ...current } : {};
  for (const update of updates) {
    const dot = update.field.indexOf('.');
    const stageKey = dot > 0 ? update.field.slice(0, dot) : '';
    if (kind === 'run' && (RUN_STAGE_KEYS as readonly string[]).includes(stageKey)) {
      const sub = update.field.slice(dot + 1);
      const stage: Record<string, unknown> = isPlainObject(result[stageKey]) ? { ...(result[stageKey] as Record<string, unknown>) } : {};
      if (update.next === undefined) delete stage[sub];
      else setOwn(stage, sub, update.next);
      if (Object.keys(stage).length === 0) delete result[stageKey];
      else setOwn(result, stageKey, stage);
    } else if (update.next === undefined) {
      delete result[update.field];
    } else {
      setOwn(result, update.field, update.next);
    }
  }
  return result;
}

export function stripStrippedFields<T>(kind: ItemKind, value: T): T {
  if (kind !== 'run' || !isPlainObject(value)) return value;
  const stage4 = (value as Record<string, unknown>).stage4;
  if (!isPlainObject(stage4) || !hasKey(stage4, 'ttsAudioBase64')) return value;
  const { ttsAudioBase64: _dropped, ...rest } = stage4;
  void _dropped;
  return { ...(value as Record<string, unknown>), stage4: rest } as T;
}

export function diffItem(
  kind: ItemKind,
  id: ItemId,
  base: unknown | null,
  next: unknown | null,
  opts: { includeServerOwned?: boolean } = {},
): FieldChange[] {
  const mode = isListSection(kind, id) ? listMode(String(id), base, next) : undefined;
  const baseFields = fieldsOf(kind, id, base, mode);
  const nextFields = fieldsOf(kind, id, next, mode);
  const skip = (field: string): boolean =>
    IDENTITY_FIELDS[kind].includes(field)
    || STRIPPED_FIELDS[kind].includes(field)
    || (!opts.includeServerOwned && SERVER_OWNED_FIELDS[kind].includes(field));
  const names = [...new Set([...baseFields.keys(), ...nextFields.keys()])].filter((name) => !skip(name));
  const ordered = mode ? [
    ...[...baseFields.keys()].filter((name) => !nextFields.has(name)),
    ...[...nextFields.keys()],
  ].filter((name) => names.includes(name)) : names.sort();
  const nextOrder = [...nextFields.keys()];
  const changes: FieldChange[] = [];
  for (const field of ordered) {
    const b = baseFields.get(field);
    const n = nextFields.get(field);
    if (stableEqual(b, n)) continue;
    const change: FieldChange = { field };
    if (b !== undefined) change.base = b;
    if (n !== undefined) change.next = n;
    if (mode && mode !== 'whole' && b === undefined && n !== undefined) {
      const at = nextOrder.indexOf(field);
      change.after = at > 0 ? nextOrder[at - 1] : null;
    }
    changes.push(change);
  }
  return changes;
}

const SECTION_LABELS: Record<SectionName, string> = {
  banList: 'Ban list',
  learnedHooks: 'Learned hooks',
  learnedTemplates: 'Learned templates',
  abHypotheses: 'A/B hypotheses',
  monetization: 'Account metrics',
};

export function describeItem(kind: ItemKind, id: ItemId, data?: Pick<WorkspaceData, 'topics' | 'pillars'>): string {
  if (kind === 'section') return SECTION_LABELS[id as SectionName] ?? String(id);
  const code = String(id).padStart(3, '0');
  if (kind === 'topic') {
    const topic = data?.topics.find((t) => t.id === id);
    return topic ? `Topic ${topic.topicCode}: ${topic.title}` : `Topic ${code}`;
  }
  if (kind === 'pillar') {
    const pillar = data?.pillars.find((p) => p.id === id);
    return pillar ? `Pillar ${pillar.code}: ${pillar.name}` : `Pillar ${id}`;
  }
  return `Run for topic ${code}`;
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  learningPearl: 'Learning pearl',
  status: 'Status',
  pillarId: 'Pillar',
  archived: 'Archived',
  name: 'Name',
  code: 'Code',
  weight: 'Weight',
  format: 'Video format',
  videoStyle: 'Video style',
  'stage4.videoStyle': 'Video style',
  'stage2.beats': 'Script beats',
  'stage2.hookVariants': 'Hook variants',
  'stage2.selectedHookId': 'Selected hook',
  'stage2.researchStats': 'Research stats',
  'stage3.scenes': 'Storyboard scenes',
  'stage3.verificationStatus': 'Storyboard approval',
  'stage3.criticFlags': 'Critic flags',
  'stage4.audioDirection': 'Audio direction',
  'stage4.masterRender': 'Rendered master',
  'stage4.youtubeUnlistedVerified': 'YouTube unlisted check',
  'stage5.package': 'Publishing package',
  'stage5.telemetry': '48h telemetry',
  'stage5.feedbackActions': 'Feedback actions',
  'stage5.publishedAt': 'Published date',
  'stage2.topicKeyword': 'Topic keyword',
  'stage2.payoffStatement': 'Payoff statement',
  'stage2.sendTriggerLine': 'Send trigger line',
  'stage2.researchBullets': 'Research bullets',
  'stage2.learningPearls': 'Learning pearls',
  'stage2.targetWpm': 'Target words per minute',
  'stage2.format': 'Script format',
  'stage2.generatedAt': 'Generated at',
  'stage3.generatedAt': 'Generated at',
  'stage5.generatedAt': 'Generated at',
  'stage4.manifest': 'Output manifest',
  'stage4.ttsGeneratedAt': 'Narration generated at',
  'stage4.ttsProvider': 'Narration provider',
  'stage4.ttsFilename': 'Voiceover file',
  'stage4.ttsVersionId': 'Voiceover version',
  'stage4.ttsFingerprint': 'Voiceover inputs',
  'stage4.voiceoverSkipped': 'Voiceover skipped',
  'stage4.captionTimings': 'Caption timings',
  [ITEM_FIELD]: 'Whole item',
  [LIST_FIELD]: 'Whole list',
};

export function describeField(_kind: ItemKind, field: string): string {
  const label = FIELD_LABELS[field];
  if (label) return label;
  if (field.startsWith('has:')) return `Phrase "${field.slice(4)}"`;
  if (field.startsWith('id:')) return `Entry ${field.slice(3)}`;
  return field;
}
