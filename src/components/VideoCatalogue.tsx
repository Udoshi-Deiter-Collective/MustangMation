import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  LayoutGrid,
  List,
  Play,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublicationScheduleSlot } from '../types/calendar';
import type {
  ContentPillar,
  MonetizationProfile,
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
import { CatalogueQuickPublishButton } from './CatalogueQuickPublishButton';
import { UploadVideoModal, type ExternalUploadCompletion } from './UploadVideoModal';
import { DataTable } from './aicanvas/andromeda/components/DataTable';

interface VideoCatalogueProps {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  monetization: MonetizationProfile;
  banList: string[];
  platformReadiness?: Record<PublishPlatformId, boolean>;
  onRecordTopicReceipts: (topicId: number, receipts: PublishReceipt[]) => void;
  onOpenPublishingAdmin?: () => void;
  onUploadExternalVideo: (result: ExternalUploadCompletion) => void;
  onOpenTopicInStage: (topicId: number, stage: 2 | 3 | 4 | 5) => void;
  onOpenQueue: () => void;
  onOpenAnalytics?: () => void;
  onPullNextQueued: () => void;
  scheduleByTopic?: Record<number, PublicationScheduleSlot>;
  onScheduleTopic?: (topicId: number, slot?: PublicationScheduleSlot) => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

type CatalogueFilter = 'all' | 'published' | 'rendered' | 'in-progress';
type OriginFilter = 'all' | 'pipeline' | 'external';
type CatalogueSort = 'recent' | 'topic';
type ViewMode = 'cards' | 'table';

const STATUS_BADGE: Record<TopicStatus, { text: string; cls: string }> = {
  queued: { text: 'Queued', cls: 'ember-badge-neutral' },
  scripting: { text: 'Scripting', cls: 'ember-badge-warning' },
  storyboard: { text: 'Storyboard', cls: 'ember-badge-info' },
  producing: { text: 'Producing', cls: 'ember-badge-brand' },
  published: { text: 'Published', cls: 'ember-badge-success' },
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
  onRecordTopicReceipts,
  onOpenPublishingAdmin,
  onUploadExternalVideo,
  onOpenTopicInStage,
  onOpenQueue,
  onOpenAnalytics,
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
  const [publishingTopicId, setPublishingTopicId] = useState<number | null>(null);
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
    if (sortBy === 'topic') {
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

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Library &amp; performance
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Video Catalogue
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Browse every generated or uploaded episode, preview and download rendered 9:16 masters, schedule releases, or publish directly to connected platforms.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenAnalytics && (
            <button
              type="button"
              onClick={onOpenAnalytics}
              className="btn btn-outline"
            >
              <BarChart3 className="size-4" />
              Analytics
            </button>
          )}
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

      {/* Empty States & Video List */}
      {summary.entries.length === 0 ? (
        <div className="ember-card p-12 text-center">
          <Film className="size-8 text-[var(--color-on-surface-variant)] mx-auto" />
          <h2 className="mt-3 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            No generated content yet
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
            Upload an externally produced video or select a topic from Stage 1 to start a pipeline run. Every episode appears here with playback, FFprobe QA, and direct publishing.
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

            return (
              <article
                key={entry.topic.id}
                className="ember-card p-6 flex flex-col lg:flex-row gap-6"
              >
                {/* Left: 9:16 Preview Thumbnail (video frame when an MP4 exists, otherwise storyboard canvas) */}
                <div className="flex flex-row lg:flex-col items-center gap-3 shrink-0">
                  {uploadedStill || playable ? (
                    <video
                      key={uploadedStill ?? playable?.url}
                      src={uploadedStill ?? `${playable?.url}#t=1.50`}
                      muted
                      playsInline
                      preload="metadata"
                      aria-label={`Preview frame for ${entry.topic.title}`}
                      className="w-[112px] h-[200px] rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[#0E1117] object-cover shadow-[var(--shadow-2)] shrink-0 block"
                    />
                  ) : scenes.length > 0 ? (
                    <CatalogueThumbnailCanvas
                      scenes={scenes}
                      topicTitle={entry.topic.title}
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

                {/* Right: Metadata, Stage Readiness, Receipts & Actions */}
                <div className="flex-1 min-w-0 flex flex-col justify-between gap-4">
                  <div className="space-y-4">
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

                    {/* Pipeline Readiness Strip */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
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
                            { label: 'Publish package', ok: entry.hasPublishPackage },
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
                  </div>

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
                        Stage 5 Publish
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
                  const playable = resolvePlayableMp4(entry);
                  const masterLabel = playable
                    ? entry.masterQaPassed
                      ? 'MP4 QA 6/6'
                      : 'MP4 Ready'
                    : 'Pending';
                  return {
                    id: entry.topic.id,
                    topicCode: `#${entry.topic.topicCode}`,
                    episode: entry.topic.title,
                    format: `${entry.run.format === 'rapid-30s' ? '30s Rapid' : '62–68s Master'}${entry.durationSec > 0 ? ` (${entry.durationSec.toFixed(1)}s)` : ''}`,
                    status: statusBadge.text,
                    master: masterLabel,
                    updated: formatUpdatedDate(entry.run.updatedAt),
                  };
                })}
                getRowKey={(row) => Number(row.id)}
                selectedRowKey=""
                onRowClick={(row) => {
                  const id = Number(row.id);
                  if (entryById.has(id)) onOpenTopicInStage(id, 4);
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
                    width: 156,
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
                    key: 'master',
                    header: 'Master',
                    width: 112,
                    hideBelow: 'md',
                    fold: 'info',
                    render: (row) => {
                      const entry = entryById.get(Number(row.id));
                      const playable = entry ? resolvePlayableMp4(entry) : null;
                      const cls = playable
                        ? entry?.masterQaPassed
                          ? 'ember-badge-success'
                          : 'ember-badge-info'
                        : 'ember-badge-neutral';
                      return <span className={`ember-badge ${cls}`}>{row.master}</span>;
                    },
                  },
                  {
                    key: 'updated',
                    header: 'Updated',
                    width: 104,
                    align: 'right',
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
                            onClick={() => onOpenTopicInStage(entry.topic.id, 4)}
                            className="btn btn-outline btn-sm px-2 sm:px-2.5"
                          >
                            <span className="sm:hidden">Open</span>
                            <span className="hidden sm:inline">Producer</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenTopicInStage(entry.topic.id, 5)}
                            className="btn btn-outline btn-sm px-2 sm:px-2.5 hidden sm:inline-flex"
                          >
                            Publish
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
