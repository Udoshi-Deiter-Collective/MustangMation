import type {
  ContentPillar,
  PipelineWorkspaceState,
  ProductionRun,
  TopicItem,
  TopicStatus,
} from '../types/pipeline';

export const MAX_PILLARS = 100;
export const MAX_TOPICS = 5_000;
export const MAX_TITLE_LENGTH = 200;
export const MAX_PEARL_LENGTH = 4_000;
export const MAX_PILLAR_CODE_LENGTH = 16;

const VALID_STATUSES: ReadonlySet<TopicStatus> = new Set([
  'queued',
  'scripting',
  'storyboard',
  'producing',
  'published',
]);

export type TaxonomyResult<T = Record<string, never>> =
  | ({ ok: true; workspace: PipelineWorkspaceState } & T)
  | { ok: false; error: string };

export function isPillarArchived(pillar: ContentPillar): boolean {
  return Boolean(pillar.archived);
}

export function isTopicArchived(topic: TopicItem): boolean {
  return Boolean(topic.archived);
}

export function getActivePillars(pillars: ContentPillar[]): ContentPillar[] {
  return pillars.filter((p) => !p.archived);
}

export function getActiveTopics(topics: TopicItem[]): TopicItem[] {
  return topics.filter((t) => !t.archived);
}

export function getNextPillarId(pillars: ContentPillar[]): number {
  return Math.max(0, ...pillars.map((p) => p.id)) + 1;
}

export function getSuggestedPillarCode(pillars: ContentPillar[]): string {
  const used = new Set(pillars.map((p) => p.code.trim().toLowerCase()));
  const maxNumeric = pillars.reduce((max, p) => {
    const num = /^\d+$/.test(p.code.trim()) ? Number(p.code.trim()) : 0;
    return Math.max(max, num, p.id);
  }, 0);
  let candidate = Math.max(1, maxNumeric + 1);
  while (used.has(String(candidate).padStart(2, '0').toLowerCase())) {
    candidate += 1;
  }
  return String(candidate).padStart(2, '0');
}

export function getNextTopicId(
  topics: TopicItem[],
  runs?: Record<number, ProductionRun>,
): number {
  const maxTopicId = topics.reduce((max, t) => Math.max(max, t.id), 144);
  const maxRunId = Object.keys(runs ?? {}).reduce((max, key) => {
    const parsed = Number(key);
    return Number.isInteger(parsed) ? Math.max(max, parsed) : max;
  }, 0);
  return Math.max(maxTopicId, maxRunId) + 1;
}

export function formatTopicCode(id: number): string {
  return String(id).padStart(3, '0');
}

export function computePillarTopicRange(pillarId: number, topics: TopicItem[]): string {
  const assigned = topics.filter((t) => t.pillarId === pillarId);
  if (assigned.length === 0) return 'Empty';
  const active = assigned.filter((t) => !t.archived);
  const basis = active.length > 0 ? active : assigned;
  const ids = basis.map((t) => t.id).sort((a, b) => a - b);
  const min = ids[0];
  const max = ids[ids.length - 1];
  if (ids.length === 1) return String(min);
  if (ids.length === max - min + 1) return `${min}–${max}`;
  return `${min}–${max} (${ids.length})`;
}

function refreshPillarRanges(
  pillars: ContentPillar[],
  topics: TopicItem[],
  pillarIds: Iterable<number>,
): ContentPillar[] {
  const target = new Set(pillarIds);
  if (target.size === 0) return pillars;
  return pillars.map((p) =>
    target.has(p.id) ? { ...p, topicRange: computePillarTopicRange(p.id, topics) } : p,
  );
}

/**
 * Keeps active topics at contiguous priorities 1..N and archived topics after them,
 * preserving relative priority order within each group.
 */
export function normalizeTopicPriorities(topics: TopicItem[]): TopicItem[] {
  const active = topics
    .filter((t) => !t.archived)
    .sort((a, b) => a.priority - b.priority || a.id - b.id);
  const archived = topics
    .filter((t) => Boolean(t.archived))
    .sort((a, b) => a.priority - b.priority || a.id - b.id);

  const priorityById = new Map<number, number>();
  let nextPriority = 1;
  for (const t of active) {
    priorityById.set(t.id, nextPriority++);
  }
  for (const t of archived) {
    priorityById.set(t.id, nextPriority++);
  }

  return topics.map((t) => {
    const priority = priorityById.get(t.id) ?? t.priority;
    return priority === t.priority ? t : { ...t, priority };
  });
}

