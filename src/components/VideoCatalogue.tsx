import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  LayoutGrid,
  List,
  Pencil,
  Play,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublicationScheduleSlot } from '../types/calendar';
import type {
  ContentPillar,
  MonetizationProfile,
  PlatformTelemetryRow,
  ProductionRun,
  PublishReceipt,
  StoryboardScene,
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
import {
  fetchAllTopicArtifacts,
  publishToAllPlatforms,
  type RenderArtifactInfo,
} from '../utils/apiClient';
import { errorReference } from '../utils/apiError';
import { publishAttemptId, publishAttemptKey, publishPendingMessage, settlePublishAttempt } from '../utils/publishAttempts';
import { renderVideoFrame } from '../utils/canvasRenderer';
import { ensureBrandFonts } from '../utils/fonts';
import { externalMasterStillUrl } from '../utils/productionRun';
import { getNextQueuedTopic } from '../utils/feedbackEngine';
import { useFocusTrap } from '../utils/useFocusTrap';
import { pushErrorToast, pushToast } from '../utils/toast';
import { CatalogueCharts } from './CatalogueCharts';
import { CatalogueQuickPublishButton } from './CatalogueQuickPublishButton';
import { MonetizationProfileModal } from './MonetizationProfileModal';
import { UploadVideoModal, type ExternalUploadCompletion } from './UploadVideoModal';
import { DataTable } from './aicanvas/andromeda/components/DataTable';

interface VideoCatalogueProps {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  monetization: MonetizationProfile;
  banList: string[];
  platformReadiness?: Record<PublishPlatformId, boolean>;
  onUpdateMonetization: (profile: MonetizationProfile) => void;
  onUpdateTopicTelemetry: (topicId: number, rows: PlatformTelemetryRow[]) => void;
  onRecordTopicReceipts: (topicId: number, receipts: PublishReceipt[]) => void;
  onOpenPublishingAdmin?: () => void;
  onUploadExternalVideo: (result: ExternalUploadCompletion) => void;
  onOpenTopicInStage: (topicId: number, stage: 2 | 3 | 4 | 5) => void;
  onOpenQueue: () => void;
  onPullNextQueued: () => void;
  scheduleByTopic?: Record<number, PublicationScheduleSlot>;
  onScheduleTopic?: (topicId: number, slot?: PublicationScheduleSlot) => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

type CatalogueFilter = 'all' | 'published' | 'rendered' | 'in-progress';
type OriginFilter = 'all' | 'pipeline' | 'external';
type CatalogueSort = 'recent' | 'views' | 'retention' | 'topic';
type ViewMode = 'cards' | 'table';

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

function CatalogueThumbnailCanvas({
  scenes,
  topicTitle,
}: {
  scenes: StoryboardScene[];
  topicTitle: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scenes.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const first = scenes[0];
    const sampleSec = first.startSec + (first.endSec - first.startSec) * 0.6;
    let active = true;
    // Wait for the bundled brand fonts so the thumbnail matches the render; draws with the fallback if they fail.
    void ensureBrandFonts().then(() => {
      if (!active) return;
      renderVideoFrame(ctx, {
        scenes,
        timeSec: sampleSec,
        topicTitle,
        overlay: 'none',
        includeBrandMark: false,
      });
    });
    return () => { active = false; };
  }, [scenes, topicTitle]);

  return (
    <canvas
      ref={canvasRef}
      width={270}
      height={480}
      className="w-[112px] h-[200px] rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[#0E1117] shadow-[var(--shadow-2)] shrink-0 block"
    />
  );
}

function formatUpdatedDate(raw?: string): string {
  if (!raw) return 'recently';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleDateString() : 'recently';
}

export function VideoCatalogue({
  topics,
  pillars,
  runs,
  monetization,
  banList,
  platformReadiness,
  onUpdateMonetization,
  onUpdateTopicTelemetry,
  onRecordTopicReceipts,
  onOpenPublishingAdmin,
  onUploadExternalVideo,
  onOpenTopicInStage,
  onOpenQueue,
  onPullNextQueued,
  scheduleByTopic,
  onScheduleTopic,
  onDeleteTopic,
}: VideoCatalogueProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pillarFilter, setPillarFilter] = useState<number | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<CatalogueFilter>('all');
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  const [formatFilter, setFormatFilter] = useState<VideoFormat | 'all'>('all');
  const [sortBy, setSortBy] = useState<CatalogueSort>('recent');
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [artifactsByCode, setArtifactsByCode] = useState<Record<string, RenderArtifactInfo[]>>({});
  const [editingTopicId, setEditingTopicId] = useState<number | null>(null);
  const [publishingTopicId, setPublishingTopicId] = useState<number | null>(null);
  const [monetizationModalOpen, setMonetizationModalOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);

  const readyPlatforms = useMemo(
    () =>
      (['youtube', 'tiktok', 'instagram', 'facebook'] as PublishPlatformId[]).filter((id) =>
        Boolean(platformReadiness?.[id]),
      ),
    [platformReadiness],
  );

  // Same shared per-tab publish keys as Stage 5, so publishing from either place is one attempt (C-WR-06).

  const handleQuickPublishAll = async (entry: CatalogueEntry, filename: string) => {
    const pkg = entry.run.stage5?.package;
    if (!pkg || readyPlatforms.length === 0) return;
    setPublishingTopicId(entry.topic.id);
    const attempt = publishAttemptId('all', entry.topic.id, readyPlatforms, filename);
    try {
      const { results, receiptsRecorded } = await publishToAllPlatforms(
        {
          topicCode: entry.topic.topicCode,
          filename,
          package: pkg,
          durationSec: entry.durationSec || undefined,
          platforms: readyPlatforms,
          topicId: entry.topic.id,
        },
        { idempotencyKey: publishAttemptKey(attempt) },
      );
      settlePublishAttempt(attempt);
      if (receiptsRecorded === false) {
        pushToast('Published, but the studio could not save the receipt. Tell an operator and quote this correlation id.', 'default', {
          correlationId: results.find((r) => r.correlationId)?.correlationId,
        });
      }
      const receipts = results.flatMap((r) => (r.ok && r.receipt ? [r.receipt] : []));
      const failures = results.filter((r) => !r.ok);
      if (receipts.length > 0) {
        onRecordTopicReceipts(entry.topic.id, receipts);
      }
      if (failures.length === 0) {
        pushToast(
          `Uploaded #${entry.topic.topicCode} to ${receipts.length} connected platform${receipts.length === 1 ? '' : 's'}.`,
          'success',
        );
      } else {
        pushToast(
          `#${entry.topic.topicCode}: ${receipts.length}/${results.length} uploaded. Open Stage 5 for details.`,
          receipts.length > 0 ? 'default' : 'error',
        );
      }
    } catch (err) {
      settlePublishAttempt(attempt, err);
      const pending = publishPendingMessage(err);
      if (pending) pushToast(pending, 'error', { correlationId: errorReference(err) });
      else pushErrorToast(err, 'Publishing failed.');
    } finally {
      setPublishingTopicId(null);
    }
  };
  const [previewModal, setPreviewModal] = useState<{
    entry: CatalogueEntry;
    videoUrl: string;
    filename: string;
  } | null>(null);

  const previewDialogRef = useRef<HTMLDivElement>(null);
  const previewCloseRef = useRef<HTMLButtonElement>(null);

  useFocusTrap({
    active: Boolean(previewModal),
    containerRef: previewDialogRef,
    onEscape: () => setPreviewModal(null),
    initialFocusRef: previewCloseRef,
  });

  const summary = useMemo(
    () => buildCatalogueSummary({ topics, pillars, runs, monetization, banList }),
    [topics, pillars, runs, monetization, banList],
  );

  const nextQueued = useMemo(() => getNextQueuedTopic(topics), [topics]);

  const runsSignature = useMemo(
    () => summary.entries.map((e) => `${e.topic.topicCode}:${e.run.updatedAt}`).join(','),
    [summary.entries],
  );

  // Fetch all saved disk renders in one batched request
  useEffect(() => {
    let active = true;
    void fetchAllTopicArtifacts().then((indexed) => {
      if (active) setArtifactsByCode(indexed);
    });
    return () => {
      active = false;
    };
  }, [runsSignature]);

  const resolvePlayableMp4 = (entry: CatalogueEntry): { url: string; filename: string } | null => {
    if (entry.run.stage4?.masterRender?.downloadUrl) {
      return {
        url: entry.run.stage4.masterRender.downloadUrl,
        filename: entry.run.stage4.masterRender.filename,
      };
    }
    const disk = artifactsByCode[entry.topic.topicCode] ?? [];
    const videoFile = disk.find((a) => /\.(mp4|webm|mov|m4v|mkv)$/i.test(a.filename));
    if (videoFile) return { url: videoFile.downloadUrl, filename: videoFile.filename };
    return null;
  };

  const renderedCountWithDisk = useMemo(
    () => summary.entries.filter((e) => Boolean(resolvePlayableMp4(e))).length,
    [summary.entries, artifactsByCode],
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = summary.entries.filter((entry) => {
      if (pillarFilter !== 'all' && entry.topic.pillarId !== pillarFilter) return false;
      if (formatFilter !== 'all' && entry.run.format !== formatFilter) return false;
      if (originFilter === 'external' && !entry.isExternal) return false;
      if (originFilter === 'pipeline' && entry.isExternal) return false;
      if (statusFilter === 'published' && !entry.isPublished) return false;
      if (statusFilter === 'rendered' && !resolvePlayableMp4(entry)) return false;
      if (statusFilter === 'in-progress' && entry.isPublished) return false;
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
      sorted.sort((a, b) => b.avgHold3sPct - a.avgHold3sPct);
    } else if (sortBy === 'topic') {
      sorted.sort((a, b) => a.topic.id - b.topic.id);
    } else {
      sorted.sort((a, b) => (b.run.updatedAt || '').localeCompare(a.run.updatedAt || ''));
    }
    return sorted;
  }, [summary.entries, searchQuery, pillarFilter, originFilter, statusFilter, formatFilter, sortBy, artifactsByCode]);

  const handleExportCsv = () => {
    const entriesWithDisk = filteredEntries.map((entry) =>
      entry.hasMasterMp4 || !resolvePlayableMp4(entry)
        ? entry
        : { ...entry, hasMasterMp4: true },
    );
    const csv = buildCatalogueCsv(entriesWithDisk);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mustangmation-catalogue-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`Exported ${filteredEntries.length} video(s) to CSV.`, 'success');
  };

  const handleInlineMetricChange = (
    entry: CatalogueEntry,
    platform: PlatformTelemetryRow['platform'],
    field: 'views48h' | 'holdRate3sPct' | 'passRate5sPct' | 'avgViewedPct' | 'shares',
    rawValue: number,
  ) => {
    const rows = entry.run.stage5?.telemetry;
    if (!rows) return;
    const clamped = Number.isFinite(rawValue) ? Math.max(0, rawValue) : 0;
    const bounded =
      field === 'holdRate3sPct' || field === 'passRate5sPct'
        ? Math.min(100, clamped)
        : field === 'avgViewedPct'
          ? Math.min(500, clamped)
          : Math.round(clamped);
    const nextRows = rows.map((row) =>
      row.platform === platform
        ? { ...row, [field]: bounded, simulated: false }
        : row,
    );
    onUpdateTopicTelemetry(entry.topic.id, nextRows);
  };

  const fbFastTrackReady = summary.platformAggregates.some(
    (p) => p.platform === 'FB Reels' && p.gateStatus === 'eligible',
  );

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Library & performance
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Video Catalogue
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Review every generated episode, watch rendered 9:16 masters, and track 48-hour cross-platform retention and monetization readiness across TikTok, Instagram Reels, YouTube Shorts, and Facebook Reels.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredEntries.length === 0}
            className="btn btn-outline"
          >
            <Download className="size-4" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => setUploadModalOpen(true)}
            className="btn btn-secondary"
          >
            <Upload className="size-4" />
            Upload video
          </button>
          {summary.entries.length > 0 &&
            (nextQueued ? (
              <button type="button" onClick={onPullNextQueued} className="btn btn-primary">
                Produce next seed (<span className="ember-data">#{nextQueued.topicCode}</span>)
                <ArrowRight className="size-4" />
              </button>
            ) : (
              <button type="button" onClick={onOpenQueue} className="btn btn-primary">
                Open topic queue
                <ArrowRight className="size-4" />
              </button>
            ))}
        </div>
      </div>

      {summary.hasSimulatedTelemetry && (
        <div role="status" className="ember-alert ember-alert-warning">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <p className="text-sm">
            Catalogue totals currently include simulated sample telemetry. Use <strong>Edit 48h stats</strong> on any card below (or Stage 5) to enter live platform analytics.
          </p>
        </div>
      )}

      {/* Top 4 KPI Stat Cards */}
      <section aria-label="Catalogue summary metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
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
            {summary.avgHold3sPct}%
          </p>
          <p className="mt-2 text-xs ember-data text-[var(--color-on-surface-variant)]">
            {summary.avgPass5sPct}% 5s pass · {summary.avgViewedPct}% avg viewed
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
              All-Platform Performance & Monetization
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
                      {plat.avgHold3sPct}%
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">5s Pass</dt>
                    <dd className="ember-data font-semibold text-[var(--color-on-surface)]">
                      {plat.avgPass5sPct}%
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">Avg Viewed</dt>
                    <dd className="ember-data font-semibold text-[var(--color-on-surface)]">
                      {plat.avgViewedPct}%
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-on-surface-variant)]">Shares / 1K</dt>
                    <dd className="ember-data font-semibold text-[var(--color-primary-strong)]">
                      {plat.sharesPer1k.toFixed(1)}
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

      {/* Filter, Sort & View Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="relative w-full sm:w-64">
            <Search className="size-4 text-[var(--color-on-surface-variant)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search videos, pillars, asset ID…"
              aria-label="Search generated videos"
              className="field-input pl-9"
            />
          </div>

          <select
            value={pillarFilter === 'all' ? 'all' : String(pillarFilter)}
            onChange={(e) =>
              setPillarFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            aria-label="Filter catalogue by pillar"
            className="field-select w-full sm:w-auto sm:max-w-[220px]"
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
            aria-label="Filter catalogue by format"
            className="field-select w-full sm:w-auto"
          >
            <option value="all">All formats</option>
            <option value="crosspost-65s">62–68s Cross-Post Master</option>
            <option value="rapid-30s">30s Four-Beat Rapid</option>
          </select>

          <select
            value={originFilter}
            onChange={(e) => setOriginFilter(e.target.value as OriginFilter)}
            aria-label="Filter catalogue by source"
            className="field-select w-full sm:w-auto"
          >
            <option value="all">All sources</option>
            <option value="pipeline">Studio pipeline</option>
            <option value="external">External uploads</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as CatalogueSort)}
            aria-label="Sort generated videos"
            className="field-select w-full sm:w-auto"
          >
            <option value="recent">Sort: Most recent</option>
            <option value="views">Sort: Highest 48h views</option>
            <option value="retention">Sort: Best 3s hold</option>
            <option value="topic">Sort: Topic ID</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div role="group" aria-label="Filter by completion status" className="ember-segmented">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'published', label: 'Published' },
                { id: 'rendered', label: 'MP4 Ready' },
                { id: 'in-progress', label: 'In Progress' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={statusFilter === opt.id}
                onClick={() => setStatusFilter(opt.id)}
                className={`ember-segmented-btn ${
                  statusFilter === opt.id ? 'ember-segmented-btn-active' : ''
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div role="group" aria-label="Catalogue view mode" className="ember-segmented">
            <button
              type="button"
              aria-pressed={viewMode === 'cards'}
              onClick={() => setViewMode('cards')}
              className={`ember-segmented-btn inline-flex items-center gap-1.5 ${
                viewMode === 'cards' ? 'ember-segmented-btn-active' : ''
              }`}
            >
              <LayoutGrid className="size-3.5" />
              Cards
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
              className={`ember-segmented-btn inline-flex items-center gap-1.5 ${
                viewMode === 'table' ? 'ember-segmented-btn-active' : ''
              }`}
            >
              <List className="size-3.5" />
              Table
            </button>
          </div>
        </div>
      </div>

      {/* Empty States */}
      {summary.entries.length === 0 ? (
        <div className="ember-card p-12 text-center">
          <Film className="size-8 text-[var(--color-on-surface-variant)] mx-auto" />
          <h2 className="mt-3 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            No generated content yet
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
            Upload an externally produced video or select a topic from Stage 1 to start a pipeline run. Every episode appears here with playback, FFprobe QA, and multi-platform analytics.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setUploadModalOpen(true)}
              className="btn btn-primary"
            >
              <Upload className="size-4" />
              Upload external video
            </button>
            <button type="button" onClick={onOpenQueue} className="btn btn-outline">
              Open Stage 1 topic queue
            </button>
          </div>
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="ember-card p-12 text-center">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            No videos match the active filters
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
            Clear your search query or switch filters to see all {summary.entries.length} generated episode(s).
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setPillarFilter('all');
              setOriginFilter('all');
              setStatusFilter('all');
              setFormatFilter('all');
            }}
            className="btn btn-outline mt-4"
          >
            Reset filters
          </button>
        </div>
      ) : viewMode === 'cards' ? (
        /* Detailed Cards View */
        <div className="space-y-4">
          {filteredEntries.map((entry) => {
            const playable = resolvePlayableMp4(entry);
            const statusBadge = STATUS_BADGE[entry.topic.status];
            const scenes = entry.run.stage3?.scenes ?? [];
            const uploadedStill = externalMasterStillUrl(entry.run, 1.5);
            const isEditingStats = editingTopicId === entry.topic.id;

            return (
              <article
                key={entry.topic.id}
                className="ember-card p-6 flex flex-col lg:flex-row gap-6"
              >
                {/* Left: 9:16 Preview Thumbnail (canvas or uploaded video poster) */}
                <div className="flex flex-row lg:flex-col items-center gap-3 shrink-0">
                  {scenes.length > 0 && !uploadedStill ? (
                    <CatalogueThumbnailCanvas
                      scenes={scenes}
                      topicTitle={entry.topic.title}
                    />
                  ) : uploadedStill || playable ? (
                    <video
                      src={uploadedStill ?? `${playable?.url}#t=0.5`}
                      muted
                      playsInline
                      preload="metadata"
                      aria-label={`Preview frame for ${entry.topic.title}`}
                      className="w-[112px] h-[200px] rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[#0E1117] object-cover shadow-[var(--shadow-2)] shrink-0 block"
                    />
                  ) : (
                    <div className="w-[112px] h-[200px] rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex flex-col items-center justify-center p-3 text-center gap-2 shrink-0">
                      <Film className="size-6 text-[var(--color-on-surface-variant)]" />
                      <span className="text-xs text-[var(--color-on-surface-variant)]">
                        Script only
                      </span>
                    </div>
                  )}

                  {playable && (
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewModal({
                          entry,
                          videoUrl: playable.url,
                          filename: playable.filename,
                        })
                      }
                      className="btn btn-secondary btn-sm w-auto lg:w-full"
                    >
                      <Play className="size-3.5 fill-current" />
                      Watch video
                    </button>
                  )}
                </div>

                {/* Right: Metadata, Stage Pills, Cross-Platform Stats & Actions */}
                <div className="flex-1 min-w-0 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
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
                        {entry.isExternal && (
                          <span className="ember-badge ember-badge-info">
                            {entry.externalSourceTool ? `External · ${entry.externalSourceTool}` : 'External upload'}
                          </span>
                        )}
                        {entry.topic.archived && (
                          <span className="ember-badge ember-badge-neutral">Archived</span>
                        )}
                        {entry.topic.isSampleRun && (
                          <span className="ember-badge ember-badge-brand">Sample run</span>
                        )}
                        {entry.hasSimulatedTelemetry && (
                          <span className="ember-badge ember-badge-warning">Simulated stats</span>
                        )}
                      </div>

                      <h3 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                        {entry.topic.title}
                      </h3>

                      <p className="text-xs text-[var(--color-on-surface-variant)]">
                        {entry.pillar ? `Pillar ${entry.pillar.code} · ${entry.pillar.name}` : 'Unassigned pillar'}
                        {entry.run.stage4?.manifest.asset_id && (
                          <>
                            {' · '}
                            <code className="font-mono text-[var(--color-on-surface)]">
                              {entry.run.stage4.manifest.asset_id}
                            </code>
                          </>
                        )}
                      </p>
                    </div>

                    {/* Rollup Totals Pill Block */}
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-4 shrink-0 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-4 py-2.5">
                      <div>
                        <p className="text-[11px] text-[var(--color-on-surface-variant)]">48h Views</p>
                        <p className="ember-data text-base font-bold text-[var(--color-on-surface)]">
                          {formatCompactNumber(entry.totalViews48h)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[var(--color-on-surface-variant)]">3s Hold</p>
                        <p className="ember-data text-base font-bold text-[var(--color-success)]">
                          {entry.avgHold3sPct}%
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[var(--color-on-surface-variant)]">Est. Direct</p>
                        <p className="ember-data text-base font-bold text-[var(--color-on-surface)]">
                          {formatCurrencyRange(entry.estRevenueLow, entry.estRevenueHigh)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Pipeline Readiness Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {(entry.isExternal && !entry.hasScript && !entry.hasStoryboard
                        ? [
                            { label: 'External upload', ok: true },
                            {
                              label: playable
                                ? entry.masterQaPassed
                                  ? 'FFprobe QA 6/6'
                                  : 'File audited (review QA)'
                                : 'File missing',
                              ok: Boolean(playable && entry.masterQaPassed),
                            },
                            {
                              label: entry.run.stage4?.youtubeUnlistedVerified
                                ? 'Unlisted verified'
                                : 'Unlisted check pending',
                              ok: Boolean(entry.run.stage4?.youtubeUnlistedVerified),
                            },
                            { label: '48h analytics ready', ok: entry.hasPublishPackage },
                          ]
                        : [
                            { label: 'Script', ok: entry.hasScript },
                            {
                              label: entry.storyboardApproved ? 'Storyboard approved' : 'Storyboard',
                              ok: entry.hasStoryboard,
                            },
                            { label: 'Voiceover', ok: entry.hasVoiceover },
                            {
                              label: playable
                                ? entry.masterQaPassed
                                  ? 'MP4 QA 6/6'
                                  : 'Video ready'
                                : 'MP4 pending',
                              ok: Boolean(playable),
                            },
                            { label: 'Publish package', ok: entry.hasPublishPackage },
                          ]
                      ).map((step) => (
                        <span
                          key={step.label}
                          className={`ember-badge ${
                            step.ok ? 'ember-badge-success' : 'ember-badge-neutral'
                          }`}
                        >
                          {step.ok && <CheckCircle2 className="size-3" />}
                          {step.label}
                        </span>
                      ))}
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
                  </div>

                  {/* Per-Platform Performance & Monetization Mini-Table (with inline quick-edit) */}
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
                                          Number(e.target.value),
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
                                      value={plat.holdRate3sPct}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'holdRate3sPct',
                                          Number(e.target.value),
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-16 text-right text-xs"
                                    />
                                  ) : (
                                    `${plat.holdRate3sPct}%`
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right text-[var(--color-on-surface)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      max={100}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} 5s pass percent`}
                                      value={plat.passRate5sPct}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'passRate5sPct',
                                          Number(e.target.value),
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-16 text-right text-xs"
                                    />
                                  ) : (
                                    `${plat.passRate5sPct}%`
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right text-[var(--color-on-surface)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      max={500}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} avg viewed percent`}
                                      value={plat.avgViewedPct}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'avgViewedPct',
                                          Number(e.target.value),
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-16 text-right text-xs"
                                    />
                                  ) : (
                                    `${plat.avgViewedPct}%`
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right font-semibold text-[var(--color-primary-strong)]">
                                  {isEditingStats ? (
                                    <input
                                      type="number"
                                      min={0}
                                      aria-label={`Topic ${entry.topic.topicCode} ${plat.platform} shares`}
                                      value={plat.shares}
                                      onChange={(e) =>
                                        handleInlineMetricChange(
                                          entry,
                                          plat.platform,
                                          'shares',
                                          Number(e.target.value),
                                        )
                                      }
                                      className="field-input ember-data min-h-[30px] py-1 px-2 w-20 text-right text-xs"
                                    />
                                  ) : (
                                    plat.sharesPer1k.toFixed(1)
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

                  {/* Saved Direct-Upload Receipts Strip */}
                  {entry.run.stage5?.receipts && entry.run.stage5.receipts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {entry.run.stage5.receipts.slice(0, 4).map((r) =>
                        r.url ? (
                          <a
                            key={r.id}
                            href={r.url}
                            target="_blank"
                            rel="noreferrer"
                            className="ember-badge ember-badge-success inline-flex items-center gap-1 hover:underline"
                          >
                            {r.platform} · {r.status === 'unlisted_checking' ? 'Unlisted' : r.status}
                            <ExternalLink className="size-3" />
                          </a>
                        ) : (
                          <span key={r.id} className="ember-badge ember-badge-info">
                            {r.platform} · {r.status === 'unlisted_checking' ? 'Unlisted' : r.status}
                          </span>
                        ),
                      )}
                    </div>
                  )}

                  {/* Card Footer Actions */}
                  <div className="pt-3 border-t border-[var(--color-outline-variant)] flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs ember-data text-[var(--color-on-surface-variant)]">
                      Updated {formatUpdatedDate(entry.run.updatedAt)}
                      {entry.qaTotalCount > 0 && ` · Content QA ${entry.qaPassedCount}/${entry.qaTotalCount}`}
                    </span>

                    <div className="flex flex-wrap items-center gap-2">
                      {playable && entry.run.stage5 && (
                        readyPlatforms.length > 0 ? (
                          <CatalogueQuickPublishButton
                            topicId={entry.topic.id}
                            run={entry.run}
                            readyCount={readyPlatforms.length}
                            uploading={publishingTopicId === entry.topic.id}
                            disabled={publishingTopicId !== null}
                            onPublish={() => void handleQuickPublishAll(entry, playable.filename)}
                          />
                        ) : onOpenPublishingAdmin ? (
                          <button
                            type="button"
                            onClick={onOpenPublishingAdmin}
                            className="btn btn-outline btn-sm"
                          >
                            <Send className="size-3.5" />
                            Connect platforms
                          </button>
                        ) : null
                      )}
                      {playable && (
                        <a
                          href={playable.url}
                          download={playable.filename}
                          className="btn btn-outline btn-sm"
                        >
                          <Download className="size-3.5" />
                          Download MP4
                        </a>
                      )}
                      {onScheduleTopic && (() => {
                        const slot = scheduleByTopic?.[entry.topic.id];
                        return (
                          <button
                            type="button"
                            onClick={() => onScheduleTopic(entry.topic.id, slot)}
                            className={`btn btn-outline btn-sm ${slot ? 'border-[var(--color-primary-strong)]/40 text-[var(--color-primary-strong)]' : ''}`}
                          >
                            <Calendar className="size-3.5" />
                            {slot
                              ? new Date(slot.estimatedPublishAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                              : 'Schedule'}
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => onOpenTopicInStage(entry.topic.id, 4)}
                        className="btn btn-outline btn-sm"
                      >
                        Stage 4 Producer
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenTopicInStage(entry.topic.id, 5)}
                        className="btn btn-outline btn-sm"
                      >
                        Stage 5 Analytics
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenTopicInStage(entry.topic.id, 2)}
                        className="btn btn-ghost btn-sm"
                      >
                        Script
                      </button>
                      {onDeleteTopic && (
                        <button
                          type="button"
                          onClick={() => onDeleteTopic(entry.topic)}
                          aria-label={`Delete Topic #${entry.topic.topicCode}`}
                          title="Delete topic"
                          className="btn btn-outline btn-sm text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35 hover:border-[var(--color-error)]/40"
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* High-Density Responsive Table View (AI Canvas Andromeda DataTable bridged to Emberline) */
        (() => {
          const entryById = new Map(filteredEntries.map((e) => [e.topic.id, e]));
          return (
            <div className="ember-card overflow-hidden">
              <DataTable
                tableLayout="auto"
                rows={filteredEntries.map((entry) => {
                  const statusBadge = STATUS_BADGE[entry.topic.status];
                  return {
                    id: entry.topic.id,
                    topicCode: `#${entry.topic.topicCode}`,
                    episode: entry.topic.title,
                    format: `${entry.run.format === 'rapid-30s' ? '30s Rapid' : '62–68s Master'}${entry.durationSec > 0 ? ` (${entry.durationSec.toFixed(1)}s)` : ''}`,
                    status: statusBadge.text,
                    views: formatCompactNumber(entry.totalViews48h),
                    hold3s: `${entry.avgHold3sPct}%`,
                    avgViewed: `${entry.avgViewedPct}%`,
                    shares1k: entry.sharesPer1k.toFixed(1),
                    revenue: formatCurrencyRange(entry.estRevenueLow, entry.estRevenueHigh),
                  };
                })}
                getRowKey={(row) => Number(row.id)}
                selectedRowKey=""
                onRowClick={(row) => {
                  const id = Number(row.id);
                  if (entryById.has(id)) onOpenTopicInStage(id, 5);
                }}
                columns={[
                  {
                    key: 'topicCode',
                    header: 'ID',
                    fitContent: true,
                    color: 'var(--color-primary-strong)',
                    hideBelow: 'md',
                    fold: 'meta',
                  },
                  {
                    key: 'episode',
                    header: 'Episode & Pillar',
                    primary: true,
                    minWidth: 160,
                    color: 'var(--color-on-surface)',
                    render: (row) => {
                      const entry = entryById.get(Number(row.id));
                      if (!entry) return row.episode;
                      return (
                        <div className="min-w-0 pr-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-[var(--color-on-surface)] truncate">
                              {entry.topic.title}
                            </span>
                            {entry.isExternal && (
                              <span className="ember-badge ember-badge-info min-h-[20px] px-1.5 text-[11px] shrink-0">
                                External
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[var(--color-on-surface-variant)] truncate">
                            {entry.pillar ? `P${entry.pillar.code} · ${entry.pillar.name}` : '—'}
                          </p>
                        </div>
                      );
                    },
                  },
                  {
                    key: 'format',
                    header: 'Format',
                    width: 152,
                    hideBelow: 'md',
                    fold: 'meta',
                  },
                  {
                    key: 'status',
                    header: 'Status',
                    width: 108,
                    hideBelow: 'md',
                    fold: 'meta',
                    render: (row) => {
                      const entry = entryById.get(Number(row.id));
                      const cls = entry ? STATUS_BADGE[entry.topic.status].cls : 'ember-badge-neutral';
                      return <span className={`ember-badge ${cls}`}>{row.status}</span>;
                    },
                  },
                  {
                    key: 'views',
                    header: '48h Views',
                    width: 88,
                    align: 'right',
                    color: 'var(--color-on-surface)',
                    hideBelow: 'md',
                    fold: 'info',
                  },
                  {
                    key: 'hold3s',
                    header: '3s Hold',
                    width: 76,
                    align: 'right',
                    color: 'var(--color-success)',
                    hideBelow: 'md',
                    fold: 'info',
                  },
                  {
                    key: 'avgViewed',
                    header: 'Avg Viewed',
                    width: 92,
                    align: 'right',
                    hideBelow: 'md',
                    fold: 'info',
                  },
                  {
                    key: 'shares1k',
                    header: 'Shares/1K',
                    width: 86,
                    align: 'right',
                    color: 'var(--color-primary-strong)',
                    hideBelow: 'md',
                    fold: 'info',
                  },
                  {
                    key: 'revenue',
                    header: 'Est. Rev',
                    width: 92,
                    align: 'right',
                    color: 'var(--color-on-surface)',
                    hideBelow: 'md',
                    fold: 'info',
                  },
                  {
                    key: 'actions',
                    header: 'Actions',
                    fitContent: true,
                    align: 'right',
                    render: (row) => {
                      const entry = entryById.get(Number(row.id));
                      if (!entry) return null;
                      const playable = resolvePlayableMp4(entry);
                      return (
                        <div
                          className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {playable && (
                            <button
                              type="button"
                              aria-label={`Watch #${entry.topic.topicCode}`}
                              onClick={() =>
                                setPreviewModal({
                                  entry,
                                  videoUrl: playable.url,
                                  filename: playable.filename,
                                })
                              }
                              className="btn btn-secondary btn-sm px-2 sm:px-2.5"
                            >
                              <Play className="size-3.5 fill-current" />
                              <span className="hidden sm:inline">Watch</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenTopicInStage(entry.topic.id, 5)}
                            className="btn btn-outline btn-sm px-2 sm:px-2.5"
                          >
                            <span className="sm:hidden">Open</span>
                            <span className="hidden sm:inline">Analytics</span>
                          </button>
                          {onDeleteTopic && (
                            <button
                              type="button"
                              onClick={() => onDeleteTopic(entry.topic)}
                              aria-label={`Delete Topic #${entry.topic.topicCode}`}
                              title="Delete topic"
                              className="btn-icon btn-icon-sm text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35"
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
            </div>
          );
        })()
      )}

      {/* Editable Account Monetization Thresholds Modal */}
      <MonetizationProfileModal
        open={monetizationModalOpen}
        profile={monetization}
        onSave={onUpdateMonetization}
        onClose={() => setMonetizationModalOpen(false)}
      />

      {/* External Video Upload Modal */}
      <UploadVideoModal
        open={uploadModalOpen}
        topics={topics}
        pillars={pillars}
        defaultMode="new"
        onComplete={onUploadExternalVideo}
        onClose={() => setUploadModalOpen(false)}
      />

      {/* Rendered MP4 Preview Modal */}
      {previewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="catalogue-preview-title"
          className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPreviewModal(null);
          }}
        >
          <div ref={previewDialogRef} className="ember-modal w-full max-w-[540px] space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="ember-overline text-[var(--color-primary-strong)] ember-data">
                  Topic #{previewModal.entry.topic.topicCode} · Rendered Master
                </p>
                <h2
                  id="catalogue-preview-title"
                  className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
                >
                  {previewModal.entry.topic.title}
                </h2>
              </div>
              <button
                ref={previewCloseRef}
                type="button"
                onClick={() => setPreviewModal(null)}
                aria-label="Close video preview"
                title="Close video preview"
                className="btn-icon btn-icon-sm shrink-0"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex justify-center rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117] p-2">
              <video
                src={previewModal.videoUrl}
                controls
                playsInline
                className="max-h-[60vh] max-w-full rounded-[var(--radius-lg)]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-outline-variant)]">
              <code className="font-mono text-xs text-[var(--color-on-surface-variant)] truncate">
                {previewModal.filename}
              </code>
              <div className="flex items-center gap-2">
                <a
                  href={previewModal.videoUrl}
                  download={previewModal.filename}
                  className="btn btn-outline btn-sm"
                >
                  <Download className="size-3.5" />
                  Download MP4
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const id = previewModal.entry.topic.id;
                    setPreviewModal(null);
                    onOpenTopicInStage(id, 4);
                  }}
                  className="btn btn-primary btn-sm"
                >
                  Open in Stage 4
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
