import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  Download,
  Pencil,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  ContentPillar,
  MonetizationProfile,
  PlatformTelemetryRow,
  ProductionRun,
  TopicItem,
  TopicStatus,
  VideoFormat,
} from '../types/pipeline';
import {
  buildCatalogueCsv,
  buildCatalogueSummary,
  formatCompactNumber,
  formatCurrencyRange,
  type CatalogueEntry,
} from '../utils/catalogueMetrics';
import { fetchAllTopicArtifacts, type RenderArtifactInfo } from '../utils/apiClient';
import { pushToast } from '../utils/toast';
import { applyManualMetric, formatPct } from '../utils/telemetryRows';
import { CatalogueCharts } from './CatalogueCharts';
import { MonetizationProfileModal } from './MonetizationProfileModal';

interface AnalyticsViewProps {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  monetization: MonetizationProfile;
  banList: string[];
  onUpdateMonetization: (profile: MonetizationProfile) => void;
  onUpdateTopicTelemetry: (topicId: number, rows: PlatformTelemetryRow[]) => void;
  onOpenTopicInStage: (topicId: number, stage: 2 | 3 | 4 | 5) => void;
  onOpenCatalogue: () => void;
  onOpenQueue: () => void;
}

type OriginFilter = 'all' | 'pipeline' | 'external';
type AnalyticsSort = 'views' | 'retention' | 'recent' | 'topic';

const STATUS_BADGE: Record<TopicStatus, { text: string; cls: string }> = {
  queued: { text: 'Queued', cls: 'ember-badge-neutral' },
  scripting: { text: 'Scripting', cls: 'ember-badge-warning' },
  storyboard: { text: 'Storyboard', cls: 'ember-badge-info' },
  producing: { text: 'Producing', cls: 'ember-badge-brand' },
  published: { text: 'Published', cls: 'ember-badge-success' },
};

// Strictly Emberline 4-series chart colors from DESIGN.md
const PLATFORM_BAR_CLASS: Record<string, string> = {
  TikTok: 'bg-[var(--color-primary)]',
  'IG Reels': 'bg-[var(--color-tertiary)]',
  'YT Shorts': 'bg-[var(--color-secondary)]',
  'FB Reels': 'bg-[var(--color-outline)]',
};