/**
 * Ensures activeTopicId points to a valid active topic when possible, or falls back to
 * the first remaining topic if all topics are archived.
 */
export function resolveActiveTopicId(topics: TopicItem[], currentActiveId: number): number {
  const current = topics.find((t) => t.id === currentActiveId);
  if (current && !current.archived) return current.id;
  const firstActive = [...topics]
    .filter((t) => !t.archived)
    .sort((a, b) => a.priority - b.priority || a.id - b.id)[0];
  if (firstActive) return firstActive.id;
  return topics[0]?.id ?? currentActiveId;
}

function parsePillarWeight(weight: number | undefined, fallback = 1.0): number | null {
  if (weight === undefined) return fallback;
  if (!Number.isFinite(weight) || weight < 0.1 || weight > 100) return null;
  return Number(weight.toFixed(2));
}

export function addPillar(
  workspace: PipelineWorkspaceState,
  input: { name: string; code?: string; weight?: number; id?: number },
): TaxonomyResult<{ pillar: ContentPillar }> {
  if (workspace.pillars.length >= MAX_PILLARS) {
    return { ok: false, error: `Maximum of ${MAX_PILLARS} content pillars reached.` };
  }

  const name = input.name.trim();
  if (!name) return { ok: false, error: 'Enter a pillar name.' };
  if (name.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `Pillar name must be ${MAX_TITLE_LENGTH} characters or fewer.` };
  }

  const code = (input.code?.trim() || getSuggestedPillarCode(workspace.pillars)).trim();
  if (!code || code.length > MAX_PILLAR_CODE_LENGTH) {
    return { ok: false, error: `Pillar code must be 1–${MAX_PILLAR_CODE_LENGTH} characters.` };
  }

  if (workspace.pillars.some((p) => p.code.trim().toLowerCase() === code.toLowerCase())) {
    return { ok: false, error: `Pillar code "${code}" is already in use.` };
  }
  if (workspace.pillars.some((p) => p.name.trim().toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: `A pillar named "${name}" already exists.` };
  }

  const weight = parsePillarWeight(input.weight, 1.0);
  if (weight === null) {
    return { ok: false, error: 'Pillar weight must be a number between 0.1 and 100.' };
  }

  let pillarId = getNextPillarId(workspace.pillars);
  if (input.id !== undefined) {
    const reserved = input.id;
    if (
      !Number.isInteger(reserved) ||
      reserved < 0 ||
      workspace.pillars.some((p) => p.id === reserved)
    ) {
      return { ok: false, error: `Pillar id ${reserved} is already in use. Try again.` };
    }
    pillarId = reserved;
  }

  const pillar: ContentPillar = {
    id: pillarId,
    code,
    name,
    topicRange: 'Empty',
    weight,
  };

  return {
    ok: true,
    pillar,
    workspace: {
      ...workspace,
      pillars: [...workspace.pillars, pillar],
    },
  };
}

export function updatePillar(
  workspace: PipelineWorkspaceState,
  pillarId: number,
  patch: { name?: string; code?: string; weight?: number },
): TaxonomyResult<{ pillar: ContentPillar }> {
  const existing = workspace.pillars.find((p) => p.id === pillarId);
  if (!existing) return { ok: false, error: 'Pillar not found.' };

  const name = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!name) return { ok: false, error: 'Pillar name cannot be empty.' };
  if (name.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `Pillar name must be ${MAX_TITLE_LENGTH} characters or fewer.` };
  }

  const code = patch.code !== undefined ? patch.code.trim() : existing.code;
  if (!code || code.length > MAX_PILLAR_CODE_LENGTH) {
    return { ok: false, error: `Pillar code must be 1–${MAX_PILLAR_CODE_LENGTH} characters.` };
  }

  if (
    workspace.pillars.some(
      (p) => p.id !== pillarId && p.code.trim().toLowerCase() === code.toLowerCase(),
    )
  ) {
    return { ok: false, error: `Pillar code "${code}" is already in use.` };
  }
  if (
    workspace.pillars.some(
      (p) => p.id !== pillarId && p.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    return { ok: false, error: `A pillar named "${name}" already exists.` };
  }

  const weight = parsePillarWeight(patch.weight, existing.weight);
  if (weight === null) {
    return { ok: false, error: 'Pillar weight must be a number between 0.1 and 100.' };
  }

  const updated: ContentPillar = { ...existing, name, code, weight };
  return {
    ok: true,
    pillar: updated,
    workspace: {
      ...workspace,
      pillars: workspace.pillars.map((p) => (p.id === pillarId ? updated : p)),
    },
  };
}

