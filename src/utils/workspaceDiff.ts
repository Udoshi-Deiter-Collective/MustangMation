import type { PipelineWorkspaceState } from '../types/pipeline';
import {
  SECTION_NAMES, type ItemChange, type ItemId, type ItemKind, type ItemVersions, type ItemWrite, type SectionName,
  type WorkspaceData,
} from '../types/storage';
import { diffItem, stripStrippedFields } from './itemFields';

type KeyedKind = 'topic' | 'pillar' | 'run';
type CollectionItem = { id: number };

export function stripView(workspace: PipelineWorkspaceState): WorkspaceData {
  const { activeTopicId: _topic, activeStage: _stage, ...data } = workspace;
  void _topic;
  void _stage;
  return data;
}

export function itemKeyString(kind: ItemKind, id: ItemId): string {
  return `${kind}:${id}`;
}

export function itemValue(data: WorkspaceData, kind: ItemKind, id: ItemId): unknown | null {
  if (kind === 'topic') return data.topics.find((t) => t.id === id) ?? null;
  if (kind === 'pillar') return data.pillars.find((p) => p.id === id) ?? null;
  if (kind === 'run') return data.runs[id as number] ?? null;
  return data[id as SectionName] ?? null;
}

function setInCollection<T extends CollectionItem>(items: T[], id: number, value: T | null, placement: 'start' | 'end'): T[] {
  const index = items.findIndex((item) => item.id === id);
  if (value === null) return index < 0 ? items : items.filter((item) => item.id !== id);
  if (index >= 0) return items.map((item, i) => (i === index ? value : item));
  return placement === 'start' ? [value, ...items] : [...items, value];
}

export function setItemValue(
  data: WorkspaceData,
  kind: ItemKind,
  id: ItemId,
  value: unknown | null,
  placement: 'start' | 'end' = 'end',
): WorkspaceData {
  if (kind === 'topic') return { ...data, topics: setInCollection(data.topics, id as number, value as WorkspaceData['topics'][number] | null, placement) };
  if (kind === 'pillar') return { ...data, pillars: setInCollection(data.pillars, id as number, value as WorkspaceData['pillars'][number] | null, placement) };
  if (kind === 'run') {
    const runs = { ...data.runs };
    if (value === null) delete runs[id as number];
    else runs[id as number] = value as WorkspaceData['runs'][number];
    return { ...data, runs };
  }
  if (value === null) return data;
  return { ...data, [id as SectionName]: value };
}

/** Server-owned data never travels in a create written by an editor. */
function creatableRun(value: unknown): Record<string, unknown> {
  const run = stripStrippedFields('run', value) as Record<string, unknown>;
  const stage5 = run.stage5;
  if (typeof stage5 !== 'object' || stage5 === null || !('receipts' in stage5)) return run;
  const { receipts: _receipts, ...rest } = stage5 as Record<string, unknown>;
  void _receipts;
  return { ...run, stage5: rest };
}

interface Diffed {
  creates: ItemWrite[];
  updates: ItemWrite[];
  deletes: ItemWrite[];
}

function diffCollection(
  kind: KeyedKind,
  baseItems: Array<{ id: number; value: unknown }>,
  nextItems: Array<{ id: number; value: unknown }>,
  versions: Record<number, number>,
): Diffed {
  const out: Diffed = { creates: [], updates: [], deletes: [] };
  const baseById = new Map(baseItems.map((item) => [item.id, item.value]));
  const nextIds = new Set(nextItems.map((item) => item.id));
  nextItems.forEach((item, index) => {
    const prior = baseById.get(item.id);
    const clean = (kind === 'run' ? creatableRun(item.value) : stripStrippedFields(kind, item.value)) as Record<string, unknown>;
    if (prior === undefined) {
      out.creates.push({ op: 'create', kind, id: item.id, value: clean, placement: kind !== 'run' && index === 0 ? 'start' : 'end' });
      return;
    }
    const changes = diffItem(kind, item.id, prior, item.value);
    if (changes.length === 0) return;
    const baseVersion = versions[item.id];
    if (baseVersion === undefined) out.creates.push({ op: 'create', kind, id: item.id, value: clean, placement: 'end' });
    else out.updates.push({ op: 'update', kind, id: item.id, baseVersion, changes });
  });
  for (const item of baseItems) {
    if (nextIds.has(item.id)) continue;
    const baseVersion = versions[item.id];
    if (baseVersion !== undefined) out.deletes.push({ op: 'delete', kind, id: item.id, baseVersion });
  }
  return out;
}

const asItems = (list: CollectionItem[]) => list.map((item) => ({ id: item.id, value: item }));
const asRuns = (runs: WorkspaceData['runs']) => Object.entries(runs).map(([key, value]) => ({ id: Number(key), value }));

/** Turns any whole-workspace edit into per-item writes ordered so creates precede updates precede deletes. */
export function diffWorkspace(base: WorkspaceData, next: WorkspaceData, versions: ItemVersions): ItemWrite[] {
  const pillars = diffCollection('pillar', asItems(base.pillars), asItems(next.pillars), versions.pillar);
  const topics = diffCollection('topic', asItems(base.topics), asItems(next.topics), versions.topic);
  const runs = diffCollection('run', asRuns(base.runs), asRuns(next.runs), versions.run);
  const sections: ItemWrite[] = [];
  for (const name of SECTION_NAMES) {
    const changes = diffItem('section', name, base[name], next[name]);
    if (changes.length > 0) sections.push({ op: 'update', kind: 'section', id: name, baseVersion: versions.section[name] ?? 0, changes });
  }
  return [
    ...pillars.creates, ...topics.creates, ...runs.creates,
    ...pillars.updates, ...topics.updates, ...runs.updates, ...sections,
    ...runs.deletes, ...topics.deletes, ...pillars.deletes,
  ];
}

export function applyChanges(
  data: WorkspaceData,
  versions: ItemVersions,
  changes: ItemChange[],
): { data: WorkspaceData; versions: ItemVersions } {
  let nextData = data;
  const nextVersions: ItemVersions = {
    topic: { ...versions.topic }, pillar: { ...versions.pillar }, run: { ...versions.run }, section: { ...versions.section },
  };
  for (const change of changes) {
    const removed = change.deleted || change.value === null;
    nextData = setItemValue(nextData, change.kind, change.id, removed ? null : change.value, 'end');
    if (change.kind === 'section') {
      nextVersions.section[change.id as SectionName] = change.version;
    } else if (removed) {
      delete nextVersions[change.kind][change.id as number];
    } else {
      nextVersions[change.kind][change.id as number] = change.version;
    }
  }
  return { data: nextData, versions: nextVersions };
}
