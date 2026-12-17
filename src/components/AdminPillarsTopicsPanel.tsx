import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  Film,
  FolderKanban,
  FolderPlus,
  Info,
  ListOrdered,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ContentPillar,
  PipelineWorkspaceState,
  TopicItem,
  TopicStatus,
} from '../types/pipeline';
import {
  deleteTopicArtifactsOnServer,
  fetchAllTopicArtifacts,
  reserveWorkspaceId,
  type RenderArtifactInfo,
} from '../utils/apiClient';
import {
  addPillar,
  addTopic,
  archivePillar,
  archiveTopics,
  deletePillar,
  deleteTopics,
  formatTopicCode,
  getActivePillars,
  getActiveTopics,
  getNextTopicId,
  getSuggestedPillarCode,
  MAX_PEARL_LENGTH,
  MAX_PILLAR_CODE_LENGTH,
  MAX_TITLE_LENGTH,
  moveTopicsToPillar,
  restorePillar,
  restoreTopics,
  updatePillar,
  updateTopic,
} from '../utils/taxonomy';
import { toErrorNotice } from '../utils/apiError';
import { pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';

interface AdminPillarsTopicsPanelProps {
  workspace: PipelineWorkspaceState;
  onUpdateWorkspace: Dispatch<SetStateAction<PipelineWorkspaceState>>;
  syncNotice?: string | null;
  /** Render-artifact deletion is admin-only on the server; editors never see the option. Required: no allow default. */
  canDeleteArtifacts: boolean;
}

type TaxonomyView = 'pillars' | 'topics';
type LifecycleFilter = 'active' | 'archived' | 'all';
type TopicSortBy = 'id' | 'priority' | 'pillar' | 'status' | 'archivedAt';

const STATUS_META: Record<TopicStatus, { text: string; badgeClass: string }> = {
  queued: { text: 'Queued', badgeClass: 'ember-badge-neutral' },
  scripting: { text: 'Scripting', badgeClass: 'ember-badge-warning' },
  storyboard: { text: 'Storyboard', badgeClass: 'ember-badge-info' },
  producing: { text: 'Producing', badgeClass: 'ember-badge-brand' },
  published: { text: 'Published', badgeClass: 'ember-badge-success' },
};

const ALL_STATUSES: TopicStatus[] = ['queued', 'scripting', 'storyboard', 'producing', 'published'];

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function ModalShell({
  open,
  role = 'dialog',
  titleId,
  descriptionId,
  title,
  overline,
  destructive = false,
  maxWidthClass = 'max-w-[520px]',
  onClose,
  children,
}: {
  open: boolean;
  role?: 'dialog' | 'alertdialog';
  titleId: string;
  descriptionId?: string;
  title: string;
  overline?: string;
  destructive?: boolean;
  maxWidthClass?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useFocusTrap({
    active: open,
    containerRef,
    onEscape: onClose,
    initialFocusRef: closeBtnRef,
  });

  if (!open) return null;

  return (
    <div
      role={role}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={containerRef}
        className={`ember-modal w-full ${maxWidthClass} max-h-[calc(100vh-32px)] overflow-y-auto space-y-4`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {overline && (
              <p
                className={`ember-overline ${
                  destructive ? 'text-[var(--color-error)]' : 'text-[var(--color-primary-strong)]'
                }`}
              >
                {overline}
              </p>
            )}
            <div className="flex items-center gap-2 mt-0.5">
              {destructive && <AlertTriangle className="size-5 text-[var(--color-error)] shrink-0" />}
              <h2
                id={titleId}
                className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
              >
                {title}
              </h2>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            title="Close dialog"
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function AdminPillarsTopicsPanel({
  workspace,
  onUpdateWorkspace,
  syncNotice,
  canDeleteArtifacts,
}: AdminPillarsTopicsPanelProps) {
  const [view, setView] = useState<TaxonomyView>('pillars');
  // Awaiting an id reservation lets other edits land; validate against the latest workspace.
  const latestWorkspaceRef = useRef(workspace);
  latestWorkspaceRef.current = workspace;
  const [reserving, setReserving] = useState(false);

  // Pillar filters
  const [pillarLifecycle, setPillarLifecycle] = useState<LifecycleFilter>('active');
  const [pillarSearch, setPillarSearch] = useState('');

  // Topic filters & pagination
  const [topicLifecycle, setTopicLifecycle] = useState<LifecycleFilter>('active');
  const [topicSearch, setTopicSearch] = useState('');
  const [topicPillarFilter, setTopicPillarFilter] = useState<number | 'all'>('all');
  const [topicStatusFilter, setTopicStatusFilter] = useState<TopicStatus | 'all'>('all');
  const [topicSort, setTopicSort] = useState<TopicSortBy>('id');
  const [pageSize, setPageSize] = useState<number>(25);
  const [page, setPage] = useState<number>(1);
  const [selectedTopicIds, setSelectedTopicIds] = useState<Set<number>>(new Set());

  // Disk artifact index so delete confirmations accurately warn about saved renders/audio
  const [artifactsByCode, setArtifactsByCode] = useState<Record<string, RenderArtifactInfo[]>>({});
  const [deletingDisk, setDeletingDisk] = useState(false);

  // Pillar add/edit modal state
  const [pillarModal, setPillarModal] = useState<{ mode: 'add' } | { mode: 'edit'; pillar: ContentPillar } | null>(null);
  const [pillarCode, setPillarCode] = useState('');
  const [pillarName, setPillarName] = useState('');
  const [pillarWeight, setPillarWeight] = useState('1.0');
  const [pillarFormError, setPillarFormError] = useState('');

  // Archive pillar modal state (when pillar has active topics)
  const [archivePillarTarget, setArchivePillarTarget] = useState<ContentPillar | null>(null);
  const [archivePillarMode, setArchivePillarMode] = useState<'archive-topics' | 'reassign-topics'>('archive-topics');
  const [archiveReassignId, setArchiveReassignId] = useState<number | ''>('');
  const [archivePillarError, setArchivePillarError] = useState('');

  // Restore pillar modal state (when pillar has archived topics)
  const [restorePillarTarget, setRestorePillarTarget] = useState<ContentPillar | null>(null);
  const [restorePillarIncludeTopics, setRestorePillarIncludeTopics] = useState(true);

  // Delete pillar modal state
  const [deletePillarTarget, setDeletePillarTarget] = useState<ContentPillar | null>(null);
  const [deletePillarMode, setDeletePillarMode] = useState<'reassign-topics' | 'delete-topics'>('reassign-topics');
  const [deleteReassignId, setDeleteReassignId] = useState<number | ''>('');
  const [deletePillarDiskFiles, setDeletePillarDiskFiles] = useState(true);
  const [deletePillarConfirmed, setDeletePillarConfirmed] = useState(false);
  const [deletePillarError, setDeletePillarError] = useState('');

  // Topic add/edit modal state
  const [topicModal, setTopicModal] = useState<
    { mode: 'add'; defaultPillarId?: number } | { mode: 'edit'; topic: TopicItem } | null
  >(null);
  const [topicPillarId, setTopicPillarId] = useState<number>(1);
  const [topicTitle, setTopicTitle] = useState('');
  const [topicPearl, setTopicPearl] = useState('');
  const [topicPlacement, setTopicPlacement] = useState<'top' | 'bottom'>('bottom');
  const [topicStatus, setTopicStatus] = useState<TopicStatus>('queued');
  const [addAnotherTopic, setAddAnotherTopic] = useState(false);
  const [topicFormError, setTopicFormError] = useState('');

  // Restore topics whose parent pillar is archived
  const [restoreTopicsModal, setRestoreTopicsModal] = useState<{
    topicIds: number[];
    archivedParents: ContentPillar[];
  } | null>(null);
  const [restoreTopicsMode, setRestoreTopicsMode] = useState<'restore-parents' | 'reassign'>('restore-parents');
  const [restoreTopicsTargetPillarId, setRestoreTopicsTargetPillarId] = useState<number | ''>('');
  const [restoreTopicsError, setRestoreTopicsError] = useState('');

  // Bulk move topics modal
  const [moveTopicsModalIds, setMoveTopicsModalIds] = useState<number[] | null>(null);
  const [moveTargetPillarId, setMoveTargetPillarId] = useState<number | ''>('');
  const [moveTopicsError, setMoveTopicsError] = useState('');

  // Delete topic(s) confirmation modal
  const [deleteTopicsModalIds, setDeleteTopicsModalIds] = useState<number[] | null>(null);
  const [deleteTopicsDiskFiles, setDeleteTopicsDiskFiles] = useState(true);
  const [deleteTopicsError, setDeleteTopicsError] = useState('');

  useEffect(() => {
    let active = true;
    void fetchAllTopicArtifacts().then((indexed) => {
      if (active) setArtifactsByCode(indexed);
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshArtifacts = () => {
    void fetchAllTopicArtifacts().then(setArtifactsByCode);
  };

  // Derived summaries
  const activePillars = useMemo(() => getActivePillars(workspace.pillars), [workspace.pillars]);
  const archivedPillars = useMemo(
    () => workspace.pillars.filter((p) => Boolean(p.archived)),
    [workspace.pillars],
  );
  const activeTopics = useMemo(() => getActiveTopics(workspace.topics), [workspace.topics]);
  const archivedTopics = useMemo(
    () => workspace.topics.filter((t) => Boolean(t.archived)),
    [workspace.topics],
  );
  const pillarMap = useMemo(
    () => new Map(workspace.pillars.map((p) => [p.id, p])),
    [workspace.pillars],
  );

  const publishedActiveCount = useMemo(
    () => activeTopics.filter((t) => t.status === 'published').length,
    [activeTopics],
  );
  const runsCount = useMemo(
    () => workspace.topics.filter((t) => Boolean(workspace.runs[t.id])).length,
    [workspace.topics, workspace.runs],
  );

  // Per-pillar statistics
  const pillarStats = useMemo(() => {
    const map = new Map<
      number,
      {
        active: number;
        archived: number;
        total: number;
        published: number;
        withRuns: number;
        diskFiles: number;
      }
    >();
    for (const p of workspace.pillars) {
      map.set(p.id, { active: 0, archived: 0, total: 0, published: 0, withRuns: 0, diskFiles: 0 });
    }
    for (const t of workspace.topics) {
      const entry = map.get(t.pillarId);
      if (!entry) continue;
      entry.total += 1;
      if (t.archived) entry.archived += 1;
      else entry.active += 1;
      if (t.status === 'published') entry.published += 1;
      if (workspace.runs[t.id]) entry.withRuns += 1;
      entry.diskFiles += artifactsByCode[t.topicCode]?.length ?? 0;
    }
    return map;
  }, [workspace.pillars, workspace.topics, workspace.runs, artifactsByCode]);

  // Prune selection when topics disappear
  useEffect(() => {
    const validIds = new Set(workspace.topics.map((t) => t.id));
    setSelectedTopicIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<number>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [workspace.topics]);

  // Reset pillar filter if deleted
  useEffect(() => {
    if (topicPillarFilter !== 'all' && !pillarMap.has(topicPillarFilter)) {
      setTopicPillarFilter('all');
    }
  }, [topicPillarFilter, pillarMap]);

  // Filtered pillars
  const filteredPillars = useMemo(() => {
    const q = pillarSearch.trim().toLowerCase();
    return workspace.pillars.filter((p) => {
      if (pillarLifecycle === 'active' && p.archived) return false;
      if (pillarLifecycle === 'archived' && !p.archived) return false;
      if (q) {
        const hay = `${p.code} ${p.name} ${p.topicRange}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [workspace.pillars, pillarLifecycle, pillarSearch]);

  // Filtered & sorted topics
  const filteredTopics = useMemo(() => {
    const q = topicSearch.trim().toLowerCase();
    const list = workspace.topics.filter((t) => {
      if (topicLifecycle === 'active' && t.archived) return false;
      if (topicLifecycle === 'archived' && !t.archived) return false;
      if (topicPillarFilter !== 'all' && t.pillarId !== topicPillarFilter) return false;
      if (topicStatusFilter !== 'all' && t.status !== topicStatusFilter) return false;
      if (q) {
        const pillar = pillarMap.get(t.pillarId);
        const hay = `${t.topicCode} ${t.title} ${t.learningPearl} ${pillar?.code ?? ''} ${pillar?.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (topicSort === 'priority') {
      sorted.sort((a, b) => a.priority - b.priority || a.id - b.id);
    } else if (topicSort === 'pillar') {
      sorted.sort((a, b) => a.pillarId - b.pillarId || a.id - b.id);
    } else if (topicSort === 'status') {
      const order: Record<TopicStatus, number> = {
        published: 0,
        producing: 1,
        storyboard: 2,
        scripting: 3,
        queued: 4,
      };
      sorted.sort((a, b) => order[a.status] - order[b.status] || a.id - b.id);
    } else if (topicSort === 'archivedAt') {
      sorted.sort((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? '') || a.id - b.id);
    } else {
      sorted.sort((a, b) => a.id - b.id);
    }
    return sorted;
  }, [workspace.topics, topicLifecycle, topicPillarFilter, topicStatusFilter, topicSearch, topicSort, pillarMap]);

  const totalPages = pageSize <= 0 ? 1 : Math.max(1, Math.ceil(filteredTopics.length / pageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    setPage(1);
  }, [topicLifecycle, topicPillarFilter, topicStatusFilter, topicSearch, topicSort, pageSize]);

  const paginatedTopics = useMemo(() => {
    if (pageSize <= 0) return filteredTopics;
    const start = (safePage - 1) * pageSize;
    return filteredTopics.slice(start, start + pageSize);
  }, [filteredTopics, pageSize, safePage]);

  const selectedTopicsList = useMemo(
    () => workspace.topics.filter((t) => selectedTopicIds.has(t.id)),
    [workspace.topics, selectedTopicIds],
  );
  const selectedActiveIds = useMemo(
    () => selectedTopicsList.filter((t) => !t.archived).map((t) => t.id),
    [selectedTopicsList],
  );
  const selectedArchivedIds = useMemo(
    () => selectedTopicsList.filter((t) => Boolean(t.archived)).map((t) => t.id),
    [selectedTopicsList],
  );

  const allVisibleSelected =
    paginatedTopics.length > 0 && paginatedTopics.every((t) => selectedTopicIds.has(t.id));

  const nextTopicCodePreview = useMemo(
    () => formatTopicCode(getNextTopicId(workspace.topics, workspace.runs)),
    [workspace.topics, workspace.runs],
  );

  // ── Pillar Handlers ──────────────────────────────────────────────────────

  function openAddPillarModal() {
    setPillarCode(getSuggestedPillarCode(workspace.pillars));
    setPillarName('');
    setPillarWeight('1.0');
    setPillarFormError('');
    setPillarModal({ mode: 'add' });
  }

  function openEditPillarModal(pillar: ContentPillar) {
    setPillarCode(pillar.code);
    setPillarName(pillar.name);
    setPillarWeight(String(pillar.weight));
    setPillarFormError('');
    setPillarModal({ mode: 'edit', pillar });
  }

  async function handleSubmitPillarModal(event: FormEvent) {
    event.preventDefault();
    if (!pillarModal) return;
    setPillarFormError('');
    const parsedWeight = Number(pillarWeight);

    if (pillarModal.mode === 'add') {
      const input = { code: pillarCode, name: pillarName, weight: parsedWeight };
      const precheck = addPillar(workspace, input);
      if (!precheck.ok) {
        setPillarFormError(precheck.error);
        return;
      }
      setReserving(true);
      let reservedId: number;
      try {
        reservedId = (await reserveWorkspaceId('pillar')).id;
      } catch (err) {
        const notice = toErrorNotice(err, 'Could not reserve a new id. Try again.');
        setPillarFormError(
          notice.correlationId ? `${notice.message} (ref ${notice.correlationId})` : notice.message,
        );
        return;
      } finally {
        setReserving(false);
      }
      const result = addPillar(latestWorkspaceRef.current, { ...input, id: reservedId });
      if (!result.ok) {
        setPillarFormError(result.error);
        return;
      }
      onUpdateWorkspace((current) => {
        const applied = addPillar(current, { ...input, id: reservedId });
        return applied.ok ? applied.workspace : current;
      });
      pushToast(`Added Pillar ${result.pillar.code} · ${result.pillar.name}.`, 'success');
      setPillarModal(null);
      setView('pillars');
      setPillarLifecycle('active');
    } else {
      const result = updatePillar(workspace, pillarModal.pillar.id, {
        code: pillarCode,
        name: pillarName,
        weight: parsedWeight,
      });
      if (!result.ok) {
        setPillarFormError(result.error);
        return;
      }
      onUpdateWorkspace(result.workspace);
      pushToast(`Updated Pillar ${result.pillar.code} · ${result.pillar.name}.`, 'success');
      setPillarModal(null);
    }
  }

  function initiateArchivePillar(pillar: ContentPillar) {
    const stats = pillarStats.get(pillar.id);
    if (!stats || stats.active === 0) {
      const result = archivePillar(workspace, pillar.id, { mode: 'archive-topics' });
      if (!result.ok) {
        pushToast(result.error, 'error');
        return;
      }
      onUpdateWorkspace(result.workspace);
      pushToast(`Archived Pillar ${pillar.code} · ${pillar.name}.`, 'success');
      return;
    }

    const otherActive = activePillars.filter((p) => p.id !== pillar.id);
    setArchivePillarTarget(pillar);
    setArchivePillarMode('archive-topics');
    setArchiveReassignId(otherActive[0]?.id ?? '');
    setArchivePillarError('');
  }

  function confirmArchivePillar(event: FormEvent) {
    event.preventDefault();
    if (!archivePillarTarget) return;
    setArchivePillarError('');
    const result = archivePillar(workspace, archivePillarTarget.id, {
      mode: archivePillarMode,
      reassignToPillarId:
        archivePillarMode === 'reassign-topics' && typeof archiveReassignId === 'number'
          ? archiveReassignId
          : undefined,
    });
    if (!result.ok) {
      setArchivePillarError(result.error);
      return;
    }
    onUpdateWorkspace(result.workspace);
    const detail =
      archivePillarMode === 'reassign-topics'
        ? `reassigned ${result.affectedTopicCount} active topic${result.affectedTopicCount === 1 ? '' : 's'}`
        : `archived ${result.affectedTopicCount} active topic${result.affectedTopicCount === 1 ? '' : 's'}`;
    pushToast(
      `Archived Pillar ${archivePillarTarget.code} and ${detail}.`,
      'success',
    );
    setArchivePillarTarget(null);
  }

  function initiateRestorePillar(pillar: ContentPillar) {
    const stats = pillarStats.get(pillar.id);
    if (!stats || stats.archived === 0) {
      const result = restorePillar(workspace, pillar.id, { restoreTopics: false });
      if (!result.ok) {
        pushToast(result.error, 'error');
        return;
      }
      onUpdateWorkspace(result.workspace);
      pushToast(`Restored Pillar ${pillar.code} · ${pillar.name}.`, 'success');
      return;
    }
    setRestorePillarTarget(pillar);
    setRestorePillarIncludeTopics(true);
  }

  function confirmRestorePillar(event: FormEvent) {
    event.preventDefault();
    if (!restorePillarTarget) return;
    const result = restorePillar(workspace, restorePillarTarget.id, {
      restoreTopics: restorePillarIncludeTopics,
    });
    if (!result.ok) {
      pushToast(result.error, 'error');
      return;
    }
    onUpdateWorkspace(result.workspace);
    pushToast(
      result.restoredTopicCount > 0
        ? `Restored Pillar ${restorePillarTarget.code} and ${result.restoredTopicCount} topic${result.restoredTopicCount === 1 ? '' : 's'}.`
        : `Restored Pillar ${restorePillarTarget.code} · ${restorePillarTarget.name}.`,
      'success',
    );
    setRestorePillarTarget(null);
  }

  function initiateDeletePillar(pillar: ContentPillar) {
    const remaining = workspace.pillars.filter((p) => p.id !== pillar.id);
    const preferredTarget = remaining.find((p) => !p.archived) ?? remaining[0];
    setDeletePillarTarget(pillar);
    setDeletePillarMode('reassign-topics');
    setDeleteReassignId(preferredTarget?.id ?? '');
    setDeletePillarDiskFiles(true);
    setDeletePillarConfirmed(false);
    setDeletePillarError('');
  }

  async function cleanupDiskArtifacts(topicCodes: string[]): Promise<{ filesRemoved: number; failures: number }> {
    if (!canDeleteArtifacts) return { filesRemoved: 0, failures: 0 };
    const codesWithFiles = topicCodes.filter((code) => (artifactsByCode[code]?.length ?? 0) > 0);
    if (codesWithFiles.length === 0) return { filesRemoved: 0, failures: 0 };
    setDeletingDisk(true);
    let filesRemoved = 0;
    let failures = 0;
    try {
      const results = await Promise.allSettled(
        codesWithFiles.map((code) => deleteTopicArtifactsOnServer(code)),
      );
      for (const r of results) {
        if (r.status === 'fulfilled') filesRemoved += r.value.removedFiles;
        else failures += 1;
      }
      refreshArtifacts();
    } finally {
      setDeletingDisk(false);
    }
    return { filesRemoved, failures };
  }

  async function confirmDeletePillar(event: FormEvent) {
    event.preventDefault();
    if (!deletePillarTarget) return;
    setDeletePillarError('');

    const stats = pillarStats.get(deletePillarTarget.id);
    const hasTopics = (stats?.total ?? 0) > 0;
    const effectiveMode = hasTopics ? deletePillarMode : 'reassign-topics';

    if (hasTopics && effectiveMode === 'delete-topics' && !deletePillarConfirmed) {
      setDeletePillarError('Confirm that you understand all topics in this pillar will be permanently deleted.');
      return;
    }

    const result = deletePillar(workspace, deletePillarTarget.id, {
      mode: effectiveMode,
      reassignToPillarId:
        effectiveMode === 'reassign-topics' && typeof deleteReassignId === 'number'
          ? deleteReassignId
          : undefined,
    });
    if (!result.ok) {
      setDeletePillarError(result.error);
      return;
    }

    onUpdateWorkspace(result.workspace);
    const deletedLabel = `Pillar ${deletePillarTarget.code} · ${deletePillarTarget.name}`;
    setDeletePillarTarget(null);

    if (result.deletedTopics.length > 0 && canDeleteArtifacts && deletePillarDiskFiles) {
      const cleanup = await cleanupDiskArtifacts(result.deletedTopics.map((t) => t.topicCode));
      const diskNote =
        cleanup.filesRemoved > 0
          ? ` and removed ${cleanup.filesRemoved} media file${cleanup.filesRemoved === 1 ? '' : 's'} from disk`
          : '';
      const warnNote =
        cleanup.failures > 0 ? ` (${cleanup.failures} folder cleanup failed)` : '';
      pushToast(
        `Deleted ${deletedLabel} and ${result.deletedTopics.length} topic${result.deletedTopics.length === 1 ? '' : 's'}${diskNote}${warnNote}.`,
        cleanup.failures > 0 ? 'default' : 'success',
      );
    } else if (result.reassignedCount > 0) {
      pushToast(
        `Deleted ${deletedLabel} and reassigned ${result.reassignedCount} topic${result.reassignedCount === 1 ? '' : 's'}.`,
        'success',
      );
    } else if (result.deletedTopics.length > 0) {
      pushToast(
        `Deleted ${deletedLabel} and ${result.deletedTopics.length} topic${result.deletedTopics.length === 1 ? '' : 's'}.`,
        'success',
      );
    } else {
      pushToast(`Deleted ${deletedLabel}.`, 'success');
    }
  }

  // ── Topic Handlers ───────────────────────────────────────────────────────

  function openAddTopicModal(defaultPillarId?: number) {
    const fallbackPillar =
      defaultPillarId ??
      (topicPillarFilter !== 'all' ? topicPillarFilter : undefined) ??
      activePillars[0]?.id ??
      workspace.pillars[0]?.id ??
      1;
    setTopicPillarId(fallbackPillar);
    setTopicTitle('');
    setTopicPearl('');
    setTopicPlacement('bottom');
    setAddAnotherTopic(false);
    setTopicFormError('');
    setTopicModal({ mode: 'add', defaultPillarId: fallbackPillar });
  }

  function openEditTopicModal(topic: TopicItem) {
    setTopicPillarId(topic.pillarId);
    setTopicTitle(topic.title);
    setTopicPearl(topic.learningPearl);
    setTopicStatus(topic.status);
    setTopicFormError('');
    setTopicModal({ mode: 'edit', topic });
  }

  async function handleSubmitTopicModal(event: FormEvent) {
    event.preventDefault();
    if (!topicModal) return;
    setTopicFormError('');

    if (topicModal.mode === 'add') {
      const input = {
        pillarId: topicPillarId,
        title: topicTitle,
        learningPearl: topicPearl,
        placement: topicPlacement,
      };
      const precheck = addTopic(workspace, input);
      if (!precheck.ok) {
        setTopicFormError(precheck.error);
        return;
      }
      setReserving(true);
      let reservedId: number;
      try {
        reservedId = (await reserveWorkspaceId('topic')).id;
      } catch (err) {
        const notice = toErrorNotice(err, 'Could not reserve a new id. Try again.');
        setTopicFormError(
          notice.correlationId ? `${notice.message} (ref ${notice.correlationId})` : notice.message,
        );
        return;
      } finally {
        setReserving(false);
      }
      const result = addTopic(latestWorkspaceRef.current, { ...input, id: reservedId });
      if (!result.ok) {
        setTopicFormError(result.error);
        return;
      }
      onUpdateWorkspace((current) => {
        const applied = addTopic(current, { ...input, id: reservedId });
        return applied.ok ? applied.workspace : current;
      });
      pushToast(`Added Topic #${result.topic.topicCode} · ${result.topic.title}.`, 'success');
      if (addAnotherTopic) {
        setTopicTitle('');
        setTopicPearl('');
      } else {
        setTopicModal(null);
      }
      setView('topics');
      setTopicLifecycle('active');
    } else {
      const result = updateTopic(workspace, topicModal.topic.id, {
        pillarId: topicPillarId,
        title: topicTitle,
        learningPearl: topicPearl,
        status: topicStatus,
      });
      if (!result.ok) {
        setTopicFormError(result.error);
        return;
      }
      onUpdateWorkspace(result.workspace);
      pushToast(`Updated Topic #${result.topic.topicCode} · ${result.topic.title}.`, 'success');
      setTopicModal(null);
    }
  }

  function handleArchiveTopics(ids: number[]) {
    const result = archiveTopics(workspace, ids);
    if (!result.ok) {
      pushToast(result.error, 'error');
      return;
    }
    onUpdateWorkspace(result.workspace);
    setSelectedTopicIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    pushToast(
      result.archivedCount === 1
        ? 'Archived topic. It is hidden from the active queue and can be restored anytime.'
        : `Archived ${result.archivedCount} topics.`,
      'success',
    );
  }

  function initiateRestoreTopics(ids: number[]) {
    const candidates = workspace.topics.filter((t) => ids.includes(t.id) && t.archived);
    if (candidates.length === 0) return;

    const archivedParentMap = new Map<number, ContentPillar>();
    for (const t of candidates) {
      const parent = pillarMap.get(t.pillarId);
      if (parent?.archived) archivedParentMap.set(parent.id, parent);
    }

    if (archivedParentMap.size === 0) {
      const result = restoreTopics(workspace, ids);
      if (!result.ok) {
        pushToast(result.error, 'error');
        return;
      }
      onUpdateWorkspace(result.workspace);
      setSelectedTopicIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      pushToast(
        result.restoredCount === 1
          ? 'Restored topic to the active production queue.'
          : `Restored ${result.restoredCount} topics to the active production queue.`,
        'success',
      );
      return;
    }

    setRestoreTopicsModal({
      topicIds: candidates.map((c) => c.id),
      archivedParents: [...archivedParentMap.values()],
    });
    setRestoreTopicsMode('restore-parents');
    setRestoreTopicsTargetPillarId(activePillars[0]?.id ?? '');
    setRestoreTopicsError('');
  }

  function confirmRestoreTopicsModal(event: FormEvent) {
    event.preventDefault();
    if (!restoreTopicsModal) return;
    setRestoreTopicsError('');
    const result = restoreTopics(workspace, restoreTopicsModal.topicIds, {
      restoreParentPillars: restoreTopicsMode === 'restore-parents',
      reassignArchivedPillarToId:
        restoreTopicsMode === 'reassign' && typeof restoreTopicsTargetPillarId === 'number'
          ? restoreTopicsTargetPillarId
          : undefined,
    });
    if (!result.ok) {
      setRestoreTopicsError(result.error);
      return;
    }
    onUpdateWorkspace(result.workspace);
    setSelectedTopicIds((prev) => {
      const next = new Set(prev);
      for (const id of restoreTopicsModal.topicIds) next.delete(id);
      return next;
    });
    const extra =
      result.restoredPillarIds.length > 0
        ? ` and restored ${result.restoredPillarIds.length} parent pillar${result.restoredPillarIds.length === 1 ? '' : 's'}`
        : ' and moved to the selected active pillar';
    pushToast(
      `Restored ${result.restoredCount} topic${result.restoredCount === 1 ? '' : 's'}${extra}.`,
      'success',
    );
    setRestoreTopicsModal(null);
  }

  function openMoveTopicsModal(ids: number[]) {
    if (ids.length === 0) return;
    setMoveTopicsModalIds(ids);
    setMoveTargetPillarId(activePillars[0]?.id ?? workspace.pillars[0]?.id ?? '');
    setMoveTopicsError('');
  }

  function confirmMoveTopicsModal(event: FormEvent) {
    event.preventDefault();
    if (!moveTopicsModalIds || typeof moveTargetPillarId !== 'number') {
      setMoveTopicsError('Select a destination pillar.');
      return;
    }
    const result = moveTopicsToPillar(workspace, moveTopicsModalIds, moveTargetPillarId);
    if (!result.ok) {
      setMoveTopicsError(result.error);
      return;
    }
    const targetPillar = pillarMap.get(moveTargetPillarId);
    onUpdateWorkspace(result.workspace);
    setSelectedTopicIds(new Set());
    setMoveTopicsModalIds(null);
    pushToast(
      `Moved ${result.movedCount} topic${result.movedCount === 1 ? '' : 's'} to Pillar ${targetPillar?.code ?? moveTargetPillarId}.`,
      'success',
    );
  }

  function initiateDeleteTopics(ids: number[]) {
    if (ids.length === 0) return;
    setDeleteTopicsModalIds(ids);
    setDeleteTopicsDiskFiles(true);
    setDeleteTopicsError('');
  }

  async function confirmDeleteTopics(event: FormEvent) {
    event.preventDefault();
    if (!deleteTopicsModalIds) return;
    setDeleteTopicsError('');

    const result = deleteTopics(workspace, deleteTopicsModalIds);
    if (!result.ok) {
      setDeleteTopicsError(result.error);
      return;
    }

    onUpdateWorkspace(result.workspace);
    setSelectedTopicIds((prev) => {
      const next = new Set(prev);
      for (const t of result.deletedTopics) next.delete(t.id);
      return next;
    });
    setDeleteTopicsModalIds(null);

    if (canDeleteArtifacts && deleteTopicsDiskFiles) {
      const cleanup = await cleanupDiskArtifacts(result.deletedTopics.map((t) => t.topicCode));
      const diskNote =
        cleanup.filesRemoved > 0
          ? ` and removed ${cleanup.filesRemoved} media file${cleanup.filesRemoved === 1 ? '' : 's'} from disk`
          : '';
      const warnNote =
        cleanup.failures > 0 ? ` (${cleanup.failures} folder cleanup failed)` : '';
      pushToast(
        result.deletedTopics.length === 1
          ? `Deleted Topic #${result.deletedTopics[0].topicCode}${diskNote}${warnNote}.`
          : `Deleted ${result.deletedTopics.length} topics${diskNote}${warnNote}.`,
        cleanup.failures > 0 ? 'default' : 'success',
      );
    } else {
      pushToast(
        result.deletedTopics.length === 1
          ? `Deleted Topic #${result.deletedTopics[0].topicCode}.`
          : `Deleted ${result.deletedTopics.length} topics.`,
        'success',
      );
    }
  }

  // Delete topics modal impact breakdown
  const deleteTopicsImpact = useMemo(() => {
    if (!deleteTopicsModalIds) return null;
    const set = new Set(deleteTopicsModalIds);
    const items = workspace.topics.filter((t) => set.has(t.id));
    const runsAffected = items.filter((t) => Boolean(workspace.runs[t.id])).length;
    const publishedAffected = items.filter((t) => t.status === 'published').length;
    const diskFiles = items.reduce(
      (sum, t) => sum + (artifactsByCode[t.topicCode]?.length ?? 0),
      0,
    );
    const wouldEmptyWorkspace = workspace.topics.length - items.length < 1;
    return { items, runsAffected, publishedAffected, diskFiles, wouldEmptyWorkspace };
  }, [deleteTopicsModalIds, workspace.topics, workspace.runs, artifactsByCode]);

  const hasTopicFilters =
    topicSearch.trim().length > 0 ||
    topicPillarFilter !== 'all' ||
    topicStatusFilter !== 'all' ||
    topicLifecycle !== 'active';

  const topicModalPillars = useMemo(() => {
    const base = activePillars.length > 0 ? activePillars : workspace.pillars;
    if (topicModal?.mode === 'edit') {
      const current = pillarMap.get(topicModal.topic.pillarId);
      if (current && !base.some((p) => p.id === current.id)) {
        return [current, ...base];
      }
    }
    return base;
  }, [activePillars, workspace.pillars, topicModal, pillarMap]);

  return (
    <div className="space-y-6">
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">Content Taxonomy</p>
          <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
            Pillars and Topics
          </h1>
          <p className="mt-1 text-sm text-[var(--color-on-surface-variant)] max-w-[68ch]">
            Add new content pillars and production topics, reorganize ownership, archive retired entries out of the active queue, or permanently delete unused items.
          </p>
        </div>

        {/* Single visible primary CTA per Emberline rule */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {view === 'pillars' ? (
            <>
              <button
                type="button"
                onClick={() => openAddTopicModal()}
                className="btn btn-outline"
              >
                <Plus className="size-4" />
                Add topic
              </button>
              <button
                type="button"
                onClick={openAddPillarModal}
                className="btn btn-primary"
              >
                <FolderPlus className="size-4" />
                Add pillar
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={openAddPillarModal}
                className="btn btn-outline"
              >
                <FolderPlus className="size-4" />
                Add pillar
              </button>
              <button
                type="button"
                onClick={() => openAddTopicModal()}
                className="btn btn-primary"
              >
                <Plus className="size-4" />
                Add topic
              </button>
            </>
          )}
        </div>
      </div>

      {syncNotice && (
        <div role="status" className="ember-alert ember-alert-warning">
          <Info className="size-4 shrink-0 mt-0.5" />
          <p className="min-w-0 break-words">{syncNotice}</p>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => {
            setView('pillars');
            setPillarLifecycle('active');
          }}
          className="ember-card-interactive p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Active Pillars</span>
            <FolderKanban className="size-4 text-[var(--color-primary-strong)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {activePillars.length}{' '}
            <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">
              / {workspace.pillars.length} total
            </span>
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
            {archivedPillars.length > 0
              ? `${archivedPillars.length} archived`
              : 'All pillars active in Stage 1'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setView('topics');
            setTopicLifecycle('active');
            setTopicPillarFilter('all');
          }}
          className="ember-card-interactive p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Active Topics</span>
            <ListOrdered className="size-4 text-[var(--color-primary-strong)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {activeTopics.length}{' '}
            <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">
              / {workspace.topics.length} total
            </span>
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
            Next code (estimated) <span className="ember-data font-medium">#{nextTopicCodePreview}</span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setView('topics');
            setTopicLifecycle('all');
            setTopicStatusFilter('published');
          }}
          className="ember-card-interactive p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">In Production</span>
            <Film className="size-4 text-[var(--color-success)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {publishedActiveCount}{' '}
            <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">published</span>
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
            {runsCount} topic{runsCount === 1 ? '' : 's'} with saved pipeline runs
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            if (archivedPillars.length > 0 && archivedTopics.length === 0) {
              setView('pillars');
              setPillarLifecycle('archived');
            } else {
              setView('topics');
              setTopicLifecycle('archived');
              setTopicPillarFilter('all');
              setTopicStatusFilter('all');
            }
          }}
          className="ember-card-interactive p-4 text-left cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Archived</span>
            <Archive className="size-4 text-[var(--color-on-surface-variant)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {archivedPillars.length + archivedTopics.length}
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
            {archivedPillars.length} pillar{archivedPillars.length === 1 ? '' : 's'} · {archivedTopics.length} topic{archivedTopics.length === 1 ? '' : 's'}
          </p>
        </button>
      </div>

      {/* Primary View Switcher: Pillars vs Topics */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Manage pillars or topics" className="ember-segmented">
          <button
            type="button"
            aria-pressed={view === 'pillars'}
            onClick={() => setView('pillars')}
            className={`ember-segmented-btn inline-flex items-center gap-2 ${
              view === 'pillars' ? 'ember-segmented-btn-active' : ''
            }`}
          >
            <FolderKanban className="size-3.5" />
            Pillars
            <span className="ember-data opacity-75">({workspace.pillars.length})</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'topics'}
            onClick={() => setView('topics')}
            className={`ember-segmented-btn inline-flex items-center gap-2 ${
              view === 'topics' ? 'ember-segmented-btn-active' : ''
            }`}
          >
            <ListOrdered className="size-3.5" />
            Topics
            <span className="ember-data opacity-75">({workspace.topics.length})</span>
          </button>
        </div>

        {deletingDisk && (
          <span className="ember-badge ember-badge-info inline-flex items-center gap-1.5">
            <Loader2 className="size-3 animate-spin" />
            Cleaning up media files…
          </span>
        )}
      </div>

      {/* ── PILLARS MANAGEMENT VIEW ───────────────────────────────────────── */}
      {view === 'pillars' && (
        <div className="space-y-4">
          {/* Pillars Toolbar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="size-4 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={pillarSearch}
                onChange={(e) => setPillarSearch(e.target.value)}
                placeholder="Search pillars by code or name…"
                aria-label="Search pillars"
                className="field-input pl-9"
              />
            </div>

            <div role="group" aria-label="Filter pillars by lifecycle" className="ember-segmented self-start">
              {(
                [
                  { id: 'active', label: `Active (${activePillars.length})` },
                  { id: 'archived', label: `Archived (${archivedPillars.length})` },
                  { id: 'all', label: `All (${workspace.pillars.length})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={pillarLifecycle === opt.id}
                  onClick={() => setPillarLifecycle(opt.id)}
                  className={`ember-segmented-btn ${
                    pillarLifecycle === opt.id ? 'ember-segmented-btn-active' : ''
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {filteredPillars.length === 0 ? (
            <div className="ember-card p-10 text-center space-y-3">
              <FolderKanban className="size-7 text-[var(--color-on-surface-variant)] mx-auto" />
              <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
                {pillarLifecycle === 'archived'
                  ? 'No archived pillars'
                  : 'No pillars match your filter'}
              </h2>
              <p className="text-sm text-[var(--color-on-surface-variant)] max-w-[48ch] mx-auto">
                {pillarLifecycle === 'archived'
                  ? 'Archived pillars stay hidden from Stage 1 while preserving their historical topics and runs.'
                  : 'Clear your search query or switch lifecycle filters, or create a new content pillar.'}
              </p>
              {(pillarSearch.trim() || pillarLifecycle !== 'active') && (
                <button
                  type="button"
                  onClick={() => {
                    setPillarSearch('');
                    setPillarLifecycle('active');
                  }}
                  className="btn btn-outline btn-sm"
                >
                  <RotateCcw className="size-3.5" />
                  Show active pillars
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPillars.map((pillar) => {
                const stats = pillarStats.get(pillar.id) ?? {
                  active: 0,
                  archived: 0,
                  total: 0,
                  published: 0,
                  withRuns: 0,
                  diskFiles: 0,
                };
                const isLastPillar = workspace.pillars.length <= 1;

                return (
                  <article
                    key={pillar.id}
                    className={`ember-card p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                      pillar.archived ? 'opacity-90' : ''
                    }`}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="ember-badge ember-badge-brand ember-data">
                          Pillar {pillar.code}
                        </span>
                        <h2 className="text-base font-semibold text-[var(--color-on-surface)] break-words">
                          {pillar.name}
                        </h2>
                        {pillar.archived ? (
                          <span className="ember-badge ember-badge-warning">
                            <Archive className="size-3" />
                            Archived{pillar.archivedAt ? ` · ${formatShortDate(pillar.archivedAt)}` : ''}
                          </span>
                        ) : (
                          <span className="ember-badge ember-badge-success">Active</span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
                        <span>
                          <strong className="text-[var(--color-on-surface)]">{stats.active}</strong> active topic
                          {stats.active === 1 ? '' : 's'}
                        </span>
                        {stats.archived > 0 && (
                          <span>
                            <strong className="text-[var(--color-on-surface)]">{stats.archived}</strong> archived
                          </span>
                        )}
                        {stats.published > 0 && (
                          <span>
                            <strong className="text-[var(--color-success)]">{stats.published}</strong> published
                          </span>
                        )}
                        {stats.withRuns > 0 && (
                          <span>{stats.withRuns} with runs</span>
                        )}
                        <span>Weight {pillar.weight.toFixed(2)}×</span>
                        {pillar.topicRange && <span>Range {pillar.topicRange}</span>}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setTopicPillarFilter(pillar.id);
                          setTopicLifecycle(
                            stats.active > 0 ? 'active' : stats.archived > 0 ? 'archived' : 'all',
                          );
                          setView('topics');
                        }}
                        className="btn btn-outline btn-sm"
                      >
                        Topics ({stats.total})
                      </button>

                      {!pillar.archived && (
                        <button
                          type="button"
                          onClick={() => openAddTopicModal(pillar.id)}
                          aria-label={`Add topic to Pillar ${pillar.code}`}
                          className="btn btn-outline btn-sm"
                        >
                          <Plus className="size-3.5" />
                          Add topic
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openEditPillarModal(pillar)}
                        aria-label={`Edit Pillar ${pillar.code}: ${pillar.name}`}
                        title="Edit pillar"
                        className="btn btn-outline btn-sm"
                      >
                        <Pencil className="size-3.5" />
                        Edit
                      </button>

                      {pillar.archived ? (
                        <button
                          type="button"
                          onClick={() => initiateRestorePillar(pillar)}
                          aria-label={`Restore Pillar ${pillar.code}: ${pillar.name}`}
                          className="btn btn-secondary btn-sm"
                        >
                          <ArchiveRestore className="size-3.5" />
                          Restore
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => initiateArchivePillar(pillar)}
                          aria-label={`Archive Pillar ${pillar.code}: ${pillar.name}`}
                          className="btn btn-outline btn-sm"
                        >
                          <Archive className="size-3.5" />
                          Archive
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isLastPillar}
                        onClick={() => initiateDeletePillar(pillar)}
                        aria-label={`Delete Pillar ${pillar.code}: ${pillar.name}`}
                        title={
                          isLastPillar
                            ? 'At least one pillar must remain in the workspace'
                            : 'Delete pillar permanently'
                        }
                        className="btn btn-outline btn-sm text-[var(--color-error)] border-[var(--color-error)]/40 hover:bg-[var(--color-error-container)]"
                      >
                        <Trash2 className="size-3.5" />
                        Delete
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── TOPICS MANAGEMENT VIEW ────────────────────────────────────────── */}
      {view === 'topics' && (
        <div className="space-y-4">
          {/* Topics Filters Bar */}
          <div className="ember-card p-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">
                <div className="relative w-full sm:w-64">
                  <Search className="size-4 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={topicSearch}
                    onChange={(e) => setTopicSearch(e.target.value)}
                    placeholder="Search code, title, pearl…"
                    aria-label="Search topics"
                    className="field-input pl-9"
                  />
                </div>

                <select
                  value={topicPillarFilter === 'all' ? 'all' : String(topicPillarFilter)}
                  onChange={(e) =>
                    setTopicPillarFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
                  }
                  aria-label="Filter topics by pillar"
                  className="field-select w-full sm:w-auto sm:max-w-[240px]"
                >
                  <option value="all">All pillars ({workspace.pillars.length})</option>
                  {workspace.pillars.map((p) => (
                    <option key={p.id} value={p.id}>
                      P{p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                    </option>
                  ))}
                </select>

                <select
                  value={topicStatusFilter}
                  onChange={(e) => setTopicStatusFilter(e.target.value as TopicStatus | 'all')}
                  aria-label="Filter topics by pipeline status"
                  className="field-select w-full sm:w-auto"
                >
                  <option value="all">All statuses</option>
                  {ALL_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {STATUS_META[st].text}
                    </option>
                  ))}
                </select>

                <select
                  value={topicSort}
                  onChange={(e) => setTopicSort(e.target.value as TopicSortBy)}
                  aria-label="Sort topics"
                  className="field-select w-full sm:w-auto"
                >
                  <option value="id">Sort: Topic ID</option>
                  <option value="priority">Sort: Queue priority</option>
                  <option value="pillar">Sort: Pillar</option>
                  <option value="status">Sort: Pipeline status</option>
                  <option value="archivedAt">Sort: Recently archived</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--color-outline-variant)]">
              <div role="group" aria-label="Filter topics by lifecycle" className="ember-segmented">
                {(
                  [
                    { id: 'active', label: `Active (${activeTopics.length})` },
                    { id: 'archived', label: `Archived (${archivedTopics.length})` },
                    { id: 'all', label: `All (${workspace.topics.length})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={topicLifecycle === opt.id}
                    onClick={() => setTopicLifecycle(opt.id)}
                    className={`ember-segmented-btn ${
                      topicLifecycle === opt.id ? 'ember-segmented-btn-active' : ''
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-on-surface-variant)]">
                <span className="ember-data">
                  Showing <strong className="text-[var(--color-on-surface)]">{filteredTopics.length}</strong>{' '}
                  matching topic{filteredTopics.length === 1 ? '' : 's'}
                </span>
                {hasTopicFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setTopicSearch('');
                      setTopicPillarFilter('all');
                      setTopicStatusFilter('all');
                      setTopicLifecycle('active');
                    }}
                    className="btn btn-ghost btn-sm px-2"
                  >
                    <RotateCcw className="size-3.5" />
                    Reset filters
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Bulk Action Bar */}
          {selectedTopicIds.size > 0 && (
            <div
              role="region"
              aria-label="Bulk topic actions"
              className="rounded-[var(--radius-lg)] border border-[var(--color-primary-strong)]/40 bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm font-medium">
                <span className="ember-data font-semibold">
                  {selectedTopicIds.size} topic{selectedTopicIds.size === 1 ? '' : 's'} selected
                </span>
                {filteredTopics.length > paginatedTopics.length &&
                  selectedTopicIds.size < filteredTopics.length && (
                    <button
                      type="button"
                      onClick={() => setSelectedTopicIds(new Set(filteredTopics.map((t) => t.id)))}
                      className="underline underline-offset-2 cursor-pointer font-semibold"
                    >
                      Select all {filteredTopics.length} matching
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setSelectedTopicIds(new Set())}
                  className="underline underline-offset-2 cursor-pointer opacity-85 hover:opacity-100"
                >
                  Clear selection
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selectedActiveIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleArchiveTopics(selectedActiveIds)}
                    className="btn btn-outline btn-sm"
                  >
                    <Archive className="size-3.5" />
                    Archive ({selectedActiveIds.length})
                  </button>
                )}
                {selectedArchivedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => initiateRestoreTopics(selectedArchivedIds)}
                    className="btn btn-secondary btn-sm"
                  >
                    <ArchiveRestore className="size-3.5" />
                    Restore ({selectedArchivedIds.length})
                  </button>
                )}
                {workspace.pillars.length > 1 && (
                  <button
                    type="button"
                    onClick={() => openMoveTopicsModal([...selectedTopicIds])}
                    className="btn btn-outline btn-sm"
                  >
                    <ArrowRightLeft className="size-3.5" />
                    Move pillar
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => initiateDeleteTopics([...selectedTopicIds])}
                  className="btn btn-destructive btn-sm"
                >
                  <Trash2 className="size-3.5" />
                  Delete ({selectedTopicIds.size})
                </button>
              </div>
            </div>
          )}

          {/* Topics Table */}
          <div className="ember-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="ember-table-head h-10">
                    <th className="py-2 pl-4 pr-2 w-10">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        disabled={paginatedTopics.length === 0}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedTopicIds((prev) => {
                              const next = new Set(prev);
                              for (const t of paginatedTopics) next.add(t.id);
                              return next;
                            });
                          } else {
                            setSelectedTopicIds((prev) => {
                              const next = new Set(prev);
                              for (const t of paginatedTopics) next.delete(t.id);
                              return next;
                            });
                          }
                        }}
                        aria-label="Select all visible topics on this page"
                        className="size-4 cursor-pointer"
                      />
                    </th>
                    <th className="py-2 px-3 w-20">Code</th>
                    <th className="py-2 px-3">Topic &amp; Learning Pearl</th>
                    <th className="py-2 px-3 hidden md:table-cell w-48">Pillar</th>
                    <th className="py-2 px-3 w-28">Status</th>
                    <th className="py-2 pl-3 pr-4 text-right w-44">Actions</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {paginatedTopics.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-12 px-4 text-center text-sm text-[var(--color-on-surface-variant)]"
                      >
                        {topicLifecycle === 'archived'
                          ? 'No archived topics match your filters.'
                          : 'No topics match the current search or filter criteria.'}
                      </td>
                    </tr>
                  ) : (
                    paginatedTopics.map((topic) => {
                      const pillar = pillarMap.get(topic.pillarId);
                      const statusMeta = STATUS_META[topic.status];
                      const isSelected = selectedTopicIds.has(topic.id);
                      const hasRun = Boolean(workspace.runs[topic.id]);
                      const diskFileCount = artifactsByCode[topic.topicCode]?.length ?? 0;
                      const isLastTopic = workspace.topics.length <= 1;

                      return (
                        <tr
                          key={topic.id}
                          className={isSelected ? 'ember-table-row-selected' : 'ember-table-row'}
                        >
                          <td className="py-3 pl-4 pr-2 align-top">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                setSelectedTopicIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(topic.id);
                                  else next.delete(topic.id);
                                  return next;
                                });
                              }}
                              aria-label={`Select Topic #${topic.topicCode}: ${topic.title}`}
                              className="size-4 mt-0.5 cursor-pointer"
                            />
                          </td>
                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <span
                              className={`ember-data font-semibold ${
                                isSelected
                                  ? 'text-[var(--color-on-primary-container)]'
                                  : 'text-[var(--color-primary-strong)]'
                              }`}
                            >
                              #{topic.topicCode}
                            </span>
                            {!topic.archived && (
                              <p
                                className={`text-[11px] ember-data mt-0.5 ${
                                  isSelected ? 'opacity-80' : 'text-[var(--color-on-surface-variant)]'
                                }`}
                              >
                                Queue #{topic.priority}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-3 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[var(--color-on-surface)]">
                                {topic.title}
                              </span>
                              {topic.archived && (
                                <span className="ember-badge ember-badge-warning">Archived</span>
                              )}
                              {topic.isSampleRun && (
                                <span className="ember-badge ember-badge-brand">Sample</span>
                              )}
                              {hasRun && (
                                <span className="ember-badge ember-badge-info">Run saved</span>
                              )}
                              {diskFileCount > 0 && (
                                <span className="ember-badge ember-badge-neutral ember-data">
                                  {diskFileCount} file{diskFileCount === 1 ? '' : 's'}
                                </span>
                              )}
                            </div>
                            <p
                              className={`text-xs mt-0.5 line-clamp-1 ${
                                isSelected ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                              }`}
                            >
                              {topic.learningPearl}
                            </p>
                            <p
                              className={`text-[11px] mt-1 md:hidden ${
                                isSelected ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                              }`}
                            >
                              {pillar ? `P${pillar.code} · ${pillar.name}` : 'Unassigned'}
                              {pillar?.archived ? ' (Archived pillar)' : ''}
                            </p>
                          </td>
                          <td
                            className={`py-3 px-3 align-top hidden md:table-cell text-xs ${
                              isSelected ? 'opacity-90' : 'text-[var(--color-on-surface-variant)]'
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="ember-data font-semibold text-[var(--color-on-surface)]">
                                P{pillar?.code ?? '??'}
                              </span>
                              {pillar?.archived && (
                                <span className="ember-badge ember-badge-warning min-h-[20px] px-1.5 text-[10px]">
                                  Archived
                                </span>
                              )}
                            </div>
                            <span className="line-clamp-1 mt-0.5">{pillar?.name ?? 'Unassigned'}</span>
                          </td>
                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <span className={`ember-badge ${statusMeta.badgeClass}`}>
                              {statusMeta.text}
                            </span>
                            {topic.archived && topic.archivedAt && (
                              <p
                                className={`text-[11px] mt-1 ${
                                  isSelected ? 'opacity-80' : 'text-[var(--color-on-surface-variant)]'
                                }`}
                              >
                                {formatShortDate(topic.archivedAt)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 pl-3 pr-4 align-top text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditTopicModal(topic)}
                                aria-label={`Edit Topic #${topic.topicCode}: ${topic.title}`}
                                title="Edit topic"
                                className="btn-icon btn-icon-sm"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              {topic.archived ? (
                                <button
                                  type="button"
                                  onClick={() => initiateRestoreTopics([topic.id])}
                                  aria-label={`Restore Topic #${topic.topicCode}: ${topic.title}`}
                                  title="Restore topic"
                                  className="btn-icon btn-icon-sm text-[var(--color-success)]"
                                >
                                  <ArchiveRestore className="size-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleArchiveTopics([topic.id])}
                                  aria-label={`Archive Topic #${topic.topicCode}: ${topic.title}`}
                                  title="Archive topic"
                                  className="btn-icon btn-icon-sm"
                                >
                                  <Archive className="size-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isLastTopic}
                                onClick={() => initiateDeleteTopics([topic.id])}
                                aria-label={`Delete Topic #${topic.topicCode}: ${topic.title}`}
                                title={
                                  isLastTopic
                                    ? 'At least one topic must remain in the workspace'
                                    : 'Delete topic permanently'
                                }
                                className="btn-icon btn-icon-sm text-[var(--color-error)] hover:bg-[var(--color-error-container)]"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Table Pagination Footer */}
            {filteredTopics.length > 0 && (
              <div className="px-4 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--color-on-surface-variant)]">
                <div className="flex items-center gap-2">
                  <label htmlFor="topics-page-size" className="text-xs">
                    Rows per page:
                  </label>
                  <select
                    id="topics-page-size"
                    value={String(pageSize)}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                    className="field-select min-h-[32px] py-1 px-2 text-xs w-auto"
                  >
                    <option value="25">25</option>
                    <option value="50">50</option>
                    <option value="100">100</option>
                    <option value="0">All</option>
                  </select>
                </div>

                <div className="flex items-center gap-3">
                  <span className="ember-data">
                    {pageSize <= 0
                      ? `1–${filteredTopics.length} of ${filteredTopics.length}`
                      : `${(safePage - 1) * pageSize + 1}–${Math.min(
                          safePage * pageSize,
                          filteredTopics.length,
                        )} of ${filteredTopics.length}`}
                  </span>
                  {pageSize > 0 && totalPages > 1 && (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        aria-label="Previous page"
                        className="btn-icon btn-icon-sm border border-[var(--color-outline-variant)]"
                      >
                        <ChevronLeft className="size-4" />
                      </button>
                      <span className="ember-data px-1.5">
                        {safePage} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        aria-label="Next page"
                        className="btn-icon btn-icon-sm border border-[var(--color-outline-variant)]"
                      >
                        <ChevronRight className="size-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── MODAL 1: ADD / EDIT PILLAR ────────────────────────────────────── */}
      <ModalShell
        open={Boolean(pillarModal)}
        titleId="pillar-form-modal-title"
        overline={pillarModal?.mode === 'edit' ? 'Edit content pillar' : 'New content pillar'}
        title={pillarModal?.mode === 'edit' ? 'Edit pillar' : 'Add content pillar'}
        onClose={() => setPillarModal(null)}
      >
        <form onSubmit={handleSubmitPillarModal} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="admin-pillar-code" className="field-label">
                Code *
              </label>
              <input
                id="admin-pillar-code"
                type="text"
                required
                maxLength={MAX_PILLAR_CODE_LENGTH}
                value={pillarCode}
                onChange={(e) => setPillarCode(e.target.value)}
                placeholder="e.g. 13"
                className="field-input mt-1 font-mono"
              />
              <p className="field-helper mt-1">Short unique ID (e.g. 13).</p>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="admin-pillar-weight" className="field-label">
                Priority weight
              </label>
              <input
                id="admin-pillar-weight"
                type="number"
                step="0.05"
                min="0.1"
                max="100"
                required
                value={pillarWeight}
                onChange={(e) => setPillarWeight(e.target.value)}
                className="field-input mt-1 ember-data"
              />
              <p className="field-helper mt-1">1.0 baseline; higher values signal stronger audience demand.</p>
            </div>
          </div>

          <div>
            <label htmlFor="admin-pillar-name" className="field-label">
              Pillar name *
            </label>
            <input
              id="admin-pillar-name"
              type="text"
              required
              maxLength={MAX_TITLE_LENGTH}
              value={pillarName}
              onChange={(e) => setPillarName(e.target.value)}
              placeholder="e.g. Student Loans, Grants & Debt Strategy"
              className="field-input mt-1"
            />
          </div>

          {pillarFormError && (
            <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <p>{pillarFormError}</p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPillarModal(null)} className="btn btn-outline">
              Cancel
            </button>
            <button type="submit" className="btn btn-secondary" disabled={reserving}>
              {reserving ? 'Reserving id…' : pillarModal?.mode === 'edit' ? 'Save changes' : 'Create pillar'}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* ── MODAL 2: ARCHIVE PILLAR WITH ACTIVE TOPICS ────────────────────── */}
      <ModalShell
        open={Boolean(archivePillarTarget)}
        titleId="archive-pillar-modal-title"
        descriptionId="archive-pillar-modal-desc"
        overline="Archive pillar"
        title={
          archivePillarTarget
            ? `Archive Pillar ${archivePillarTarget.code} · ${archivePillarTarget.name}`
            : 'Archive pillar'
        }
        onClose={() => setArchivePillarTarget(null)}
      >
        {archivePillarTarget && (() => {
          const stats = pillarStats.get(archivePillarTarget.id);
          const activeCount = stats?.active ?? 0;
          const otherActive = activePillars.filter((p) => p.id !== archivePillarTarget.id);
          return (
            <form onSubmit={confirmArchivePillar} className="space-y-4">
              <p id="archive-pillar-modal-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
                This pillar currently contains{' '}
                <strong className="text-[var(--color-on-surface)] ember-data">{activeCount}</strong> active topic
                {activeCount === 1 ? '' : 's'}
                {stats && stats.published > 0 ? ` (including ${stats.published} published)` : ''}. Choose what should happen to those topics. All scripts, renders, and analytics are preserved.
              </p>

              <fieldset className="space-y-2.5">
                <legend className="field-label text-xs">Active topics in this pillar</legend>
                <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 cursor-pointer">
                  <input
                    type="radio"
                    name="archive-pillar-mode"
                    checked={archivePillarMode === 'archive-topics'}
                    onChange={() => setArchivePillarMode('archive-topics')}
                    className="mt-0.5 size-4"
                  />
                  <span className="text-xs leading-5">
                    <strong className="block text-[var(--color-on-surface)]">
                      Archive pillar and its {activeCount} active topic{activeCount === 1 ? '' : 's'} (Recommended)
                    </strong>
                    Hides the pillar and its topics from Stage 1 until you restore them.
                  </span>
                </label>

                <label
                  className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 ${
                    otherActive.length === 0 ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="radio"
                    name="archive-pillar-mode"
                    disabled={otherActive.length === 0}
                    checked={archivePillarMode === 'reassign-topics'}
                    onChange={() => setArchivePillarMode('reassign-topics')}
                    className="mt-0.5 size-4"
                  />
                  <span className="text-xs leading-5 flex-1">
                    <strong className="block text-[var(--color-on-surface)]">
                      Archive pillar only and move {activeCount} active topic{activeCount === 1 ? '' : 's'} to another pillar
                    </strong>
                    {otherActive.length === 0
                      ? 'No other active pillars are available to receive these topics.'
                      : 'Topics remain active in Stage 1 under the destination pillar.'}
                  </span>
                </label>
              </fieldset>

              {archivePillarMode === 'reassign-topics' && otherActive.length > 0 && (
                <div>
                  <label htmlFor="archive-reassign-pillar" className="field-label text-xs">
                    Destination active pillar
                  </label>
                  <select
                    id="archive-reassign-pillar"
                    value={String(archiveReassignId)}
                    onChange={(e) => setArchiveReassignId(Number(e.target.value))}
                    className="field-select mt-1"
                  >
                    {otherActive.map((p) => (
                      <option key={p.id} value={p.id}>
                        Pillar {p.code} · {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {archivePillarError && (
                <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                  <p>{archivePillarError}</p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setArchivePillarTarget(null)}
                  className="btn btn-outline"
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-secondary">
                  <Archive className="size-4" />
                  Archive pillar
                </button>
              </div>
            </form>
          );
        })()}
      </ModalShell>

      {/* ── MODAL 3: RESTORE PILLAR WITH ARCHIVED TOPICS ──────────────────── */}
      <ModalShell
        open={Boolean(restorePillarTarget)}
        titleId="restore-pillar-modal-title"
        overline="Restore pillar"
        title={
          restorePillarTarget
            ? `Restore Pillar ${restorePillarTarget.code} · ${restorePillarTarget.name}`
            : 'Restore pillar'
        }
        onClose={() => setRestorePillarTarget(null)}
      >
        {restorePillarTarget && (() => {
          const archivedInPillar = pillarStats.get(restorePillarTarget.id)?.archived ?? 0;
          return (
            <form onSubmit={confirmRestorePillar} className="space-y-4">
              <p className="text-sm text-[var(--color-on-surface-variant)] leading-5">
                Restoring makes this pillar active again in Stage 1 and upload forms.
              </p>

              <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restorePillarIncludeTopics}
                  onChange={(e) => setRestorePillarIncludeTopics(e.target.checked)}
                  className="mt-0.5 size-4"
                />
                <span className="text-xs leading-5">
                  <strong className="block text-[var(--color-on-surface)]">
                    Also restore {archivedInPillar} archived topic{archivedInPillar === 1 ? '' : 's'} in this pillar
                  </strong>
                  Each topic keeps its original pipeline status and saved production run.
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRestorePillarTarget(null)}
                  className="btn btn-outline"
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-secondary">
                  <ArchiveRestore className="size-4" />
                  Restore pillar
                </button>
              </div>
            </form>
          );
        })()}
      </ModalShell>

      {/* ── MODAL 4: DELETE PILLAR CONFIRMATION ───────────────────────────── */}
      <ModalShell
        open={Boolean(deletePillarTarget)}
        role="alertdialog"
        destructive
        titleId="delete-pillar-modal-title"
        descriptionId="delete-pillar-modal-desc"
        overline="Permanent deletion"
        title={
          deletePillarTarget
            ? `Delete Pillar ${deletePillarTarget.code}?`
            : 'Delete pillar?'
        }
        onClose={() => setDeletePillarTarget(null)}
      >
        {deletePillarTarget && (() => {
          const stats = pillarStats.get(deletePillarTarget.id) ?? {
            active: 0,
            archived: 0,
            total: 0,
            published: 0,
            withRuns: 0,
            diskFiles: 0,
          };
          const otherPillars = workspace.pillars.filter((p) => p.id !== deletePillarTarget.id);
          const wouldEmptyTopics = workspace.topics.length - stats.total < 1;

          return (
            <form onSubmit={(e) => void confirmDeletePillar(e)} className="space-y-4">
              <p id="delete-pillar-modal-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
                You are permanently deleting{' '}
                <strong className="text-[var(--color-on-surface)]">
                  Pillar {deletePillarTarget.code} · {deletePillarTarget.name}
                </strong>
                . This cannot be undone (consider archiving if you may want it back later).
              </p>

              {stats.total === 0 ? (
                <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 text-xs text-[var(--color-on-surface-variant)]">
                  This pillar has no topics assigned to it.
                </div>
              ) : (
                <>
                  <div className="ember-alert ember-alert-warning py-3 text-xs">
                    <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">
                        This pillar owns {stats.total} topic{stats.total === 1 ? '' : 's'} ({stats.active} active, {stats.archived} archived)
                      </p>
                      {(stats.withRuns > 0 || stats.published > 0 || stats.diskFiles > 0) && (
                        <p className="mt-1">
                          Includes {stats.withRuns} production run{stats.withRuns === 1 ? '' : 's'}, {stats.published} published episode{stats.published === 1 ? '' : 's'}, and {stats.diskFiles} media file{stats.diskFiles === 1 ? '' : 's'} on disk.
                        </p>
                      )}
                    </div>
                  </div>

                  <fieldset className="space-y-2.5">
                    <legend className="field-label text-xs">How should assigned topics be handled?</legend>

                    <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 cursor-pointer">
                      <input
                        type="radio"
                        name="delete-pillar-mode"
                        checked={deletePillarMode === 'reassign-topics'}
                        onChange={() => setDeletePillarMode('reassign-topics')}
                        className="mt-0.5 size-4"
                      />
                      <span className="text-xs leading-5">
                        <strong className="block text-[var(--color-on-surface)]">
                          Reassign all {stats.total} topic{stats.total === 1 ? '' : 's'} to another pillar (Safe)
                        </strong>
                        Keeps every topic, production run, and rendered file intact.
                      </span>
                    </label>

                    <label
                      className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-error)]/40 bg-[var(--color-error-container)]/35 p-3 ${
                        wouldEmptyTopics ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="radio"
                        name="delete-pillar-mode"
                        disabled={wouldEmptyTopics}
                        checked={deletePillarMode === 'delete-topics'}
                        onChange={() => setDeletePillarMode('delete-topics')}
                        className="mt-0.5 size-4"
                      />
                      <span className="text-xs leading-5">
                        <strong className="block text-[var(--color-error)]">
                          Permanently delete this pillar AND all {stats.total} topic{stats.total === 1 ? '' : 's'}
                        </strong>
                        {wouldEmptyTopics
                          ? 'Unavailable because at least one topic must remain in the workspace.'
                          : 'Deletes all assigned topics and their saved Stage 2–5 runs permanently.'}
                      </span>
                    </label>
                  </fieldset>

                  {deletePillarMode === 'reassign-topics' ? (
                    <div>
                      <label htmlFor="delete-reassign-pillar" className="field-label text-xs">
                        Reassign topics to
                      </label>
                      <select
                        id="delete-reassign-pillar"
                        value={String(deleteReassignId)}
                        onChange={(e) => setDeleteReassignId(Number(e.target.value))}
                        className="field-select mt-1"
                      >
                        {otherPillars.map((p) => (
                          <option key={p.id} value={p.id}>
                            Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {stats.diskFiles > 0 && !canDeleteArtifacts && (
                        <p className="text-xs text-[var(--color-on-surface-variant)]">Render files are kept. An admin can delete them.</p>
                      )}
                      {stats.diskFiles > 0 && canDeleteArtifacts && (
                        <label className="flex items-start gap-2.5 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={deletePillarDiskFiles}
                            onChange={(e) => setDeletePillarDiskFiles(e.target.checked)}
                            className="mt-0.5 size-4"
                          />
                          <span>
                            Also permanently delete{' '}
                            <strong className="ember-data">{stats.diskFiles}</strong> saved render/audio file
                            {stats.diskFiles === 1 ? '' : 's'} from disk
                          </span>
                        </label>
                      )}
                      <label className="flex items-start gap-2.5 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={deletePillarConfirmed}
                          onChange={(e) => setDeletePillarConfirmed(e.target.checked)}
                          className="mt-0.5 size-4"
                        />
                        <span className="font-medium text-[var(--color-error)]">
                          I understand this permanently deletes {stats.total} topic{stats.total === 1 ? '' : 's'} and cannot be undone.
                        </span>
                      </label>
                    </div>
                  )}
                </>
              )}

              {deletePillarError && (
                <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                  <p>{deletePillarError}</p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeletePillarTarget(null)}
                  className="btn btn-outline"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    stats.total > 0 &&
                    deletePillarMode === 'delete-topics' &&
                    (!deletePillarConfirmed || wouldEmptyTopics)
                  }
                  className="btn btn-destructive"
                >
                  <Trash2 className="size-4" />
                  {stats.total > 0 && deletePillarMode === 'delete-topics'
                    ? `Delete pillar & ${stats.total} topic${stats.total === 1 ? '' : 's'}`
                    : 'Delete pillar'}
                </button>
              </div>
            </form>
          );
        })()}
      </ModalShell>

      {/* ── MODAL 5: ADD / EDIT TOPIC ─────────────────────────────────────── */}
      <ModalShell
        open={Boolean(topicModal)}
        titleId="topic-form-modal-title"
        overline={
          topicModal?.mode === 'edit'
            ? `Edit Topic #${topicModal.topic.topicCode}`
            : `New Topic · #${nextTopicCodePreview} (estimated)`
        }
        title={topicModal?.mode === 'edit' ? 'Edit topic' : 'Add topic'}
        onClose={() => setTopicModal(null)}
      >
        <form onSubmit={handleSubmitTopicModal} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={topicModal?.mode === 'add' ? 'sm:col-span-2' : ''}>
              <label htmlFor="admin-topic-pillar" className="field-label">
                Content pillar *
              </label>
              <select
                id="admin-topic-pillar"
                value={topicPillarId}
                onChange={(e) => setTopicPillarId(Number(e.target.value))}
                className="field-select mt-1"
              >
                {topicModalPillars.map((p) => (
                  <option key={p.id} value={p.id}>
                    Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                  </option>
                ))}
              </select>
            </div>

            {topicModal?.mode === 'edit' && (
              <div>
                <label htmlFor="admin-topic-status" className="field-label">
                  Pipeline status
                </label>
                <select
                  id="admin-topic-status"
                  value={topicStatus}
                  onChange={(e) => setTopicStatus(e.target.value as TopicStatus)}
                  className="field-select mt-1"
                >
                  {ALL_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {STATUS_META[st].text}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="admin-topic-title" className="field-label">
                Topic title *
              </label>
              <span className="text-[11px] ember-data text-[var(--color-on-surface-variant)]">
                {topicTitle.trim().length}/{MAX_TITLE_LENGTH}
              </span>
            </div>
            <input
              id="admin-topic-title"
              type="text"
              required
              maxLength={MAX_TITLE_LENGTH}
              value={topicTitle}
              onChange={(e) => setTopicTitle(e.target.value)}
              placeholder="e.g. Zero-Fee Index ETF Expense Ratios"
              className="field-input mt-1"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="admin-topic-pearl" className="field-label">
                Core learning pearl *
              </label>
              <span className="text-[11px] ember-data text-[var(--color-on-surface-variant)]">
                {topicPearl.trim().length}/{MAX_PEARL_LENGTH}
              </span>
            </div>
            <textarea
              id="admin-topic-pearl"
              rows={3}
              required
              maxLength={MAX_PEARL_LENGTH}
              value={topicPearl}
              onChange={(e) => setTopicPearl(e.target.value)}
              placeholder="The single counterintuitive insight viewers will immediately share."
              className="field-textarea mt-1"
            />
          </div>

          {topicModal?.mode === 'add' && (
            <div className="space-y-3 pt-1">
              <div>
                <label htmlFor="admin-topic-placement" className="field-label">
                  Queue placement
                </label>
                <select
                  id="admin-topic-placement"
                  value={topicPlacement}
                  onChange={(e) => setTopicPlacement(e.target.value as 'top' | 'bottom')}
                  className="field-select mt-1"
                >
                  <option value="bottom">End of active queue</option>
                  <option value="top">Top of queue (Priority #1)</option>
                </select>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-on-surface)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={addAnotherTopic}
                  onChange={(e) => setAddAnotherTopic(e.target.checked)}
                  className="size-4"
                />
                Keep dialog open to add another topic
              </label>
            </div>
          )}

          {topicFormError && (
            <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <p>{topicFormError}</p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={() => setTopicModal(null)} className="btn btn-outline">
              Cancel
            </button>
            <button type="submit" className="btn btn-secondary" disabled={reserving}>
              {reserving ? 'Reserving id…' : topicModal?.mode === 'edit' ? 'Save topic' : 'Add topic'}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* ── MODAL 6: RESTORE TOPICS WHOSE PARENT PILLAR IS ARCHIVED ──────── */}
      <ModalShell
        open={Boolean(restoreTopicsModal)}
        titleId="restore-topics-modal-title"
        overline="Archived parent pillar"
        title="Restore topics"
        onClose={() => setRestoreTopicsModal(null)}
      >
        {restoreTopicsModal && (
          <form onSubmit={confirmRestoreTopicsModal} className="space-y-4">
            <p className="text-sm text-[var(--color-on-surface-variant)] leading-5">
              {restoreTopicsModal.topicIds.length === 1
                ? 'This topic belongs to an archived pillar:'
                : `${restoreTopicsModal.topicIds.length} selected topics belong to archived pillar(s):`}{' '}
              <strong className="text-[var(--color-on-surface)]">
                {restoreTopicsModal.archivedParents.map((p) => `P${p.code} ${p.name}`).join(', ')}
              </strong>
              .
            </p>

            <fieldset className="space-y-2.5">
              <legend className="field-label text-xs">How should parent pillars be handled?</legend>
              <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 cursor-pointer">
                <input
                  type="radio"
                  name="restore-topics-mode"
                  checked={restoreTopicsMode === 'restore-parents'}
                  onChange={() => setRestoreTopicsMode('restore-parents')}
                  className="mt-0.5 size-4"
                />
                <span className="text-xs leading-5">
                  <strong className="block text-[var(--color-on-surface)]">
                    Restore parent pillar{restoreTopicsModal.archivedParents.length === 1 ? '' : 's'} as well (Recommended)
                  </strong>
                  Makes the pillar active again alongside the restored topic(s).
                </span>
              </label>

              <label
                className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 ${
                  activePillars.length === 0 ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <input
                  type="radio"
                  name="restore-topics-mode"
                  disabled={activePillars.length === 0}
                  checked={restoreTopicsMode === 'reassign'}
                  onChange={() => setRestoreTopicsMode('reassign')}
                  className="mt-0.5 size-4"
                />
                <span className="text-xs leading-5">
                  <strong className="block text-[var(--color-on-surface)]">
                    Move restored topic(s) to an active pillar
                  </strong>
                  Keeps the archived pillar(s) archived.
                </span>
              </label>
            </fieldset>

            {restoreTopicsMode === 'reassign' && activePillars.length > 0 && (
              <div>
                <label htmlFor="restore-topics-pillar" className="field-label text-xs">
                  Destination active pillar
                </label>
                <select
                  id="restore-topics-pillar"
                  value={String(restoreTopicsTargetPillarId)}
                  onChange={(e) => setRestoreTopicsTargetPillarId(Number(e.target.value))}
                  className="field-select mt-1"
                >
                  {activePillars.map((p) => (
                    <option key={p.id} value={p.id}>
                      Pillar {p.code} · {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {restoreTopicsError && (
              <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <p>{restoreTopicsError}</p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRestoreTopicsModal(null)}
                className="btn btn-outline"
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-secondary">
                <ArchiveRestore className="size-4" />
                Restore
              </button>
            </div>
          </form>
        )}
      </ModalShell>

      {/* ── MODAL 7: BULK MOVE TOPICS TO PILLAR ───────────────────────────── */}
      <ModalShell
        open={Boolean(moveTopicsModalIds)}
        titleId="move-topics-modal-title"
        overline="Reorganize taxonomy"
        title={`Move ${moveTopicsModalIds?.length ?? 0} topic${moveTopicsModalIds?.length === 1 ? '' : 's'}`}
        onClose={() => setMoveTopicsModalIds(null)}
      >
        <form onSubmit={confirmMoveTopicsModal} className="space-y-4">
          <div>
            <label htmlFor="bulk-move-pillar" className="field-label">
              Destination pillar
            </label>
            <select
              id="bulk-move-pillar"
              value={String(moveTargetPillarId)}
              onChange={(e) => setMoveTargetPillarId(Number(e.target.value))}
              className="field-select mt-1"
            >
              {workspace.pillars.map((p) => (
                <option key={p.id} value={p.id}>
                  Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                </option>
              ))}
            </select>
          </div>

          {moveTopicsError && (
            <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <p>{moveTopicsError}</p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setMoveTopicsModalIds(null)}
              className="btn btn-outline"
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-secondary">
              <ArrowRightLeft className="size-4" />
              Move topics
            </button>
          </div>
        </form>
      </ModalShell>

      {/* ── MODAL 8: DELETE TOPIC(S) CONFIRMATION ─────────────────────────── */}
      <ModalShell
        open={Boolean(deleteTopicsImpact)}
        role="alertdialog"
        destructive
        titleId="delete-topics-modal-title"
        descriptionId="delete-topics-modal-desc"
        overline="Permanent deletion"
        title={
          deleteTopicsImpact && deleteTopicsImpact.items.length === 1
            ? `Delete Topic #${deleteTopicsImpact.items[0].topicCode}?`
            : `Delete ${deleteTopicsImpact?.items.length ?? 0} topics?`
        }
        onClose={() => setDeleteTopicsModalIds(null)}
      >
        {deleteTopicsImpact && (
          <form onSubmit={(e) => void confirmDeleteTopics(e)} className="space-y-4">
            <p id="delete-topics-modal-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
              {deleteTopicsImpact.items.length === 1 ? (
                <>
                  Permanently delete{' '}
                  <strong className="text-[var(--color-on-surface)]">
                    #{deleteTopicsImpact.items[0].topicCode} · {deleteTopicsImpact.items[0].title}
                  </strong>
                  ? This removes the topic and any attached Stage 2–5 production run permanently.
                </>
              ) : (
                <>
                  Permanently delete{' '}
                  <strong className="text-[var(--color-on-surface)] ember-data">
                    {deleteTopicsImpact.items.length} topics
                  </strong>
                  ? Consider archiving instead if you might want to restore them later.
                </>
              )}
            </p>

            {deleteTopicsImpact.items.length > 1 && (
              <ul className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 space-y-1 text-xs max-h-36 overflow-y-auto">
                {deleteTopicsImpact.items.slice(0, 8).map((t) => (
                  <li key={t.id} className="truncate text-[var(--color-on-surface)]">
                    <span className="ember-data font-semibold text-[var(--color-primary-strong)] mr-1.5">
                      #{t.topicCode}
                    </span>
                    {t.title}
                  </li>
                ))}
                {deleteTopicsImpact.items.length > 8 && (
                  <li className="text-[var(--color-on-surface-variant)] italic">
                    …and {deleteTopicsImpact.items.length - 8} more topic
                    {deleteTopicsImpact.items.length - 8 === 1 ? '' : 's'}
                  </li>
                )}
              </ul>
            )}

            {(deleteTopicsImpact.runsAffected > 0 ||
              deleteTopicsImpact.publishedAffected > 0 ||
              deleteTopicsImpact.diskFiles > 0) && (
              <div className="ember-alert ember-alert-warning py-3 text-xs">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Production data affected</p>
                  <p className="mt-1">
                    {deleteTopicsImpact.runsAffected} saved production run
                    {deleteTopicsImpact.runsAffected === 1 ? '' : 's'}
                    {deleteTopicsImpact.publishedAffected > 0
                      ? ` · ${deleteTopicsImpact.publishedAffected} published episode${deleteTopicsImpact.publishedAffected === 1 ? '' : 's'}`
                      : ''}
                    {deleteTopicsImpact.diskFiles > 0
                      ? ` · ${deleteTopicsImpact.diskFiles} saved media file${deleteTopicsImpact.diskFiles === 1 ? '' : 's'} on disk`
                      : ''}
                    .
                  </p>
                </div>
              </div>
            )}

            {deleteTopicsImpact.diskFiles > 0 && !deleteTopicsImpact.wouldEmptyWorkspace && !canDeleteArtifacts && (
              <p className="text-xs text-[var(--color-on-surface-variant)]">Render files are kept. An admin can delete them.</p>
            )}
            {deleteTopicsImpact.diskFiles > 0 && !deleteTopicsImpact.wouldEmptyWorkspace && canDeleteArtifacts && (
              <label className="flex items-start gap-2.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteTopicsDiskFiles}
                  onChange={(e) => setDeleteTopicsDiskFiles(e.target.checked)}
                  className="mt-0.5 size-4"
                />
                <span>
                  Also permanently delete{' '}
                  <strong className="ember-data">{deleteTopicsImpact.diskFiles}</strong> saved render &amp; audio file
                  {deleteTopicsImpact.diskFiles === 1 ? '' : 's'} from disk
                </span>
              </label>
            )}

            {deleteTopicsImpact.wouldEmptyWorkspace && (
              <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <p>
                  At least one topic must remain in the workspace. Deselect at least one topic, or add a new topic first.
                </p>
              </div>
            )}

            {deleteTopicsError && (
              <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <p>{deleteTopicsError}</p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTopicsModalIds(null)}
                className="btn btn-outline"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deleteTopicsImpact.wouldEmptyWorkspace}
                className="btn btn-destructive"
              >
                <Trash2 className="size-4" />
                Delete permanently
              </button>
            </div>
          </form>
        )}
      </ModalShell>
    </div>
  );
}