export function archivePillar(
  workspace: PipelineWorkspaceState,
  pillarId: number,
  options: {
    mode: 'archive-topics' | 'reassign-topics';
    reassignToPillarId?: number;
    now?: string;
  } = { mode: 'archive-topics' },
): TaxonomyResult<{ affectedTopicCount: number }> {
  const existing = workspace.pillars.find((p) => p.id === pillarId);
  if (!existing) return { ok: false, error: 'Pillar not found.' };
  if (existing.archived) return { ok: false, error: 'Pillar is already archived.' };

  const activeInPillar = workspace.topics.filter((t) => t.pillarId === pillarId && !t.archived);
  const now = options.now ?? new Date().toISOString();
  const touchedPillars = new Set<number>([pillarId]);

  let nextTopics = workspace.topics;

  if (activeInPillar.length > 0) {
    if (options.mode === 'reassign-topics') {
      const target = workspace.pillars.find(
        (p) => p.id === options.reassignToPillarId && p.id !== pillarId && !p.archived,
      );
      if (!target) {
        return {
          ok: false,
          error: 'Choose an active destination pillar for this pillar’s active topics.',
        };
      }
      touchedPillars.add(target.id);
      nextTopics = workspace.topics.map((t) =>
        t.pillarId === pillarId && !t.archived ? { ...t, pillarId: target.id } : t,
      );
    } else {
      nextTopics = workspace.topics.map((t) =>
        t.pillarId === pillarId && !t.archived ? { ...t, archived: true, archivedAt: now } : t,
      );
    }
  }

  nextTopics = normalizeTopicPriorities(nextTopics);
  const nextPillars = refreshPillarRanges(
    workspace.pillars.map((p) =>
      p.id === pillarId ? { ...p, archived: true, archivedAt: now } : p,
    ),
    nextTopics,
    touchedPillars,
  );

  return {
    ok: true,
    affectedTopicCount: activeInPillar.length,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
      activeTopicId: resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}

export function restorePillar(
  workspace: PipelineWorkspaceState,
  pillarId: number,
  options: { restoreTopics?: boolean } = {},
): TaxonomyResult<{ restoredTopicCount: number }> {
  const existing = workspace.pillars.find((p) => p.id === pillarId);
  if (!existing) return { ok: false, error: 'Pillar not found.' };
  if (!existing.archived) return { ok: false, error: 'Pillar is already active.' };

  let restoredTopicCount = 0;
  let nextTopics = workspace.topics;

  if (options.restoreTopics) {
    nextTopics = workspace.topics.map((t) => {
      if (t.pillarId === pillarId && t.archived) {
        restoredTopicCount += 1;
        const { archived: _a, archivedAt: _at, ...rest } = t;
        return rest;
      }
      return t;
    });
    nextTopics = normalizeTopicPriorities(nextTopics);
  }

  const nextPillars = refreshPillarRanges(
    workspace.pillars.map((p) => {
      if (p.id !== pillarId) return p;
      const { archived: _a, archivedAt: _at, ...rest } = p;
      return rest;
    }),
    nextTopics,
    [pillarId],
  );

  return {
    ok: true,
    restoredTopicCount,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
      activeTopicId: resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}

export function deletePillar(
  workspace: PipelineWorkspaceState,
  pillarId: number,
  options: {
    mode: 'reassign-topics' | 'delete-topics';
    reassignToPillarId?: number;
  } = { mode: 'reassign-topics' },
): TaxonomyResult<{ reassignedCount: number; deletedTopics: TopicItem[] }> {
  const existing = workspace.pillars.find((p) => p.id === pillarId);
  if (!existing) return { ok: false, error: 'Pillar not found.' };
  if (workspace.pillars.length <= 1) {
    return {
      ok: false,
      error: 'Cannot delete the last remaining pillar. Add another pillar first.',
    };
  }

  const affectedTopics = workspace.topics.filter((t) => t.pillarId === pillarId);

  if (affectedTopics.length === 0) {
    return {
      ok: true,
      reassignedCount: 0,
      deletedTopics: [],
      workspace: {
        ...workspace,
        pillars: workspace.pillars.filter((p) => p.id !== pillarId),
      },
    };
  }

  if (options.mode === 'reassign-topics') {
    const target = workspace.pillars.find(
      (p) => p.id === options.reassignToPillarId && p.id !== pillarId,
    );
    if (!target) {
      return {
        ok: false,
        error: 'Choose another pillar to reassign these topics before deleting.',
      };
    }

    const nextTopics = workspace.topics.map((t) =>
      t.pillarId === pillarId ? { ...t, pillarId: target.id } : t,
    );
    const nextPillars = refreshPillarRanges(
      workspace.pillars.filter((p) => p.id !== pillarId),
      nextTopics,
      [target.id],
    );

    return {
      ok: true,
      reassignedCount: affectedTopics.length,
      deletedTopics: [],
      workspace: {
        ...workspace,
        pillars: nextPillars,
        topics: nextTopics,
      },
    };
  }

  // Cascading delete of pillar and all assigned topics
  if (workspace.topics.length - affectedTopics.length < 1) {
    return {
      ok: false,
      error:
        'Cannot delete this pillar and its topics because at least one topic must remain in the workspace. Reassign its topics or add another topic first.',
    };
  }

  const deletedIds = new Set(affectedTopics.map((t) => t.id));
  const nextTopics = normalizeTopicPriorities(
    workspace.topics.filter((t) => !deletedIds.has(t.id)),
  );
  const nextRuns: Record<number, ProductionRun> = {};
  for (const [key, run] of Object.entries(workspace.runs)) {
    const numKey = Number(key);
    if (!deletedIds.has(numKey)) {
      nextRuns[numKey] = run;
    }
  }

  return {
    ok: true,
    reassignedCount: 0,
    deletedTopics: affectedTopics,
    workspace: {
      ...workspace,
      pillars: workspace.pillars.filter((p) => p.id !== pillarId),
      topics: nextTopics,
      runs: nextRuns,
      activeTopicId: resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}

export function addTopic(
  workspace: PipelineWorkspaceState,
  input: {
    pillarId: number;
    title: string;
    learningPearl: string;
    placement?: 'top' | 'bottom';
    makeActive?: boolean;
    id?: number;
  },
): TaxonomyResult<{ topic: TopicItem }> {
  if (workspace.topics.length >= MAX_TOPICS) {
    return { ok: false, error: `Maximum of ${MAX_TOPICS} topics reached.` };
  }

  const pillar = workspace.pillars.find((p) => p.id === input.pillarId);
  if (!pillar) return { ok: false, error: 'Choose a valid content pillar.' };

  const title = input.title.trim();
  if (!title) return { ok: false, error: 'Topic title is required.' };
  if (title.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `Topic title must be ${MAX_TITLE_LENGTH} characters or fewer.` };
  }

  const learningPearl = input.learningPearl.trim();
  if (!learningPearl) return { ok: false, error: 'Learning pearl is required.' };
  if (learningPearl.length > MAX_PEARL_LENGTH) {
    return {
      ok: false,
      error: `Learning pearl must be ${MAX_PEARL_LENGTH} characters or fewer.`,
    };
  }

  let id = getNextTopicId(workspace.topics, workspace.runs);
  if (input.id !== undefined) {
    const reserved = input.id;
    if (
      !Number.isInteger(reserved) ||
      reserved < 0 ||
      workspace.topics.some((t) => t.id === reserved) ||
      Object.prototype.hasOwnProperty.call(workspace.runs ?? {}, String(reserved))
    ) {
      return { ok: false, error: `Topic id ${reserved} is already in use. Try again.` };
    }
    id = reserved;
  }
  const placement = input.placement ?? 'top';
  const activeCount = workspace.topics.filter((t) => !t.archived).length;
  const newTopic: TopicItem = {
    id,
    topicCode: formatTopicCode(id),
    pillarId: pillar.id,
    title,
    learningPearl,
    status: 'queued',
    priority: placement === 'top' ? 0 : activeCount + 1,
  };

  const combined =
    placement === 'top' ? [newTopic, ...workspace.topics] : [...workspace.topics, newTopic];
  const nextTopics = normalizeTopicPriorities(combined);
  const savedTopic = nextTopics.find((t) => t.id === id) ?? newTopic;
  const nextPillars = refreshPillarRanges(workspace.pillars, nextTopics, [pillar.id]);

  return {
    ok: true,
    topic: savedTopic,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
      activeTopicId: input.makeActive
        ? savedTopic.id
        : resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}

export function updateTopic(
  workspace: PipelineWorkspaceState,
  topicId: number,
  patch: {
    title?: string;
    learningPearl?: string;
    pillarId?: number;
    status?: TopicStatus;
  },
): TaxonomyResult<{ topic: TopicItem }> {
  const existing = workspace.topics.find((t) => t.id === topicId);
  if (!existing) return { ok: false, error: 'Topic not found.' };

  const title = patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!title) return { ok: false, error: 'Topic title cannot be empty.' };
  if (title.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `Topic title must be ${MAX_TITLE_LENGTH} characters or fewer.` };
  }

  const learningPearl =
    patch.learningPearl !== undefined ? patch.learningPearl.trim() : existing.learningPearl;
  if (!learningPearl) return { ok: false, error: 'Learning pearl cannot be empty.' };
  if (learningPearl.length > MAX_PEARL_LENGTH) {
    return {
      ok: false,
      error: `Learning pearl must be ${MAX_PEARL_LENGTH} characters or fewer.`,
    };
  }

  const pillarId = patch.pillarId !== undefined ? patch.pillarId : existing.pillarId;
  if (!workspace.pillars.some((p) => p.id === pillarId)) {
    return { ok: false, error: 'Choose a valid content pillar.' };
  }

  const status = patch.status !== undefined ? patch.status : existing.status;
  if (!VALID_STATUSES.has(status)) {
    return { ok: false, error: 'Choose a valid pipeline status.' };
  }

  const updated: TopicItem = {
    ...existing,
    title,
    learningPearl,
    pillarId,
    status,
  };
  const nextTopics = workspace.topics.map((t) => (t.id === topicId ? updated : t));
  const touchedPillars =
    pillarId !== existing.pillarId ? [existing.pillarId, pillarId] : [];
  const nextPillars = refreshPillarRanges(workspace.pillars, nextTopics, touchedPillars);

  return {
    ok: true,
    topic: updated,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
    },
  };
}

export function archiveTopics(
  workspace: PipelineWorkspaceState,
  topicIds: number[],
  now = new Date().toISOString(),
): TaxonomyResult<{ archivedCount: number }> {
  const targetIds = new Set(topicIds);
  const touchedPillars = new Set<number>();
  let archivedCount = 0;

  const marked = workspace.topics.map((t) => {
    if (targetIds.has(t.id) && !t.archived) {
      archivedCount += 1;
      touchedPillars.add(t.pillarId);
      return { ...t, archived: true, archivedAt: now };
    }
    return t;
  });

  if (archivedCount === 0) {
    return { ok: false, error: 'No active topics selected to archive.' };
  }

  const nextTopics = normalizeTopicPriorities(marked);
  const nextPillars = refreshPillarRanges(workspace.pillars, nextTopics, touchedPillars);

  return {
    ok: true,
    archivedCount,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
      activeTopicId: resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}

export function restoreTopics(
  workspace: PipelineWorkspaceState,
  topicIds: number[],
  options: {
    restoreParentPillars?: boolean;
    reassignArchivedPillarToId?: number;
  } = {},
): TaxonomyResult<{ restoredCount: number; restoredPillarIds: number[] }> {
  const targetIds = new Set(topicIds);
  const candidates = workspace.topics.filter((t) => targetIds.has(t.id) && t.archived);
  if (candidates.length === 0) {
    return { ok: false, error: 'No archived topics selected to restore.' };
  }

  const pillarById = new Map(workspace.pillars.map((p) => [p.id, p]));
  const archivedParentIds = new Set<number>();
  for (const topic of candidates) {
    const parent = pillarById.get(topic.pillarId);
    if (parent?.archived) archivedParentIds.add(parent.id);
  }

  let reassignTargetId: number | undefined;
  if (archivedParentIds.size > 0) {
    if (!options.restoreParentPillars) {
      if (options.reassignArchivedPillarToId !== undefined) {
        const target = pillarById.get(options.reassignArchivedPillarToId);
        if (!target || target.archived) {
          return { ok: false, error: 'Choose an active destination pillar.' };
        }
        reassignTargetId = target.id;
      } else {
        return {
          ok: false,
          error:
            'One or more selected topics belong to an archived pillar. Restore the parent pillar or reassign them to an active pillar.',
        };
      }
    }
  }

  const touchedPillars = new Set<number>();
  const nextTopicsRaw = workspace.topics.map((t) => {
    if (!targetIds.has(t.id) || !t.archived) return t;
    const { archived: _a, archivedAt: _at, ...rest } = t;
    touchedPillars.add(t.pillarId);
    if (reassignTargetId !== undefined && archivedParentIds.has(t.pillarId)) {
      touchedPillars.add(reassignTargetId);
      return { ...rest, pillarId: reassignTargetId };
    }
    return rest;
  });

  const nextTopics = normalizeTopicPriorities(nextTopicsRaw);
  const restoredPillarIds = options.restoreParentPillars ? [...archivedParentIds] : [];
  const nextPillarsBase = options.restoreParentPillars
    ? workspace.pillars.map((p) => {
        if (!archivedParentIds.has(p.id)) return p;
        touchedPillars.add(p.id);
        const { archived: _a, archivedAt: _at, ...rest } = p;
        return rest;
      })
    : workspace.pillars;

  const nextPillars = refreshPillarRanges(nextPillarsBase, nextTopics, touchedPillars);

  return {
    ok: true,
    restoredCount: candidates.length,
    restoredPillarIds,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
      activeTopicId: resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}

export function moveTopicsToPillar(
  workspace: PipelineWorkspaceState,
  topicIds: number[],
  targetPillarId: number,
): TaxonomyResult<{ movedCount: number }> {
  const target = workspace.pillars.find((p) => p.id === targetPillarId);
  if (!target) return { ok: false, error: 'Destination pillar not found.' };

  const targetIds = new Set(topicIds);
  const touchedPillars = new Set<number>([targetPillarId]);
  let movedCount = 0;

  const nextTopics = workspace.topics.map((t) => {
    if (targetIds.has(t.id) && t.pillarId !== targetPillarId) {
      movedCount += 1;
      touchedPillars.add(t.pillarId);
      return { ...t, pillarId: targetPillarId };
    }
    return t;
  });

  if (movedCount === 0) {
    return { ok: false, error: 'Selected topics are already in that pillar.' };
  }

  const nextPillars = refreshPillarRanges(workspace.pillars, nextTopics, touchedPillars);
  return {
    ok: true,
    movedCount,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
    },
  };
}

export function deleteTopics(
  workspace: PipelineWorkspaceState,
  topicIds: number[],
): TaxonomyResult<{ deletedTopics: TopicItem[] }> {
  const targetIds = new Set(topicIds);
  const deletedTopics = workspace.topics.filter((t) => targetIds.has(t.id));
  if (deletedTopics.length === 0) {
    return { ok: false, error: 'No matching topics selected to delete.' };
  }

  if (workspace.topics.length - deletedTopics.length < 1) {
    return {
      ok: false,
      error:
        'At least one topic must remain in the workspace. Add a new topic before deleting the last one.',
    };
  }

  const deletedSet = new Set(deletedTopics.map((t) => t.id));
  const touchedPillars = new Set(deletedTopics.map((t) => t.pillarId));

  const nextTopics = normalizeTopicPriorities(
    workspace.topics.filter((t) => !deletedSet.has(t.id)),
  );
  const nextRuns: Record<number, ProductionRun> = {};
  for (const [key, run] of Object.entries(workspace.runs)) {
    const numKey = Number(key);
    if (!deletedSet.has(numKey)) {
      nextRuns[numKey] = run;
    }
  }
  const nextPillars = refreshPillarRanges(workspace.pillars, nextTopics, touchedPillars);

  return {
    ok: true,
    deletedTopics,
    workspace: {
      ...workspace,
      pillars: nextPillars,
      topics: nextTopics,
      runs: nextRuns,
      activeTopicId: resolveActiveTopicId(nextTopics, workspace.activeTopicId),
    },
  };
}
