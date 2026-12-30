import { briefSummary } from '../campaign/direction';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, ArrowUp, Calendar, Plus, Search, ArrowRight, Trash2, Upload, X } from 'lucide-react';
import { STAGE_PAGE, StageActionBar } from './StageActionBar';
import type { TextProviderId } from '../types/admin';
import type { PublicationScheduleSlot } from '../types/calendar';
import type { ContentPillar, ProductionRun, TopicItem, TopicStatus } from '../types/pipeline';
import type { CommitTopicImportResponse } from '../types/topicImport';
import { useFocusTrap } from '../utils/useFocusTrap';
import { toErrorNotice } from '../utils/apiError';
import { MAX_TITLE_LENGTH, MAX_PEARL_LENGTH } from '../utils/taxonomy';
import { pushToast } from '../utils/toast';
import { DataTable } from './aicanvas/andromeda/components/DataTable';
import { ImportTopicsModal } from './ImportTopicsModal';

interface Stage1TopicListProps {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  activeTopicId: number;
  onSelectTopic: (topicId: number, goToStage2?: boolean) => void;
  onPromoteTopic: (topicId: number) => void;
  onAddTopic: (input: { pillarId: number; title: string; learningPearl: string }) => Promise<string | null>;
  onPullNextQueued: () => void;
  onOpenTaxonomyAdmin?: () => void;
  parserProvider?: TextProviderId;
  onTopicsImported?: (result: CommitTopicImportResponse) => void | Promise<void>;
  onOpenAdminRouting?: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
  scheduleByTopic?: Record<number, PublicationScheduleSlot>;
  onScheduleTopic?: (topicId: number, slot?: PublicationScheduleSlot) => void;
}

const STATUS_META: Record<TopicStatus, { text: string; badgeClass: string }> = {
  queued: { text: 'Queued', badgeClass: 'ember-badge-neutral' },
  scripting: { text: 'Scripting', badgeClass: 'ember-badge-warning' },
  storyboard: { text: 'Storyboard', badgeClass: 'ember-badge-info' },
  producing: { text: 'Producing', badgeClass: 'ember-badge-brand' },
  published: { text: 'Published', badgeClass: 'ember-badge-success' },
};