export function AnalyticsView({
  topics,
  pillars,
  runs,
  monetization,
  banList,
  onUpdateMonetization,
  onUpdateTopicTelemetry,
  onOpenTopicInStage,
  onOpenCatalogue,
  onOpenQueue,
}: AnalyticsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pillarFilter, setPillarFilter] = useState<number | 'all'>('all');
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  const [formatFilter, setFormatFilter] = useState<VideoFormat | 'all'>('all');
  const [sortBy, setSortBy] = useState<AnalyticsSort>('views');
  const [artifactsByCode, setArtifactsByCode] = useState<Record<string, RenderArtifactInfo[]>>({});
  const [editingTopicId, setEditingTopicId] = useState<number | null>(null);
  const [monetizationModalOpen, setMonetizationModalOpen] = useState(false);

  const summary = useMemo(
    () => buildCatalogueSummary({ topics, pillars, runs, monetization, banList }),
    [topics, pillars, runs, monetization, banList],
  );

  const runsSignature = useMemo(
    () => summary.entries.map((e) => `${e.topic.topicCode}:${e.run.updatedAt}`).join(','),
    [summary.entries],
  );

  useEffect(() => {
    let active = true;
    void fetchAllTopicArtifacts().then((indexed) => {
      if (active) setArtifactsByCode(indexed);
    });
    return () => {
      active = false;
    };
  }, [runsSignature]);

  const hasDiskVideo = (entry: CatalogueEntry): boolean => {
    if (entry.run.stage4?.masterRender?.downloadUrl) return true;
    const disk = artifactsByCode[entry.topic.topicCode] ?? [];
    return disk.some((a) => /\.(mp4|webm|mov|m4v|mkv)$/i.test(a.filename));
  };

  const renderedCountWithDisk = useMemo(
    () => summary.entries.filter((e) => hasDiskVideo(e)).length,
    [summary.entries, artifactsByCode],
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = summary.entries.filter((entry) => {
      if (pillarFilter !== 'all' && entry.topic.pillarId !== pillarFilter) return false;
      if (formatFilter !== 'all' && entry.run.format !== formatFilter) return false;
      if (originFilter === 'external' && !entry.isExternal) return false;
      if (originFilter === 'pipeline' && entry.isExternal) return false;
      if (q) {
        const assetId = entry.run.stage4?.manifest.asset_id ?? '';
        const pillarName = entry.pillar?.name ?? '';
        const tool = entry.externalSourceTool ?? '';
        const hay = `${entry.topic.topicCode} ${entry.topic.title} ${pillarName} ${assetId} ${tool}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortBy === 'views') {
      sorted.sort((a, b) => b.totalViews48h - a.totalViews48h);
    } else if (sortBy === 'retention') {
      sorted.sort((a, b) => (b.avgHold3sPct ?? -1) - (a.avgHold3sPct ?? -1));
    } else if (sortBy === 'topic') {
      sorted.sort((a, b) => a.topic.id - b.topic.id);
    } else {
      sorted.sort((a, b) => (b.run.updatedAt || '').localeCompare(a.run.updatedAt || ''));
    }
    return sorted;
  }, [summary.entries, searchQuery, pillarFilter, originFilter, formatFilter, sortBy]);

  const handleExportCsv = () => {
    const entriesWithDisk = filteredEntries.map((entry) =>
      entry.hasMasterMp4 || !hasDiskVideo(entry)
        ? entry
        : { ...entry, hasMasterMp4: true },
    );
    const csv = buildCatalogueCsv(entriesWithDisk);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mustangmation-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`Exported analytics for ${filteredEntries.length} episode(s) to CSV.`, 'success');
  };

  const handleInlineMetricChange = (
    entry: CatalogueEntry,
    platform: PlatformTelemetryRow['platform'],
    field: 'views48h' | 'holdRate3sPct' | 'passRate5sPct' | 'avgViewedPct' | 'shares',
    raw: string,
  ) => {
    const rows = entry.run.stage5?.telemetry;
    if (!rows) return;
    const rawValue = Number(raw);
    const clamped = Number.isFinite(rawValue) ? Math.max(0, rawValue) : 0;
    const bounded =
      field === 'holdRate3sPct' || field === 'passRate5sPct'
        ? Math.min(100, clamped)
        : field === 'avgViewedPct'
          ? Math.min(500, clamped)
          : Math.round(clamped);
    const nextRows = rows.map((row) =>
      row.platform === platform
        ? applyManualMetric(row, field, raw.trim() === '' ? null : bounded)
        : row,
    );
    onUpdateTopicTelemetry(entry.topic.id, nextRows);
  };

  const fbFastTrackReady = summary.platformAggregates.some(
    (p) => p.platform === 'FB Reels' && p.gateStatus === 'eligible',
  );

  const hasFilters =
    searchQuery.trim().length > 0 ||
    pillarFilter !== 'all' ||
    formatFilter !== 'all' ||
    originFilter !== 'all';

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Library &amp; performance
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Analytics
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Track 48-hour cross-platform retention, pillar and format comparisons, episode telemetry, and Playbook §4 monetization readiness across TikTok, Instagram Reels, YouTube Shorts, and Facebook Reels.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenCatalogue}
            className="btn btn-outline"
          >
            Video Catalogue
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredEntries.length === 0}
            className="btn btn-outline"
          >
            <Download className="size-4" />
            Export CSV
          </button>
        </div>
      </div>

      {summary.hasSimulatedTelemetry && (
        <div role="status" className="ember-alert ember-alert-warning">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <p className="text-sm">
            Analytics totals currently include simulated sample telemetry. Use <strong>Edit 48h stats</strong> on any episode below (or Stage 5) to enter live platform metrics.
          </p>
        </div>
      )}

      {/* Top 4 KPI Stat Cards */}
      <section aria-label="Analytics summary metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="ember-card p-6">
          <p className="text-sm font-semibold text-[var(--color-on-surface-variant)]">
            Generated videos
          </p>
          <p className="mt-2 ember-data-display text-[var(--color-on-surface)]">
            {summary.totalGenerated}
          </p>
          <p className="mt-2 text-xs ember-data text-[var(--color-on-surface-variant)]">
            {summary.publishedCount} published · {renderedCountWithDisk} rendered
            {summary.externalCount > 0 ? ` · ${summary.externalCount} external` : ` · ${summary.inProgressCount} in progress`}
          </p>
        </div>

        <div className="ember-card p-6">
          <p className="text-sm font-semibold text-[var(--color-on-surface-variant)]">
            Total 48h views
          </p>
          <p className="mt-2 ember-data-display text-[var(--color-on-surface)]">
            {formatCompactNumber(summary.totalViews48h)}
          </p>
          <p className="mt-2 text-xs ember-data text-[var(--color-on-surface-variant)]">
            {formatCompactNumber(summary.totalLikes)} likes · {formatCompactNumber(summary.totalShares)} shares · {formatCompactNumber(summary.totalSaves)} saves
          </p>
        </div>

        <div className="ember-card p-6">
          <p className="text-sm font-semibold text-[var(--color-on-surface-variant)]">
            Weighted 3s hold
          </p>
          <p className="mt-2 ember-data-display text-[var(--color-on-surface)]">
            {formatPct(summary.avgHold3sPct)}
          </p>
          <p className="mt-2 text-xs ember-data text-[var(--color-on-surface-variant)]">
            {formatPct(summary.avgPass5sPct)} 5s pass · {formatPct(summary.avgViewedPct)} avg viewed
          </p>
        </div>

        <div className="ember-card p-6">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-[var(--color-on-surface-variant)]">
              Est. direct revenue
            </p>
            <span className="ember-badge ember-badge-neutral ember-data">
              {summary.activeMonetizationGates}/4 gates
            </span>
          </div>
          <p className="mt-2 ember-data-display text-[var(--color-on-surface)]">
            {formatCurrencyRange(summary.estRevenueLow, summary.estRevenueHigh)}
          </p>
          <p className="mt-2 text-xs text-[var(--color-on-surface-variant)]">
            TikTok CRP (&gt;60s) + YT Shorts pool{fbFastTrackReady ? ' · +$1K–$3K/mo FB Fast Track' : ''} · Playbook RPM estimate
          </p>
        </div>
      </section>

      {/* Cross-Platform Performance & Monetization Breakdown */}
      <section aria-label="Platform performance and monetization" className="ember-card p-6 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              All-Platform Performance &amp; Monetization
            </h2>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              Aggregated 48-hour metrics and Playbook §4 monetization gates · TikTok CRP ($0.40–$2/1K &gt;5s, &gt;60s) · YT Shorts ($0.01–$0.33/1K) · IG Funnel · FB ($1K–$3K/mo Fast Track).
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMonetizationModalOpen(true)}
            className="btn btn-outline btn-sm shrink-0 self-start lg:self-center"
          >
            <SlidersHorizontal className="size-3.5" />
            Update account metrics
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {summary.platformAggregates.map((plat) => (
            <div
              key={plat.platform}
              className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    {plat.platform}
                  </h3>
                  <span
                    className={`ember-badge shrink-0 ${
                      plat.gateStatus === 'eligible'
                        ? 'ember-badge-success'
                        : plat.gateStatus === 'blocked'
                          ? 'ember-badge-error'
                          : 'ember-badge-warning'
                    }`}
                  >
                    {plat.gateLabel}
                  </span>
                </div>

                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="ember-data text-2xl font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
                      {formatCompactNumber(plat.totalViews48h)}
                    </span>
                    <span className="ember-data text-xs text-[var(--color-on-surface-variant)]">
                      {plat.shareOfViewsPct}% of views
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)] overflow-hidden">
                    <div
                      style={{ width: `${Math.min(100, plat.shareOfViewsPct)}%` }}
                      className={`h-full rounded-[var(--radius-xs)] ${
                        PLATFORM_BAR_CLASS[plat.platform] ?? 'bg-[var(--color-primary)]'
                      }`}
                    />
                  </div>
                </div>

                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs pt-1">
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">3s Hold</dt>
                    <dd className="ember-data font-semibold text-[var(--color-on-surface)]">
                      {formatPct(plat.avgHold3sPct)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">5s Pass</dt>
                    <dd className="ember-data font-semibold text-[var(--color-on-surface)]">
                      {formatPct(plat.avgPass5sPct)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">Avg Viewed</dt>
                    <dd className="ember-data font-semibold text-[var(--color-on-surface)]">
                      {formatPct(plat.avgViewedPct)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">Shares / 1K</dt>
                    <dd className="ember-data font-semibold text-[var(--color-primary-strong)]">
                      {plat.sharesPer1k?.toFixed(1) ?? 'n/a'}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="pt-3 border-t border-[var(--color-outline-variant)] space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--color-on-surface-variant)]">Monetization</span>
                  <span className="ember-data font-semibold text-[var(--color-on-surface)]">
                    {plat.platform === 'IG Reels'
                      ? 'Brand funnel'
                      : plat.platform === 'FB Reels'
                        ? plat.gateStatus === 'eligible'
                          ? '$1K–$3K/mo'
                          : 'Bonus cadence'
                        : formatCurrencyRange(plat.estRevenueLow, plat.estRevenueHigh)}
                  </span>
                </div>
                <p className="text-xs ember-data text-[var(--color-on-surface-variant)] leading-4">
                  {plat.gateDetail}
                </p>

                {plat.platform === 'YT Shorts' && (
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-on-surface)] cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={monetization.youtubeTermsAccepted}
                      onChange={(e) => {
                        onUpdateMonetization({
                          ...monetization,
                          youtubeTermsAccepted: e.target.checked,
                        });
                        pushToast(
                          e.target.checked
                            ? 'Marked YPP terms accepted.'
                            : 'Unchecked YPP terms.',
                          'success',
                        );
                      }}
                      className="size-4"
                    />
                    YPP terms accepted (due Jan 31)
                  </label>
                )}

                {plat.platform === 'FB Reels' && (
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateMonetization({
                        ...monetization,
                        fbReelsPosted30d: monetization.fbReelsPosted30d + 1,
                        fbDistinctDays30d: Math.min(30, monetization.fbDistinctDays30d + 1),
                      });
                      pushToast('Logged Facebook Reel toward Fast Track cadence.', 'success');
                    }}
                    className="btn btn-ghost btn-sm px-2 -ml-2"
                  >
                    + Log FB Reel post
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Pillar & Format Performance Comparison Charts */}
      <CatalogueCharts entries={filteredEntries} />

      {/* Episode-Level 48h Telemetry Breakdown */}
      <section aria-label="Episode 48-hour telemetry" className="space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
          <div>
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              Episode 48h Telemetry
            </h2>
            <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
              Inspect or update per-platform 48-hour metrics for each episode. Filters apply to both charts and episodes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-60">
              <Search className="size-4 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter episodes…"
                aria-label="Filter analytics by episode"
                className="field-input pl-9"
              />
            </div>

            <select
              value={pillarFilter === 'all' ? 'all' : String(pillarFilter)}
              onChange={(e) =>
                setPillarFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
              }
              aria-label="Filter analytics by pillar"
              className="field-select w-full sm:w-auto sm:max-w-[200px]"
            >
              <option value="all">All pillars</option>
              {pillars.map((p) => (
                <option key={p.id} value={p.id}>
                  Pillar {p.code} · {p.name}{p.archived ? ' (Archived)' : ''}
                </option>
              ))}
            </select>

            <select
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value as VideoFormat | 'all')}
              aria-label="Filter analytics by format"
              className="field-select w-full sm:w-auto"
            >
              <option value="all">All formats</option>
              <option value="crosspost-65s">62–68s Cross-Post Master</option>
              <option value="rapid-30s">30s Four-Beat Rapid</option>
            </select>

            <select
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as OriginFilter)}
              aria-label="Filter analytics by source"
              className="field-select w-full sm:w-auto"
            >
              <option value="all">All sources</option>
              <option value="pipeline">Studio pipeline</option>
              <option value="external">External uploads</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as AnalyticsSort)}
              aria-label="Sort episodes by performance"
              className="field-select w-full sm:w-auto"
            >
              <option value="views">Sort: Highest 48h views</option>
              <option value="retention">Sort: Best 3s hold</option>
              <option value="recent">Sort: Most recent</option>
              <option value="topic">Sort: Topic ID</option>
            </select>
          </div>
        </div>

        {summary.entries.length === 0 ? (
          <div className="ember-card p-12 text-center">
            <BarChart3 className="size-8 text-[var(--color-on-surface-variant)] mx-auto" />
            <h3 className="mt-3 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              No episode analytics yet
            </h3>
            <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
              Produce an episode from Stage 1 or upload an external video in the Video Catalogue to start tracking 48-hour retention and monetization gates.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <button type="button" onClick={onOpenCatalogue} className="btn btn-primary">
                Open Video Catalogue
              </button>
              <button type="button" onClick={onOpenQueue} className="btn btn-outline">
                Open Stage 1 topic queue
              </button>
            </div>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="ember-card p-10 text-center">
            <h3 className="text-[18px] leading-[26px] font-semibold text-[var(--color-on-surface)]">
              No episodes match the active filters
            </h3>
            <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)]">
              Reset filters to inspect analytics across all {summary.entries.length} episode(s).
            </p>
            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setPillarFilter('all');
                  setOriginFilter('all');
                  setFormatFilter('all');
                }}
                className="btn btn-outline mt-4"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {filteredEntries.map((entry) => {
              const statusBadge = STATUS_BADGE[entry.topic.status];
              const isEditingStats = editingTopicId === entry.topic.id;

              return (
                <article key={entry.topic.id} className="ember-card p-5 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="ember-data text-sm font-semibold text-[var(--color-primary-strong)]">
                          #{entry.topic.topicCode}
                        </span>
                        <span className={`ember-badge ${statusBadge.cls}`}>
                          {statusBadge.text}
                        </span>
                        <span className="ember-badge ember-badge-neutral ember-data">
                          {entry.run.format === 'rapid-30s' ? '30s Rapid' : '62–68s Master'}
                          {entry.durationSec > 0 ? ` · ${entry.durationSec.toFixed(1)}s` : ''}
                        </span>
                        {entry.hasSimulatedTelemetry && (
                          <span className="ember-badge ember-badge-warning">Simulated stats</span>
                        )}
                      </div>
                      <h3 className="text-base font-semibold text-[var(--color-on-surface)] truncate">
                        {entry.topic.title}
                      </h3>
                      <p className="text-xs text-[var(--color-on-surface-variant)]">
                        {entry.pillar ? `Pillar ${entry.pillar.code} · ${entry.pillar.name}` : 'Unassigned pillar'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <div className="flex items-center gap-4 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-4 py-2">
                        <div>
                          <p className="text-[11px] text-[var(--color-on-surface-variant)]">48h Views</p>
                          <p className="ember-data text-sm font-bold text-[var(--color-on-surface)]">
                            {formatCompactNumber(entry.totalViews48h)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-[var(--color-on-surface-variant)]">3s Hold</p>
                          <p className="ember-data text-sm font-bold text-[var(--color-success)]">
                            {formatPct(entry.avgHold3sPct)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-[var(--color-on-surface-variant)]">Est. Direct</p>
                          <p className="ember-data text-sm font-bold text-[var(--color-on-surface)]">
                            {formatCurrencyRange(entry.estRevenueLow, entry.estRevenueHigh)}
                          </p>
                        </div>
                      </div>

                      {entry.platforms.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditingStats) {
                              setEditingTopicId(null);
                              pushToast(`Saved 48h telemetry for #${entry.topic.topicCode}.`, 'success');
                            } else {
                              setEditingTopicId(entry.topic.id);
                            }
                          }}
                          className="btn btn-outline btn-sm"
                        >
                          {isEditingStats ? (
                            <>
                              <Check className="size-3.5 text-[var(--color-success)]" />
                              Done editing
                            </>
                          ) : (
                            <>
                              <Pencil className="size-3.5" />
                              Edit 48h stats
                            </>
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onOpenTopicInStage(entry.topic.id, 5)}
                        className="btn btn-outline btn-sm"
                      >
                        Stage 5
                      </button>
                    </div>
                  </div>

                  {entry.platforms.length > 0 ? (
                    <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] overflow-hidden">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="ember-table-head h-9">
                              <th className="py-2 pl-4 pr-3">Platform</th>
                              <th className="py-2 px-3 text-right">48h Views</th>
                              <th className="py-2 px-3 text-right">3s Hold</th>
                              <th className="py-2 px-3 text-right">5s Pass</th>
                              <th className="py-2 px-3 text-right">Avg Viewed</th>
                              <th className="py-2 px-3 text-right">
                                {isEditingStats ? 'Shares' : 'Shares/1K'}
                              </th>
                              <th className="py-2 pl-3 pr-4">Monetization</th>
                            </tr>
                          </thead>
                          <tbody className="ember-data">
                            {entry.platforms.map((plat) => (
                              <tr key={plat.platform} className="ember-table-row">
                                <td className="py-2 pl-4 pr-3 font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                                  {plat.platform}
                                </td>
                                <td className="py-2 px-3 text-right text-[var(--color-on-surface)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} 48h views`}
                                      value={plat.views48h}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'views48h',
                                          e.target.value,
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-24 text-right text-xs"
                                    />
                                  ) : (
                                    formatCompactNumber(plat.views48h)
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right font-semibold text-[var(--color-success)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      max={100}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} 3s hold percent`}
                                      value={plat.holdRate3sPct ?? ''}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'holdRate3sPct',
                                          e.target.value,
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-16 text-right text-xs"
                                    />
                                  ) : (
                                    formatPct(plat.holdRate3sPct)
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right text-[var(--color-on-surface)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      max={100}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} 5s pass percent`}
                                      value={plat.passRate5sPct ?? ''}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'passRate5sPct',
                                          e.target.value,
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-16 text-right text-xs"
                                    />
                                  ) : (
                                    formatPct(plat.passRate5sPct)
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right text-[var(--color-on-surface)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      max={500}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} avg viewed percent`}
                                      value={plat.avgViewedPct ?? ''}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'avgViewedPct',
                                          e.target.value,
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-16 text-right text-xs"
                                    />
                                  ) : (
                                    formatPct(plat.avgViewedPct)
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right font-semibold text-[var(--color-primary-strong)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} shares`}
                                      value={plat.shares ?? ''}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'shares',
                                          e.target.value,
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-20 text-right text-xs"
                                    />
                                  ) : (
                                    plat.sharesPer1k?.toFixed(1) ?? 'n/a'
                                  )}
                                </td>
                                <td className="py-2 pl-3 pr-4 whitespace-nowrap">
                                  <div className="flex items-center gap-2">
                                    <span
                                      className={`ember-badge min-h-[20px] px-2 text-[11px] ${
                                        plat.monetizationEligible
                                          ? 'ember-badge-success'
                                          : 'ember-badge-warning'
                                      }`}
                                      title={plat.monetizationDetail}
                                    >
                                      {plat.monetizationLabel}
                                    </span>
                                    {(plat.estRevenueLow > 0 || plat.estRevenueHigh > 0) && (
                                      <span className="text-[var(--color-on-surface)] font-semibold">
                                        {formatCurrencyRange(plat.estRevenueLow, plat.estRevenueHigh)}
                                      </span>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--color-on-surface-variant)] rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-4 py-3">
                      No platform telemetry recorded yet. Open Stage 5 to compile the multi-platform publishing package and log 48-hour metrics.
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Editable Account Monetization Thresholds Modal */}
      <MonetizationProfileModal
        open={monetizationModalOpen}
        profile={monetization}
        onSave={onUpdateMonetization}
        onClose={() => setMonetizationModalOpen(false)}
      />
    </div>
  );
}
