import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, ArrowUp, Calendar, Plus, Search, ArrowRight, Trash2, Upload, X } from 'lucide-react';
import type { TextProviderId } from '../types/admin';
import type { PublicationScheduleSlot } from '../types/calendar';
import type { ContentPillar, ProductionRun, TopicItem, TopicStatus } from '../types/pipeline';
import type { CommitTopicImportResponse } from '../types/topicImport';
import { useFocusTrap } from '../utils/useFocusTrap';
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
  onAddTopic: (input: { pillarId: number; title: string; learningPearl: string }) => void;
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

  const closeModal = () => {
    setShowAddModal(false);
    setFormError('');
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

  // One row per visible pillar, sorted by ID; past 12 topics the grid wraps onto more lines
  const matrixRows = useMemo(() => {
    return visiblePillars.map((pillar) => ({
      pillar,
      cells: activeTopics
        .filter((t) => t.pillarId === pillar.id)
        .sort((a, b) => a.id - b.id),
    }));
  }, [visiblePillars, activeTopics]);

  const handleCreateTopic = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newPearl.trim()) {
      setFormError('Both a topic title and a learning pearl are required.');
      return;
    }
    onAddTopic({
      pillarId: newPillarId,
      title: newTitle.trim(),
      learningPearl: newPearl.trim(),
    });
    setNewTitle('');
    setNewPearl('');
    setFormError('');
    pushToast('Added topic to top of production queue.', 'success');
    closeModal();
  };

  return (
    <div className="space-y-8">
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
            {activePillars.length} active content {activePillars.length === 1 ? 'pillar' : 'pillars'} engineered for global ages 17–27. Select any topic to inspect or run the five-stage pipeline, or pull the highest-priority queued seed.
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

      {/* Topic Library Matrix + Active JSON Seed */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <section
          aria-label="Topic pillar matrix"
          className="xl:col-span-7 ember-card p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
            <div>
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                Content Pillar Matrix
              </h2>
              <p className="text-sm text-[var(--color-on-surface-variant)] mt-0.5">
                Each row is one content pillar; click any square to load that topic seed.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-on-surface-variant)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[var(--radius-sm)] bg-[var(--color-primary)]" />
                Active
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[var(--radius-sm)] bg-[var(--color-success)]" />
                Published
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[var(--radius-sm)] bg-[var(--color-tertiary)]" />
                In progress
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-[var(--radius-sm)] bg-[var(--color-surface-container-high)] border border-[var(--color-outline-variant)]" />
                Queued
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {matrixRows.length === 0 ? (
              <p className="text-xs text-[var(--color-on-surface-variant)] py-6 text-center">
                No active pillars to display. Restore or create a pillar in Admin → Pillars and Topics.
              </p>
            ) : (
              matrixRows.map(({ pillar, cells }) => (
                <div key={pillar.id} className="flex items-start gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedPillarId(selectedPillarId === pillar.id ? 'all' : pillar.id)
                    }
                    className={`w-7 text-left ember-data text-xs leading-5 transition-colors cursor-pointer ${
                      selectedPillarId === pillar.id
                        ? 'text-[var(--color-primary-strong)] font-semibold'
                        : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                    }`}
                    title={`Filter Pillar ${pillar.code}: ${pillar.name}${pillar.archived ? ' (Archived)' : ''}`}
                  >
                    {pillar.code}
                  </button>
                  <div className="grid grid-cols-12 gap-1.5 flex-1">
                    {cells.length === 0 ? (
                      <span className="col-span-12 text-xs text-[var(--color-on-surface-variant)] leading-5 italic">
                        No active topics
                      </span>
                    ) : (
                      cells.map((topic) => {
                        const isActive = topic.id === activeTopicId;
                        const isPublished = topic.status === 'published';
                        const hasRun = Boolean(runs[topic.id]?.stage2);
                        const isBumped = Boolean(topic.bumpedReason);

                        let cellColor =
                          'bg-[var(--color-surface-container-high)] border-[var(--color-outline-variant)] hover:border-[var(--color-outline)]';
                        if (isActive) {
                          cellColor =
                            'bg-[var(--color-primary)] border-[var(--color-on-surface)] ring-1 ring-[var(--color-on-surface)]';
                        } else if (isPublished) {
                          cellColor =
                            'bg-[var(--color-success)] border-transparent hover:opacity-85';
                        } else if (hasRun) {
                          cellColor =
                            'bg-[var(--color-tertiary)] border-transparent hover:opacity-85';
                        } else if (isBumped) {
                          cellColor =
                            'bg-[var(--color-warning-container)] border-[var(--color-on-warning-container)]';
                        }

                        return (
                          <button
                            key={topic.id}
                            type="button"
                            onClick={() => onSelectTopic(topic.id, false)}
                            aria-label={`Topic ${topic.topicCode}: ${topic.title}`}
                            title={`#${topic.topicCode} · ${topic.title} (${STATUS_META[topic.status].text})`}
                            className={`h-5 rounded-[var(--radius-sm)] border transition-transform hover:scale-105 cursor-pointer ${cellColor}`}
                          />
                        );
                      })
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Active Structured Topic Seed (JSON Handoff to Stage 2) */}
        <section
          aria-label="Structured topic seed handoff"
          className="xl:col-span-5 ember-card p-6 flex flex-col justify-between"
        >
          {(() => {
            const active =
              activeTopics.find((t) => t.id === activeTopicId) ?? activeTopics[0];
            if (!active) {
              return (
                <div className="flex flex-col items-start justify-center flex-1 gap-3 py-6">
                  <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                    No active topic selected
                  </h2>
                  <p className="text-sm text-[var(--color-on-surface-variant)]">
                    All topics are currently archived. Add a new topic or restore archived topics in Admin → Pillars and Topics.
                  </p>
                  {onOpenTaxonomyAdmin && (
                    <button
                      type="button"
                      onClick={onOpenTaxonomyAdmin}
                      className="btn btn-secondary btn-sm"
                    >
                      Open Pillars and Topics
                    </button>
                  )}
                </div>
              );
            }
            const pillar = pillarMap.get(active.pillarId);
            const seedObj = {
              topic_id: active.topicCode,
              pillar: pillar ? `Pillar ${pillar.code}: ${pillar.name}` : 'Unassigned pillar',
              title: active.title,
              target_demographic: 'Global, Ages 17–27',
              format:
                runs[active.id]?.format === 'rapid-30s'
                  ? '30-second vertical 2.5D motion graphic (9:16)'
                  : '62–68s cross-post vertical master (1080x1920, 9:16)',
              goal: active.learningPearl,
              queue_priority: active.priority,
            };
            return (
              <>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                      Stage 1 → Stage 2 JSON Seed
                    </h2>
                    <span className="ember-badge ember-badge-neutral ember-data">
                      Priority #{active.priority}
                    </span>
                  </div>
                  <pre className="ember-code whitespace-pre-wrap">
                    {JSON.stringify(seedObj, null, 2)}
                  </pre>
                </div>

                <div className="mt-4 pt-4 border-t border-[var(--color-outline-variant)] flex items-center justify-between gap-3">
                  <div className="text-xs text-[var(--color-on-surface-variant)]">
                    {active.isSampleRun
                      ? 'Pre-loaded worked sample run across all 5 stages'
                      : active.bumpedReason
                        ? active.bumpedReason
                        : 'Ready for Stage 2 AI Script Writer'}
                  </div>
                  {onDeleteTopic && (
                    <button
                      type="button"
                      onClick={() => onDeleteTopic(active)}
                      aria-label={`Delete selected topic #${active.topicCode}`}
                      title="Delete topic"
                      className="btn btn-outline btn-sm shrink-0 text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35 hover:border-[var(--color-error)]/40"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      Delete
                    </button>
                  )}
                </div>
              </>
            );
          })()}
        </section>
      </div>

      {/* Filters Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 min-w-0">
          <div className="relative w-full sm:w-64">
            <Search className="size-4 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search topics or pearls..."
              aria-label="Search topics"
              className="field-input pl-9"
            />
          </div>

          <select
            value={selectedPillarId === 'all' ? 'all' : String(selectedPillarId)}
            onChange={(e) =>
              setSelectedPillarId(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            aria-label="Filter by content pillar"
            className="field-select w-full sm:w-auto sm:max-w-[260px]"
          >
            <option value="all">
              All {visiblePillars.length} {visiblePillars.length === 1 ? 'Pillar' : 'Pillars'} ({activeTopics.length})
            </option>
            {visiblePillars.map((p) => (
              <option key={p.id} value={p.id}>
                Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
              </option>
            ))}
          </select>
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
        {filteredTopics.length === 0 ? (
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
                  header: 'Topic & Learning Pearl',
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
                            <span className="ember-badge ember-badge-warning min-h-[20px] px-1.5 text-[11px]">
                              Telemetry bumped
                            </span>
                          )}
                        </div>
                        <p className="text-xs mt-0.5 truncate text-[var(--color-on-surface-variant)]">
                          {topic.learningPearl}
                        </p>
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
                              <span className="hidden sm:inline">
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
                          className="btn btn-outline btn-sm px-2.5 shrink-0"
                        >
                          Produce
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
        return (
          <footer
            data-testid="stage1-next-bar"
            className="pt-6 border-t border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="min-w-0">
              <p className="ember-overline text-[var(--color-on-surface-variant)]">Next step · Stage 2</p>
              <p className="mt-0.5 text-sm text-[var(--color-on-surface)] truncate">
                {active ? (
                  <>
                    Selected:{' '}
                    <span className="ember-data font-semibold text-[var(--color-primary-strong)] mr-1">
                      #{active.topicCode}
                    </span>
                    {active.title}
                  </>
                ) : (
                  'Select a topic from the queue to start Stage 2.'
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {active && (
                <button
                  type="button"
                  onClick={() => onSelectTopic(active.id, true)}
                  className={nextQueued ? 'btn btn-secondary' : 'btn btn-primary'}
                >
                  Open <span className="ember-data">#{active.topicCode}</span> in Stage 2
                  <ArrowRight className="size-4" />
                </button>
              )}
              {nextQueued && (
                <button
                  type="button"
                  onClick={onPullNextQueued}
                  className="btn btn-primary"
                >
                  Pull next seed (<span className="ember-data">#{nextQueued.topicCode}</span>)
                  <ArrowRight className="size-4" />
                </button>
              )}
            </div>
          </footer>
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
                aria-label="Close modal"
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
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Zero-Fee Index ETF Expense Ratios"
                  className="field-input mt-1"
                />
              </div>

              <div>
                <label htmlFor="new-topic-pearl" className="field-label">
                  Core learning pearl *
                </label>
                <textarea
                  id="new-topic-pearl"
                  rows={3}
                  aria-required="true"
                  aria-invalid={Boolean(formError && !newPearl.trim())}
                  value={newPearl}
                  onChange={(e) => setNewPearl(e.target.value)}
                  placeholder="The single counterintuitive 'aha!' insight viewers will share with a friend."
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
                <button type="submit" className="btn btn-primary">
                  Add to top of queue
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
