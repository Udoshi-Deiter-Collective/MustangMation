import React, { useMemo, useState } from 'react';
import { ArrowUp, Plus, Search, ArrowRight, X } from 'lucide-react';
import type { ContentPillar, ProductionRun, TopicItem, TopicStatus } from '../types/pipeline';

interface Stage1TopicListProps {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  activeTopicId: number;
  onSelectTopic: (topicId: number, goToStage2?: boolean) => void;
  onPromoteTopic: (topicId: number) => void;
  onAddTopic: (input: { pillarId: number; title: string; learningPearl: string }) => void;
  onPullNextQueued: () => void;
}

const STATUS_LABELS: Record<TopicStatus, { text: string; colorClass: string }> = {
  queued: { text: 'Queued', colorClass: 'text-slate-400' },
  scripting: { text: 'Scripting', colorClass: 'text-amber-400' },
  storyboard: { text: 'Storyboard', colorClass: 'text-sky-400' },
  producing: { text: 'Producing', colorClass: 'text-violet-400' },
  published: { text: 'Published', colorClass: 'text-[#00F5A0]' },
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
}: Stage1TopicListProps) {
  const [selectedPillarId, setSelectedPillarId] = useState<number | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<TopicStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);

  const [newPillarId, setNewPillarId] = useState<number>(1);
  const [newTitle, setNewTitle] = useState('');
  const [newPearl, setNewPearl] = useState('');
  const [formError, setFormError] = useState('');

  const pillarMap = useMemo(
    () => new Map(pillars.map((p) => [p.id, p])),
    [pillars],
  );

  const sortedTopics = useMemo(
    () => [...topics].sort((a, b) => a.priority - b.priority),
    [topics],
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

  // 12x12 visual matrix sorted by pillar & ID (mirrors PDF cover page)
  const matrixRows = useMemo(() => {
    return pillars.map((pillar) => ({
      pillar,
      cells: topics
        .filter((t) => t.pillarId === pillar.id)
        .sort((a, b) => a.id - b.id)
        .slice(0, 12),
    }));
  }, [pillars, topics]);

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
    setShowAddModal(false);
  };

  return (
    <div className="space-y-8">
      {/* Page Header + Next-In-Queue Trigger */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-white/[0.08]">
        <div>
          <p className="text-xs font-mono text-[#00F5A0]">Stage 1 · Pipeline Trigger</p>
          <h1 className="mt-1 text-2xl lg:text-3xl font-bold tracking-tight text-white">
            144-Topic Production Queue
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            12 content pillars engineered for global ages 17–27. Select any topic to inspect or run the five-stage pipeline, or pull the highest-priority queued seed.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] border border-white/[0.08] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Topic
          </button>
          {nextQueued && (
            <button
              type="button"
              onClick={onPullNextQueued}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              Pull Next Seed (#{nextQueued.topicCode})
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 12x12 Topic Library Matrix (PDF Cover Visual Motif) + Active JSON Seed */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <section
          aria-label="144-topic pillar matrix"
          className="xl:col-span-7 bg-[#141923] border border-white/[0.08] rounded-xl p-5"
        >
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-white">12 × 12 Content Pillar Matrix</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Each row is one content pillar; click any square to load that topic seed.
              </p>
            </div>
            <div className="flex items-center gap-4 text-[11px] text-slate-400 whitespace-nowrap">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-[#FF4D6D]" />
                Active
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-[#00F5A0]" />
                Published
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-[#16362F]" />
                Queued
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            {matrixRows.map(({ pillar, cells }) => (
              <div key={pillar.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedPillarId(selectedPillarId === pillar.id ? 'all' : pillar.id)
                  }
                  className={`w-7 text-left font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                    selectedPillarId === pillar.id
                      ? 'text-[#00F5A0] font-semibold'
                      : 'text-slate-500 hover:text-slate-300'
                  }`}
                  title={`Filter Pillar ${pillar.code}: ${pillar.name}`}
                >
                  {pillar.code}
                </button>
                <div className="grid grid-cols-12 gap-1.5 flex-1">
                  {cells.map((topic) => {
                    const isActive = topic.id === activeTopicId;
                    const isPublished = topic.status === 'published';
                    const hasRun = Boolean(runs[topic.id]?.stage2);
                    const isBumped = Boolean(topic.bumpedReason);

                    let cellColor = 'bg-[#152E28] hover:bg-[#1E473D] border-transparent';
                    if (isActive) {
                      cellColor = 'bg-[#FF4D6D] border-white/60';
                    } else if (isPublished) {
                      cellColor = 'bg-[#00F5A0] hover:bg-[#33F7B3] border-transparent';
                    } else if (hasRun) {
                      cellColor = 'bg-[#0C6E52] hover:bg-[#0F8A67] border-[#00F5A0]/40';
                    } else if (isBumped) {
                      cellColor = 'bg-amber-500/40 hover:bg-amber-500/60 border-amber-400/60';
                    }

                    return (
                      <button
                        key={topic.id}
                        type="button"
                        onClick={() => onSelectTopic(topic.id, false)}
                        aria-label={`Topic ${topic.topicCode}: ${topic.title}`}
                        title={`#${topic.topicCode} · ${topic.title} (${STATUS_LABELS[topic.status].text})`}
                        className={`h-5 rounded-[4px] border transition-transform hover:scale-105 cursor-pointer ${cellColor}`}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Active Structured Topic Seed (JSON Handoff to Stage 2) */}
        <section
          aria-label="Structured topic seed handoff"
          className="xl:col-span-5 bg-[#141923] border border-white/[0.08] rounded-xl p-5 flex flex-col justify-between"
        >
          {(() => {
            const active = topics.find((t) => t.id === activeTopicId) ?? topics[0];
            const pillar = pillarMap.get(active.pillarId);
            const seedObj = {
              topic_id: active.topicCode,
              pillar: `Pillar ${pillar?.code}: ${pillar?.name}`,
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
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h2 className="text-sm font-semibold text-white">
                      Stage 1 → Stage 2 JSON Seed
                    </h2>
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      Priority #{active.priority}
                    </span>
                  </div>
                  <pre className="p-4 rounded-lg bg-[#0E1117] border border-white/[0.06] text-[12px] leading-relaxed font-mono text-slate-300 overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(seedObj, null, 2)}
                  </pre>
                </div>

                <div className="mt-4 pt-4 border-t border-white/[0.08] flex items-center justify-between gap-3">
                  <div className="text-xs text-slate-400">
                    {active.isSampleRun
                      ? 'Pre-loaded worked sample run across all 5 stages'
                      : active.bumpedReason
                        ? active.bumpedReason
                        : 'Ready for Stage 2 AI Script Writer'}
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectTopic(active.id, true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1F293B] hover:bg-[#2A374F] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Open in Stage 2
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </>
            );
          })()}
        </section>
      </div>

      {/* Filters Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 min-w-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search 144 topics or pearls..."
              aria-label="Search topics"
              className="pl-8 pr-3 py-2 w-60 text-xs bg-[#141923] border border-white/[0.08] rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#00F5A0]/60"
            />
          </div>

          <select
            value={selectedPillarId === 'all' ? 'all' : String(selectedPillarId)}
            onChange={(e) =>
              setSelectedPillarId(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            aria-label="Filter by content pillar"
            className="px-3 py-2 text-xs bg-[#141923] border border-white/[0.08] rounded-lg text-slate-200 max-w-[250px] truncate focus:outline-none focus:border-[#00F5A0]/60"
          >
            <option value="all">All 12 Pillars ({topics.length})</option>
            {pillars.map((p) => (
              <option key={p.id} value={p.id}>
                Pillar {p.code} · {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Interactive Status Segmented Control */}
        <div
          role="group"
          aria-label="Filter by topic status"
          className="flex items-center gap-1 p-1 bg-[#141923] border border-white/[0.08] rounded-lg self-start"
        >
          {(['all', 'queued', 'scripting', 'storyboard', 'producing', 'published'] as const).map(
            (st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === st
                    ? 'bg-[#222B3D] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {st === 'all' ? 'All' : STATUS_LABELS[st].text}
              </button>
            ),
          )}
        </div>
      </div>

      {/* High-Density Queue Table */}
      <div className="bg-[#141923] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/[0.08] text-[11px] font-medium text-slate-400">
                <th className="py-3 pl-5 pr-3 w-16">Queue</th>
                <th className="py-3 px-3 w-16">ID</th>
                <th className="py-3 px-3">Topic & Learning Pearl</th>
                <th className="py-3 px-3 hidden lg:table-cell w-56">Pillar</th>
                <th className="py-3 px-3 w-28">Status</th>
                <th className="py-3 pl-3 pr-5 text-right w-40">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-[13px]">
              {filteredTopics.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                    No topics match the current search or filter criteria.
                  </td>
                </tr>
              ) : (
                filteredTopics.map((topic) => {
                  const pillar = pillarMap.get(topic.pillarId);
                  const isActive = topic.id === activeTopicId;
                  const statusMeta = STATUS_LABELS[topic.status];
                  return (
                    <tr
                      key={topic.id}
                      className={`transition-colors ${
                        isActive ? 'bg-[#1A2233]' : 'hover:bg-white/[0.025]'
                      }`}
                    >
                      <td className="py-3 pl-5 pr-3 font-mono text-xs tabular-nums text-slate-400">
                        {topic.priority}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs tabular-nums text-[#00F5A0]">
                        {topic.topicCode}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectTopic(topic.id, false)}
                            className="font-medium text-white hover:text-[#00F5A0] text-left transition-colors cursor-pointer"
                          >
                            {topic.title}
                          </button>
                          {topic.isSampleRun && (
                            <span className="text-[11px] font-mono text-[#FF4D6D] whitespace-nowrap">
                              · Sample Run
                            </span>
                          )}
                          {topic.bumpedReason && (
                            <span className="text-[11px] font-mono text-amber-400 whitespace-nowrap">
                              · Telemetry Bumped
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 mt-0.5 line-clamp-1">
                          {topic.learningPearl}
                        </p>
                      </td>
                      <td className="py-3 px-3 hidden lg:table-cell text-xs text-slate-400">
                        <span className="font-mono text-slate-500 mr-1.5">P{pillar?.code}</span>
                        <span className="line-clamp-1">{pillar?.name}</span>
                      </td>
                      <td className="py-3 px-3 text-xs font-medium whitespace-nowrap">
                        <span className={statusMeta.colorClass}>{statusMeta.text}</span>
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {topic.priority > 1 && topic.status === 'queued' && (
                            <button
                              type="button"
                              onClick={() => onPromoteTopic(topic.id)}
                              aria-label={`Promote Topic ${topic.topicCode} to top of queue`}
                              title="Bump to top of queue"
                              className="p-1.5 text-slate-400 hover:text-white hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectTopic(topic.id, true)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-200 bg-[#1D2536] hover:bg-[#28334B] rounded-md transition-colors cursor-pointer"
                          >
                            Produce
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
      </div>

      {/* Add Custom Topic Modal */}
      {showAddModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-topic-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-lg bg-[#141923] border border-white/[0.12] rounded-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 id="add-topic-title" className="text-lg font-semibold text-white">
                Add Topic to Queue
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label="Close modal"
                className="p-1 text-slate-400 hover:text-white rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateTopic} className="space-y-4">
              <div>
                <label htmlFor="new-topic-pillar" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Content Pillar
                </label>
                <select
                  id="new-topic-pillar"
                  value={newPillarId}
                  onChange={(e) => setNewPillarId(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm bg-[#0E1117] border border-white/[0.1] rounded-lg text-white focus:outline-none focus:border-[#00F5A0]"
                >
                  {pillars.map((p) => (
                    <option key={p.id} value={p.id}>
                      Pillar {p.code} · {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="new-topic-title" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Topic Title
                </label>
                <input
                  id="new-topic-title"
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Zero-Fee Index ETF Expense Ratios"
                  className="w-full px-3 py-2 text-sm bg-[#0E1117] border border-white/[0.1] rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#00F5A0]"
                />
              </div>

              <div>
                <label htmlFor="new-topic-pearl" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Core Learning Pearl
                </label>
                <textarea
                  id="new-topic-pearl"
                  rows={3}
                  value={newPearl}
                  onChange={(e) => setNewPearl(e.target.value)}
                  placeholder="The single counterintuitive 'aha!' insight viewers will share with a friend."
                  className="w-full px-3 py-2 text-sm bg-[#0E1117] border border-white/[0.1] rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#00F5A0]"
                />
              </div>

              {formError && <p className="text-xs text-[#FF4D6D]">{formError}</p>}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-white rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg cursor-pointer"
                >
                  Add to Top of Queue
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