export function Stage1TopicList({
  topics,
  pillars,
  runs,
  activeTopicId,
  onSelectTopic,
  onPromoteTopic,
  onAddTopic,
  onPullNextQueued,
  onOpenTaxonomyAdmin,
  parserProvider,
  onTopicsImported,
  onOpenAdminRouting,
  onDeleteTopic,
  scheduleByTopic,
  onScheduleTopic,
}: Stage1TopicListProps) {
  const activeTopics = useMemo(() => topics.filter((t) => !t.archived), [topics]);
  const archivedTopicsCount = topics.length - activeTopics.length;
  const activePillars = useMemo(() => pillars.filter((p) => !p.archived), [pillars]);
  const archivedPillarsCount = pillars.length - activePillars.length;
  const selectablePillars = activePillars.length > 0 ? activePillars : pillars;

  const [selectedPillarId, setSelectedPillarId] = useState<number | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<TopicStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);

  const [newPillarId, setNewPillarId] = useState<number>(selectablePillars[0]?.id ?? 1);
  const [newTitle, setNewTitle] = useState('');
  const [newPearl, setNewPearl] = useState('');
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (selectablePillars.length > 0 && !selectablePillars.some((p) => p.id === newPillarId)) {
      setNewPillarId(selectablePillars[0].id);
    }
  }, [selectablePillars, newPillarId]);

  useEffect(() => {
    if (
      selectedPillarId !== 'all' &&
      !pillars.some((p) => p.id === selectedPillarId && (!p.archived || activeTopics.some((t) => t.pillarId === p.id)))
    ) {
      setSelectedPillarId('all');
    }
  }, [pillars, activeTopics, selectedPillarId]);

  const addModalRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const addButtonRef = useRef<HTMLButtonElement>(null);

  const closeModal = () => {
    if (adding) return;
    setShowAddModal(false);
    setFormError('');
    // Explicit restore: the opener can re-render after a successful add, so the trap's own restore may miss it.
    requestAnimationFrame(() => addButtonRef.current?.focus());
  };

  useFocusTrap({
    active: showAddModal,
    containerRef: addModalRef,
    onEscape: closeModal,
    initialFocusRef: titleInputRef,
  });

  const pillarMap = useMemo(
    () => new Map(pillars.map((p) => [p.id, p])),
    [pillars],
  );

  // Visible pillars: all active pillars, plus any archived pillar that still holds an active topic
  const visiblePillars = useMemo(
    () =>
      pillars.filter(
        (p) => !p.archived || activeTopics.some((t) => t.pillarId === p.id),
      ),
    [pillars, activeTopics],
  );

  const sortedTopics = useMemo(
    () => [...activeTopics].sort((a, b) => a.priority - b.priority),
    [activeTopics],
  );

  const nextQueued = useMemo(
    () => sortedTopics.find((t) => t.status === 'queued'),
    [sortedTopics],
  );

  const filteredTopics = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedTopics.filter((t) => {
      if (selectedPillarId !== 'all' && t.pillarId !== selectedPillarId) return false;
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (q) {
        const hay = `${t.topicCode} ${t.title} ${t.learningPearl}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sortedTopics, selectedPillarId, statusFilter, searchQuery]);

  // Coverage stats per visible pillar and overall totals for the Pillar Coverage strip
  const { pillarCoverage, coverageTotals } = useMemo(() => {
    let total = 0;
    let published = 0;
    let inProgress = 0;
    let queued = 0;

    const byPillar = new Map<number, { total: number; published: number; inProgress: number; queued: number }>();
    for (const pillar of visiblePillars) {
      byPillar.set(pillar.id, { total: 0, published: 0, inProgress: 0, queued: 0 });
    }

    for (const topic of activeTopics) {
      const isPublished = topic.status === 'published';
      const isInProgress = !isPublished && (topic.status !== 'queued' || Boolean(runs[topic.id]?.stage2));
      total += 1;
      if (isPublished) published += 1;
      else if (isInProgress) inProgress += 1;
      else queued += 1;

      const bucket = byPillar.get(topic.pillarId);
      if (bucket) {
        bucket.total += 1;
        if (isPublished) bucket.published += 1;
        else if (isInProgress) bucket.inProgress += 1;
        else bucket.queued += 1;
      }
    }

    return {
      pillarCoverage: visiblePillars.map((pillar) => ({
        pillar,
        ...(byPillar.get(pillar.id) ?? { total: 0, published: 0, inProgress: 0, queued: 0 }),
      })),
      coverageTotals: { total, published, inProgress, queued },
    };
  }, [visiblePillars, activeTopics, runs]);

  const hasActiveFilters =
    selectedPillarId !== 'all' || statusFilter !== 'all' || searchQuery.trim().length > 0;

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adding) return;
    if (!newTitle.trim() || !newPearl.trim()) {
      setFormError('Give the brief a title and a main message.');
      return;
    }
    setAdding(true);
    try {
      const error = await onAddTopic({ pillarId: newPillarId, title: newTitle.trim(), learningPearl: newPearl.trim() });
      if (error) { setFormError(error); return; }
    } catch (err) {
      setFormError(toErrorNotice(err, 'Could not add this brief. Try again.').message);
      return;
    } finally {
      setAdding(false);
    }
    setNewTitle('');
    setNewPearl('');
    setFormError('');
    pushToast('Added topic to top of production queue.', 'success');
    closeModal();
  };

  return (
    <div className={STAGE_PAGE}>
      {/* Page Header + Single Primary Trigger */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 1 · Pipeline trigger
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Topic Production Queue
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            {activePillars.length} active content {activePillars.length === 1 ? 'pillar' : 'pillars'} in your topic library. Select a topic to open its script, storyboard, render and publishing options.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onTopicsImported && (
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              className="btn btn-outline"
            >
              <Upload className="size-4" />
              Import topics
            </button>
          )}
          <button
            type="button"
            ref={addButtonRef}
            onClick={() => setShowAddModal(true)}
            className="btn btn-outline"
          >
            <Plus className="size-4" />
            Add topic
          </button>
        </div>
      </div>

      {(archivedTopicsCount > 0 || archivedPillarsCount > 0) && (
        <div role="status" className="ember-alert ember-alert-info items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Archive className="size-4 shrink-0" />
            <p className="text-xs sm:text-sm">
              Hidden from active queue:{' '}
              <span className="ember-data font-semibold">{archivedPillarsCount}</span> archived{' '}
              {archivedPillarsCount === 1 ? 'pillar' : 'pillars'} and{' '}
              <span className="ember-data font-semibold">{archivedTopicsCount}</span> archived{' '}
              {archivedTopicsCount === 1 ? 'topic' : 'topics'}.
            </p>
          </div>
          {onOpenTaxonomyAdmin && (
            <button
              type="button"
              onClick={onOpenTaxonomyAdmin}
              className="btn btn-outline btn-sm shrink-0"
            >
              Manage in Admin
            </button>
          )}
        </div>
      )}

      {/* Lightweight Pillar Coverage & Filter Strip */}
      <section aria-label="Pillar coverage and filter" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">
              Pillar coverage
            </span>
            <span className="text-xs text-[var(--color-on-surface-variant)] ember-data">
              <span className="inline-flex items-center gap-1 mr-2.5">
                <span className="w-2 h-2 rounded-full bg-[var(--color-success)]" aria-hidden="true" />
                {coverageTotals.published} published
              </span>
              <span className="inline-flex items-center gap-1 mr-2.5">
                <span className="w-2 h-2 rounded-full bg-[var(--color-tertiary)]" aria-hidden="true" />
                {coverageTotals.inProgress} in progress
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-[var(--color-outline-variant)]" aria-hidden="true" />
                {coverageTotals.queued} queued
              </span>
            </span>
          </div>
          {selectedPillarId !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedPillarId('all')}
              className="text-xs font-medium text-[var(--color-primary-strong)] hover:underline cursor-pointer"
            >
              Show all pillars
            </button>
          )}
        </div>

        {pillarCoverage.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-3 py-2 text-xs text-[var(--color-on-surface-variant)]">
            <span>No active pillars to display. Restore or create a pillar in Admin → Pillars and Topics.</span>
            {onOpenTaxonomyAdmin && (
              <button
                type="button"
                onClick={onOpenTaxonomyAdmin}
                className="btn btn-outline btn-sm shrink-0"
              >
                Open Pillars and Topics
              </button>
            )}
          </div>
        ) : (
          <div
            role="group"
            id="queue-pillars"
            aria-label="Filter by content pillar"
            className={`studio-filters flex flex-wrap items-center gap-2.5`}
          >
            {(() => {
              const isAll = selectedPillarId === 'all';
              const pubPct = coverageTotals.total > 0 ? (coverageTotals.published / coverageTotals.total) * 100 : 0;
              const progPct = coverageTotals.total > 0 ? (coverageTotals.inProgress / coverageTotals.total) * 100 : 0;
              return (
                <button
                  type="button"
                  onClick={() => setSelectedPillarId('all')}
                  aria-pressed={isAll}
                  title={`All ${pillarCoverage.length} pillars — ${coverageTotals.published} published, ${coverageTotals.inProgress} in progress, ${coverageTotals.queued} queued (${coverageTotals.total} total)`}
                  className={`relative overflow-hidden inline-flex items-center gap-2 min-h-[32px] px-2.5 pt-1 pb-1.5 rounded-[var(--radius-md)] border text-xs transition-colors cursor-pointer ${
                    isAll
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary-strong)]/50 font-semibold'
                      : 'bg-[var(--color-surface)] text-[var(--color-on-surface)] border-[var(--color-outline-variant)] hover:border-[var(--color-outline)] hover:bg-[var(--color-surface-container-low)]'
                  }`}
                >
                  <span>All</span>
                  <span
                    className={`ember-data text-[11px] tabular-nums ${
                      isAll ? 'text-current' : 'text-[var(--color-on-surface-variant)]'
                    }`}
                  >
                    {coverageTotals.published}/{coverageTotals.total}
                  </span>
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--color-surface-container-high)] flex"
                  >
                    {pubPct > 0 && (
                      <span
                        className="h-full bg-[var(--color-success)]"
                        style={{ width: `${pubPct}%` }}
                      />
                    )}
                    {progPct > 0 && (
                      <span
                        className="h-full bg-[var(--color-tertiary)]"
                        style={{ width: `${progPct}%` }}
                      />
                    )}
                  </span>
                </button>
              );
            })()}

            {pillarCoverage.map(({ pillar, total, published, inProgress, queued }) => {
              const isSelected = selectedPillarId === pillar.id;
              const pubPct = total > 0 ? (published / total) * 100 : 0;
              const progPct = total > 0 ? (inProgress / total) * 100 : 0;
              return (
                <button
                  key={pillar.id}
                  type="button"
                  onClick={() =>
                    setSelectedPillarId(isSelected ? 'all' : pillar.id)
                  }
                  aria-pressed={isSelected}
                  title={`Pillar ${pillar.code} · ${pillar.name}${pillar.archived ? ' (Archived)' : ''} — ${published} published, ${inProgress} in progress, ${queued} queued (${total} total)`}
                  className={`relative overflow-hidden inline-flex items-center gap-1.5 min-h-[32px] px-2.5 pt-1 pb-1.5 rounded-[var(--radius-md)] border text-xs transition-colors cursor-pointer max-w-[230px] ${
                    isSelected
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary-strong)]/50'
                      : 'bg-[var(--color-surface)] text-[var(--color-on-surface)] border-[var(--color-outline-variant)] hover:border-[var(--color-outline)] hover:bg-[var(--color-surface-container-low)]'
                  }`}
                >
                  <span
                    className={`ember-data font-semibold shrink-0 ${
                      isSelected ? '' : 'text-[var(--color-primary-strong)]'
                    }`}
                  >
                    P{pillar.code}
                  </span>
                  <span className="truncate font-medium">
                    {pillar.name}
                  </span>
                  <span
                    className={`ember-data text-[11px] tabular-nums shrink-0 ${
                      isSelected ? 'text-current' : 'text-[var(--color-on-surface-variant)]'
                    }`}
                  >
                    {published}/{total}
                  </span>
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--color-surface-container-high)] flex"
                  >
                    {pubPct > 0 && (
                      <span
                        className="h-full bg-[var(--color-success)]"
                        style={{ width: `${pubPct}%` }}
                      />
                    )}
                    {progPct > 0 && (
                      <span
                        className="h-full bg-[var(--color-tertiary)]"
                        style={{ width: `${progPct}%` }}
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Filters Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="relative w-full sm:w-80">
            <Search className="size-4 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search titles or briefs…"
              aria-label="Search topics"
              className="field-input pl-9"
            />
          </div>

          {hasActiveFilters && (
            <div className="flex items-center gap-2 text-xs text-[var(--color-on-surface-variant)]">
              <span className="ember-data">
                {filteredTopics.length} of {activeTopics.length}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedPillarId('all');
                  setStatusFilter('all');
                  setSearchQuery('');
                }}
                className="font-medium text-[var(--color-primary-strong)] hover:underline cursor-pointer"
              >
                Reset
              </button>
            </div>
          )}
        </div>

        {/* Status Segmented Control */}
        <div
          role="group"
          aria-label="Filter by topic status"
          className="ember-segmented self-start max-w-full overflow-x-auto"
        >
          {(['all', 'queued', 'scripting', 'storyboard', 'producing', 'published'] as const).map(
            (st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                aria-pressed={statusFilter === st}
                className={`ember-segmented-btn ${
                  statusFilter === st ? 'ember-segmented-btn-active' : ''
                }`}
              >
                {st === 'all' ? 'All' : STATUS_META[st].text}
              </button>
            ),
          )}
        </div>
      </div>

      {/* High-Density Responsive Queue Table (MIT Andromeda DataTable bridged to Emberline) */}
      <div className="ember-card overflow-hidden">
        {activeTopics.length === 0 ? (
          <div className="py-12 px-6 text-center space-y-3">
            <p className="text-sm text-[var(--color-on-surface-variant)]">
              {topics.length ? 'All topics are archived. Add a new brief to start a video.' : 'Your queue is empty. Choose Add topic to write a brief, or Import topics to load a list.'}
            </p>
            {topics.length > 0 && onOpenTaxonomyAdmin && (
              <button
                type="button"
                onClick={onOpenTaxonomyAdmin}
                className="btn btn-secondary btn-sm"
              >
                Open Pillars and Topics
              </button>
            )}
          </div>
        ) : filteredTopics.length === 0 ? (
          <div className="py-12 px-6 text-center text-sm text-[var(--color-on-surface-variant)]">
            No topics match the current search or filter criteria.
          </div>
        ) : (() => {
          const topicById = new Map(filteredTopics.map((t) => [t.id, t]));
          return (
            <DataTable
              tableLayout="auto"
              rows={filteredTopics.map((topic) => {
                const pillar = pillarMap.get(topic.pillarId);
                return {
                  id: topic.id,
                  priority: String(topic.priority),
                  topicCode: topic.topicCode,
                  title: topic.title,
                  pillar: pillar ? `P${pillar.code} · ${pillar.name}` : '—',
                  status: STATUS_META[topic.status].text,
                };
              })}
              getRowKey={(row) => Number(row.id)}
              selectedRowKey={activeTopicId}
              onRowClick={(row) => {
                const id = Number(row.id);
                if (topicById.has(id)) onSelectTopic(id, false);
              }}
              columns={[
                {
                  key: 'priority',
                  header: 'Queue',
                  fitContent: true,
                  align: 'right',
                  hideBelow: 'md',
                  fold: 'meta',
                  infoValue: (row) => `#${row.priority}`,
                },
                {
                  key: 'topicCode',
                  header: 'ID',
                  fitContent: true,
                  color: 'var(--color-primary-strong)',
                  hideBelow: 'md',
                  fold: 'meta',
                },
                {
                  key: 'title',
                  header: 'Topic & brief',
                  primary: true,
                  minWidth: 160,
                  color: 'var(--color-on-surface)',
                  render: (row) => {
                    const topic = topicById.get(Number(row.id));
                    if (!topic) return row.title;
                    const isActive = topic.id === activeTopicId;
                    return (
                      <div className="min-w-0 pr-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectTopic(topic.id, false);
                            }}
                            className="font-semibold text-left text-[var(--color-on-surface)] hover:underline underline-offset-2 cursor-pointer"
                          >
                            {topic.title}
                          </button>
                          {topic.isSampleRun && (
                            <span
                              className={`ember-badge min-h-[20px] px-1.5 text-[11px] ${
                                isActive
                                  ? 'bg-[var(--color-surface)] text-[var(--color-primary-strong)] border border-[var(--color-outline-variant)]'
                                  : 'ember-badge-brand'
                              }`}
                            >
                              Sample run
                            </span>
                          )}
                          {topic.bumpedReason && (
                            <span
                              title={topic.bumpedReason}
                              className="ember-badge ember-badge-warning min-h-[20px] px-1.5 text-[11px]"
                            >
                              Telemetry bumped
                            </span>
                          )}
                        </div>
                        <p
                          title={briefSummary(topic)}
                          className={`text-xs mt-0.5 leading-4 whitespace-normal text-[var(--color-on-surface-variant)] ${
                            isActive ? '' : 'line-clamp-2'
                          }`}
                        >
                          {briefSummary(topic)}
                        </p>
                        {topic.bumpedReason && (
                          <p className="text-[11px] mt-0.5 leading-4 whitespace-normal text-[var(--color-on-warning-container)]">
                            {topic.bumpedReason}
                          </p>
                        )}
                      </div>
                    );
                  },
                },
                {
                  key: 'pillar',
                  header: 'Pillar',
                  width: 220,
                  maxWidth: 260,
                  hideBelow: 'md',
                  fold: 'meta',
                  infoValue: (row) => {
                    const topic = topicById.get(Number(row.id));
                    const pillar = topic ? pillarMap.get(topic.pillarId) : undefined;
                    return pillar ? `P${pillar.code}` : '—';
                  },
                  render: (row) => {
                    const topic = topicById.get(Number(row.id));
                    const pillar = topic ? pillarMap.get(topic.pillarId) : undefined;
                    if (!pillar) return '—';
                    return (
                      <div className="min-w-0 text-xs text-[var(--color-on-surface-variant)] truncate">
                        <span className="ember-data font-semibold mr-1.5">P{pillar.code}</span>
                        <span>{pillar.name}</span>
                      </div>
                    );
                  },
                },
                {
                  key: 'status',
                  header: 'Status',
                  fitContent: true,
                  hideBelow: 'md',
                  fold: 'meta',
                  render: (row) => {
                    const topic = topicById.get(Number(row.id));
                    const meta = topic ? STATUS_META[topic.status] : STATUS_META.queued;
                    return <span className={`ember-badge ${meta.badgeClass}`}>{meta.text}</span>;
                  },
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  fitContent: true,
                  align: 'right',
                  render: (row) => {
                    const topic = topicById.get(Number(row.id));
                    if (!topic) return null;
                    return (
                      <div
                        className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {topic.priority > 1 && topic.status === 'queued' && (
                          <button
                            type="button"
                            onClick={() => onPromoteTopic(topic.id)}
                            aria-label={`Promote Topic ${topic.topicCode} to top of queue`}
                            title="Bump to top of queue"
                            className="btn-icon btn-icon-sm shrink-0"
                          >
                            <ArrowUp className="size-4" />
                          </button>
                        )}
                        {onScheduleTopic && (() => {
                          const slot = scheduleByTopic?.[topic.id];
                          return (
                            <button
                              type="button"
                              onClick={() => onScheduleTopic(topic.id, slot)}
                              aria-label={
                                slot
                                  ? `Scheduled ${new Date(slot.estimatedPublishAt).toLocaleString()}`
                                  : `Schedule Topic #${topic.topicCode}`
                              }
                              title={slot ? `Scheduled ${new Date(slot.estimatedPublishAt).toLocaleString()}` : 'Schedule publication'}
                              className={`btn btn-outline btn-sm px-2 text-xs shrink-0 ${slot ? 'border-[var(--color-primary-strong)]/40 text-[var(--color-primary-strong)]' : ''}`}
                            >
                              <Calendar className="size-3.5" />
                              <span className="inline">
                                {slot
                                  ? new Date(slot.estimatedPublishAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                                  : 'Schedule'}
                              </span>
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => onSelectTopic(topic.id, true)}
                          aria-label={`Open Topic #${topic.topicCode}`}
                          className="btn btn-outline btn-sm px-2.5 shrink-0"
                        >
                          Open
                        </button>
                        {onDeleteTopic && (
                          <button
                            type="button"
                            onClick={() => onDeleteTopic(topic)}
                            aria-label={`Delete Topic #${topic.topicCode}`}
                            title="Delete topic"
                            className="btn-icon btn-icon-sm shrink-0 text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35"
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  },
                },
              ]}
            />
          );
        })()}
      </div>

      {/* Stage 1 Bottom Next-Action Footer */}
      {(() => {
        const active = activeTopics.find((t) => t.id === activeTopicId) ?? activeTopics[0];
        if (!active && !nextQueued) return null;
        const finished = active?.status === 'published';
        // Carrying on with the selected topic comes first, unless it is already done.
        const nextIsMain = nextQueued != null && nextQueued.id !== active?.id && (!active || finished);
        return (
          <StageActionBar
            testId="stage1-next-bar"
            tone="todo"
            status={active
              ? <>Selected: <span className="ember-data font-semibold">#{active.topicCode}</span> {active.title}{finished ? ' (published)' : ''}</>
              : 'Select a topic to start.'}
          >
            {active && (
              <button type="button" onClick={() => onSelectTopic(active.id, true)} className={nextIsMain ? 'btn btn-outline' : 'btn btn-primary'}>
                Open #{active.topicCode}
                {!nextIsMain && <ArrowRight className="size-4" aria-hidden="true" />}
              </button>
            )}
            {nextQueued && nextQueued.id !== active?.id && (
              <button type="button" onClick={onPullNextQueued} className={nextIsMain ? 'btn btn-primary' : 'btn btn-outline'}>
                Start next topic (#{nextQueued.topicCode})
                {nextIsMain && <ArrowRight className="size-4" aria-hidden="true" />}
              </button>
            )}
          </StageActionBar>
        );
      })()}

      {/* Add Custom Topic Modal */}
      {showAddModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-topic-title"
          className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeModal();
          }}
        >
          <div ref={addModalRef} className="ember-modal w-full max-w-[480px]">
            <div className="flex items-center justify-between gap-3 mb-4">
              <h2
                id="add-topic-title"
                className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
              >
                Add topic to queue
              </h2>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close Add topic"
                title="Close modal"
                className="btn-icon btn-icon-sm"
              >
                <X className="size-4" />
              </button>
            </div>

            <form onSubmit={handleCreateTopic} className="space-y-4">
              <div>
                <label htmlFor="new-topic-pillar" className="field-label">
                  Content pillar
                </label>
                <select
                  id="new-topic-pillar"
                  value={newPillarId}
                  onChange={(e) => setNewPillarId(Number(e.target.value))}
                  className="field-select mt-1"
                >
                  {selectablePillars.map((p) => (
                    <option key={p.id} value={p.id}>
                      Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="new-topic-title" className="field-label">
                  Topic title *
                </label>
                <input
                  ref={titleInputRef}
                  id="new-topic-title"
                  type="text"
                  aria-required="true"
                  aria-invalid={Boolean(formError && !newTitle.trim())}
                  maxLength={MAX_TITLE_LENGTH}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. New collection launch"
                  className="field-input mt-1"
                />
              </div>

              <div>
                <label htmlFor="new-topic-pearl" className="field-label">
                  Main message *
                </label>
                <textarea
                  id="new-topic-pearl"
                  rows={3}
                  aria-required="true"
                  aria-invalid={Boolean(formError && !newPearl.trim())}
                  maxLength={MAX_PEARL_LENGTH}
                  value={newPearl}
                  onChange={(e) => setNewPearl(e.target.value)}
                  placeholder="What are you offering, who is it for, and what should they do next?"
                  className="field-textarea mt-1"
                />
              </div>

              {formError && (
                <div role="alert" className="ember-alert ember-alert-error py-3 text-xs">
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                  <p>{formError}</p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="btn btn-outline"
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={adding}>
                  {adding ? 'Adding…' : 'Add to top of queue'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {onTopicsImported && (
        <ImportTopicsModal
          open={showImportModal}
          parserProvider={parserProvider}
          onClose={() => setShowImportModal(false)}
          onImported={onTopicsImported}
          onOpenAdminRouting={onOpenAdminRouting}
        />
      )}
    </div>
  );
}
