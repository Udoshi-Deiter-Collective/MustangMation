import { PublishMasterReview } from './PublishMasterReview';
import { PublishCopyEditor } from './PublishCopyEditor';
import { advertisingBrief, requiredLine } from '../campaign/direction';
import { postIssue, publishText } from '../utils/platformCopy';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  Send,
  Settings2,
  Trash2,
  Zap,
  AlertTriangle,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublicationScheduleSlot, SchedulingConfig } from '../types/calendar';
import type {
  PublishingPackage,
  PlatformTelemetryRow,
  ProductionRun,
  PublishReceipt,
  TopicItem,
} from '../types/pipeline';
import { classifyScheduleSlot, formatVariance } from '../utils/timelinessMetrics';
import {
  fetchTopicArtifacts,
  publishToAllPlatforms,
  publishToPlatform,
  type RenderArtifactInfo,
} from '../utils/apiClient';
import { computeTelemetryRates } from '../utils/feedbackEngine';
import { pushToast } from '../utils/toast';
import { announce } from '../utils/announce';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { publishAttemptId, publishAttemptKey, publishPendingMessage, settlePublishAttempt } from '../utils/publishAttempts';
import { ErrorReference } from './ErrorReference';
import {
  MASTER_CHECK_PENDING,
  masterPublishState,
} from '../utils/productionRun';
import { applyManualMetric, formatRetention, telemetrySource } from '../utils/telemetryRows';
import type { ClaimsDecision, TopicProvenance } from '../types/provenance';
import { notPublicWhenUploaded, publishSummary, publishDestination, type PublishDefaults } from '../utils/publishOutcome';
import { PlatformPublishCards, PublishNextStep, RECEIPT_STATUS_META } from './PlatformPublishCards';
import { ClaimsCheck } from './ClaimsCheck';
import { STAGE_PAGE, StageActionBar, StageActionButton } from './StageActionBar';
import { StageMenu } from './StageMenu';
import { NO_VIDEO, platformsLeft, stage5Action } from '../utils/stageActions';
import { PublishCheckpointDialog } from './PublishCheckpointDialog';
import { Stage5FeedbackDiff } from './Stage5FeedbackDiff';
import { Stage5TelemetryChart } from './Stage5TelemetryChart';

import { PLATFORM_LABELS, PublishDestinations } from './PublishDestinations';

interface Stage5PublisherMonitorProps {
  simple?: boolean;
  initialDestinations?: PublishPlatformId[];
  onSchedulePlatform?: (platform:PublishPlatformId) => void;
  onEditPackage?: (pkg: PublishingPackage) => void;
  provenance?: TopicProvenance | null;
  onDecideClaims: (decision: ClaimsDecision, revision: string) => Promise<void>;
  topic: TopicItem;
  run?: ProductionRun;
  platformReadiness?: Record<PublishPlatformId, boolean>;
  isGeneratingPackage: boolean;
  isGeneratingFeedback: boolean;
  error: ErrorNotice | null;
  onGeneratePackage: () => void;
  onInitializeManualStage5: () => void;
  onUpdateTelemetry: (rows: PlatformTelemetryRow[]) => void;
  onAnalyzeTelemetry: () => void;
  onApplyFeedbackAction: (actionId: string) => void;
  onApplyAllFeedback: () => void;
  onRecordReceipts: (receipts: PublishReceipt[]) => void;
  onOpenPublishingAdmin?: () => void;
  /** Publishing uses the signed-in user's own Zernio connection. */
  viaZernio?: boolean;
  publishDefaults?: PublishDefaults;
  /** Records that the YouTube copyright check was done. A note only: it never blocks publishing. */
  onSetYoutubeChecked: (checked: boolean) => void;
  canMarkPublished: boolean;
  onMarkPublished: () => void;
  topicSchedules?: PublicationScheduleSlot[];
  schedulingConfig?: SchedulingConfig;
  onOpenScheduleTopic?: (topicId: number, slot?: PublicationScheduleSlot) => void;
  onOpenCalendar?: () => void;
  onBack: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

export function Stage5PublisherMonitor({
  simple, initialDestinations, onEditPackage, onSchedulePlatform,
  provenance = null,
  onDecideClaims,
  topic,
  run,
  platformReadiness,
  isGeneratingPackage,
  isGeneratingFeedback,
  error,
  onGeneratePackage,
  onInitializeManualStage5,
  onUpdateTelemetry,
  onAnalyzeTelemetry,
  onApplyFeedbackAction,
  onApplyAllFeedback,
  onRecordReceipts,
  onOpenPublishingAdmin,
  viaZernio = false,
  publishDefaults,
  onSetYoutubeChecked,
  canMarkPublished,
  onMarkPublished,
  topicSchedules = [],
  schedulingConfig,
  onOpenScheduleTopic,
  onOpenCalendar,
  onBack,
  onDeleteTopic,
}: Stage5PublisherMonitorProps) {
  const stage5 = run?.stage5;
  const required = run?.stage4?.masterRender?.report.campaign?.disclosure || requiredLine(advertisingBrief(topic));
  const [diskArtifacts, setDiskArtifacts] = useState<RenderArtifactInfo[]>([]);
  const [publishingPlatform, setPublishingPlatform] = useState<PublishPlatformId | 'all' | null>(null);
  const editCopy = stage5 && onEditPackage && <PublishCopyEditor simple={simple} pkg={stage5.package} onEdit={onEditPackage}
    required={required} busy={publishingPlatform !== null || isGeneratingPackage}/>;
  const [checkpointTarget, setCheckpointTarget] = useState<PublishPlatformId | 'all' | null>(null);
  const [publishFeedback, setPublishFeedback] = useState<{ message: string; error: boolean; correlationId?: string; pending?: PublishReceipt[] } | null>(null);

  useEffect(() => {
    let active = true;
    void fetchTopicArtifacts(topic.topicCode).then((items) => {
      if (active) setDiskArtifacts(items);
    });
    return () => {
      active = false;
    };
  }, [topic.topicCode, run?.stage4?.masterRender?.filename]);

  const masterMp4Filename = useMemo(() => {
    if (run?.stage4?.masterRender?.filename) return run.stage4.masterRender.filename;
    const replaced = new Set((provenance?.versions ?? []).filter((v) => v.status !== 'active').map((v) => v.filename));
    const diskMp4 = diskArtifacts.find((a) => /\.mp4$/i.test(a.filename) && !replaced.has(a.filename));
    return diskMp4?.filename ?? null;
  }, [run?.stage4?.masterRender?.filename, diskArtifacts, provenance?.versions]);

  const readyPlatforms = useMemo(
    () =>
      (['youtube', 'tiktok', 'instagram', 'facebook'] as PublishPlatformId[]).filter((id) =>
        Boolean(platformReadiness?.[id]),
      ),
    [platformReadiness],
  );

  // Fail closed (P3 CR-02): publishing needs this topic's provenance loaded and a current master.
  const publishState = masterPublishState(run, topic.id, provenance);
  const masterIsCurrent = publishState.publishable;
  const blockedReason = !masterMp4Filename ? NO_VIDEO : publishState.reason;
  const master = run?.stage4?.masterRender;
  // A campaign or uploaded file reopened from the library needs a fresh choice. Native
  // productions start with every unsent channel, as before, and allow removing any.
  const [selected, setSelected] = useState<PublishPlatformId[] | null>(initialDestinations ?? null);
  const available = platformsLeft(readyPlatforms, stage5?.receipts);
  const destinations = selected ?? (simple || master?.report.campaign || master?.source === 'external-upload' ? [] : available);
  const platformsToPublish = available.filter(id => destinations.includes(id));
  const next = stage5Action({
    busy: isGeneratingPackage ? 'package' : publishingPlatform !== null ? 'publish' : null,
    hasPackage: Boolean(stage5),
    hasScript: Boolean(run?.stage2),
    published: topic.status === 'published',
    master: publishState,
    hasFile: masterMp4Filename !== null,
    canConnect: onOpenPublishingAdmin !== undefined,
    ready: readyPlatforms,
    left: platformsToPublish,
    available,
  });
  useEffect(() => {
    if (!publishingPlatform && checkpointTarget && (!masterIsCurrent || !stage5 ||
        (checkpointTarget === 'all' ? platformsToPublish.length === 0 : !readyPlatforms.includes(checkpointTarget)))) {
      setCheckpointTarget(null);
    }
  }, [publishingPlatform, checkpointTarget, masterIsCurrent, stage5, platformsToPublish.length, readyPlatforms]);
  const runNext = () => {
    switch (next.kind) {
      case 'create-package': return onGeneratePackage();
      case 'set-up': return onInitializeManualStage5();
      case 'open-stage4': return onBack();
      case 'connect': return onOpenPublishingAdmin?.();
      case 'publish': return setCheckpointTarget('all');
      case 'busy':
      case 'done': return undefined;
    }
  };

  const lastBlocked = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    // Silent on first mount; the visible text carries the first state. Only a later change is announced.
    if (lastBlocked.current !== undefined && blockedReason && blockedReason !== lastBlocked.current) announce(blockedReason, 'polite');
    lastBlocked.current = blockedReason;
  }, [blockedReason]);

  // Publish keys live in a shared per-tab store (also used by the Catalogue) and survive remounts; a key is kept
  // while its publish may still be running so a retry never posts twice (C-WR-06).

  const handlePublishSingle = async (platformId: PublishPlatformId) => {
    if (!stage5 || !masterMp4Filename || !masterIsCurrent) return;
    setPublishingPlatform(platformId);
    setPublishFeedback(null);
    const attempt = publishAttemptId('single', topic.id, [platformId], masterMp4Filename);
    try {
      const { receipt, receiptsRecorded } = await publishToPlatform(
        platformId,
        {
          topicCode: topic.topicCode,
          filename: masterMp4Filename,
          package: stage5.package,
          durationSec: run?.stage4?.manifest.duration_sec,
          topicId: topic.id,
        },
        { idempotencyKey: publishAttemptKey(attempt) },
      );
      settlePublishAttempt(attempt);
      if (receiptsRecorded === false) {
        pushToast('Published, but the studio could not save the receipt. Tell an operator and quote this correlation id.', 'default');
      }
      onRecordReceipts([receipt]);
      const { message: msg, pending } = publishSummary([receipt]);
      setPublishFeedback({ message: msg, error: false, pending });
      pushToast(msg, pending.length > 0 ? 'default' : 'success');
    } catch (err) {
      settlePublishAttempt(attempt, err);
      const base = toErrorNotice(err, `Could not publish to ${PLATFORM_LABELS[platformId]}.`);
      const notice = { ...base, message: publishPendingMessage(err) ?? base.message };
      setPublishFeedback({ message: notice.message, error: true, correlationId: notice.correlationId });
      pushToast(notice.message, 'error', { correlationId: notice.correlationId });
    } finally {
      setPublishingPlatform(null);
    }
  };

  const handlePublishAll = async () => {
    if (!stage5 || !masterMp4Filename || !masterIsCurrent || platformsToPublish.length === 0) return;
    setPublishingPlatform('all');
    setPublishFeedback(null);
    const attempt = publishAttemptId('all', topic.id, platformsToPublish, masterMp4Filename);
    try {
      const { results, receiptsRecorded } = await publishToAllPlatforms(
        {
          topicCode: topic.topicCode,
          filename: masterMp4Filename,
          package: stage5.package,
          durationSec: run?.stage4?.manifest.duration_sec,
          platforms: platformsToPublish,
          topicId: topic.id,
        },
        { idempotencyKey: publishAttemptKey(attempt) },
      );
      settlePublishAttempt(attempt);
      if (receiptsRecorded === false) {
        pushToast('Published, but the studio could not save the receipt. Tell an operator and quote this correlation id.', 'default', {
          correlationId: results.find((r) => r.correlationId)?.correlationId,
        });
      }
      const succeeded = results.flatMap((r) => (r.ok && r.receipt ? [r.receipt] : []));
      const failed = results.filter((r) => !r.ok);
      if (succeeded.length > 0) {
        onRecordReceipts(succeeded);
      }
      if (failed.length === 0) {
        const { message: msg, pending } = publishSummary(succeeded);
        setPublishFeedback({ message: msg, error: false, pending });
        pushToast(msg, pending.length > 0 ? 'default' : 'success');
      } else {
        const failList = failed.map((f) => `${PLATFORM_LABELS[f.platformId]} (${f.error ?? 'failed'})`).join('; ');
        const outcome = publishSummary(succeeded);
        const msg = `${succeeded.length > 0 ? `${outcome.message} ` : ''}Failed: ${failList}`;
        const reference = failed.find((f) => f.correlationId)?.correlationId;
        setPublishFeedback({ message: msg, error: true, correlationId: reference, pending: outcome.pending });
        pushToast(msg, succeeded.length > 0 ? 'default' : 'error', { correlationId: reference });
      }
    } catch (err) {
      settlePublishAttempt(attempt, err);
      const base = toErrorNotice(err, 'Multi-platform upload failed.');
      const notice = { ...base, message: publishPendingMessage(err) ?? base.message };
      setPublishFeedback({ message: notice.message, error: true, correlationId: notice.correlationId });
      pushToast(notice.message, 'error', { correlationId: notice.correlationId });
    } finally {
      setPublishingPlatform(null);
    }
  };

  const notPublic = notPublicWhenUploaded(stage5?.receipts);
  const onYoutube = (stage5?.receipts ?? []).some((r) => r.platformId === 'youtube' && r.status !== 'failed');

  const rates = useMemo(
    () => (stage5?.telemetry ? computeTelemetryRates(stage5.telemetry) : []),
    [stage5?.telemetry],
  );

  const handleMetricChange = (
    platform: PlatformTelemetryRow['platform'],
    field: 'views48h' | 'holdRate3sPct' | 'passRate5sPct' | 'avgViewedPct' | 'shares',
    raw: string,
  ) => {
    if (!stage5) return;
    const value = raw.trim() === '' ? null : Math.max(0, Number(raw) || 0);
    const nextRows = stage5.telemetry.map((row) =>
      row.platform === platform
        ? applyManualMetric(row, field, value)
        : row,
    );
    onUpdateTelemetry(nextRows);
  };

  return (
    <div className={STAGE_PAGE}>
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            {simple ? (run?.stage4?.masterRender?.report.campaign ? 'Campaign · Publish' : 'Upload & publish') : 'Stage 5 · Publish and measure'}
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            {simple ? topic.title : 'Publish & track results'}
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Choose channels, review the exact wording and schedule or send your posts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {stage5 && (
            <button
              type="button"
              onClick={onGeneratePackage}
              disabled={(!run?.stage2 && run?.origin !== 'external') || isGeneratingPackage}
              aria-busy={isGeneratingPackage}
              className="btn btn-outline"
            >
              {isGeneratingPackage ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              {simple ? 'Generate captions from description' : 'Rewrite captions'}
            </button>
          )}
          <StageMenu
            items={onDeleteTopic ? [{ label: 'Delete topic', icon: Trash2, onSelect: () => onDeleteTopic(topic), disabled: publishingPlatform !== null, destructive: true }] : []}
          />
        </div>
      </div>

      {error && (
        <div role="alert" data-testid="stage-error" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Publisher request failed</p>
            <p className="text-xs mt-0.5">{error.message}</p>
            <ErrorReference correlationId={error.correlationId} className="mt-1" />
          </div>
        </div>
      )}

      {!stage5 && !isGeneratingPackage && (
        <div className="ember-card p-12 text-center">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Captions and titles for each platform
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
            TikTok, YouTube Shorts, Instagram Reels and Facebook Reels each get their own text. You can publish once it is written.
          </p>
          {run?.stage2 && <button type="button" className="btn btn-outline mt-4" onClick={onInitializeManualStage5}>
            Write my own captions
          </button>}
        </div>
      )}

      {isGeneratingPackage && (
        <div className="ember-card p-12 text-center space-y-3" role="status">
          <Loader2 className="size-6 text-[var(--color-primary-strong)] animate-spin mx-auto" />
          <p className="text-base font-semibold text-[var(--color-on-surface)]">
            Writing titles and captions for TikTok, YouTube Shorts, Instagram Reels and Facebook Reels…
          </p>
        </div>
      )}

      {stage5 && !isGeneratingPackage && (
        <>
          <section aria-label="Publish" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  Choose destinations
                </h2>
                <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)] break-words">
                  {masterMp4Filename ? 'You’ll confirm the file, post text and visibility before anything is sent.' : 'No video yet.'}
                </p>
              </div>
              {onOpenPublishingAdmin && (
                <button type="button" onClick={onOpenPublishingAdmin} className="btn btn-outline btn-sm">
                  <Settings2 className="size-3.5" />
                  Platform accounts
                </button>
              )}
            </div>

            {blockedReason !== null && publishState.reason !== MASTER_CHECK_PENDING && (
              <div role="status" data-testid="publish-blocker" className="ember-alert ember-alert-warning">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <p>{blockedReason}</p>
              </div>
            )}

            {publishFeedback && (
              <div
                role={publishFeedback.error ? 'alert' : 'status'}
                data-testid="publish-feedback"
                className={`ember-alert ${publishFeedback.error ? 'ember-alert-error' : publishFeedback.pending?.length ? 'ember-alert-warning' : 'ember-alert-success'}`}
              >
                {publishFeedback.error || publishFeedback.pending?.length ? (
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <p className="text-sm">{publishFeedback.message}</p>
                  {publishFeedback.pending && publishFeedback.pending.length > 0 && (
                    <ul className="mt-2 space-y-1.5">
                      {publishFeedback.pending.map((receipt) => <PublishNextStep key={receipt.id} receipt={receipt} named />)}
                    </ul>
                  )}
                  {publishFeedback.error && (
                    <ErrorReference correlationId={publishFeedback.correlationId} className="mt-1" />
                  )}
                </div>
              </div>
            )}

            {(notPublic.length > 0 || onYoutube) && (
              <div className="ember-card p-4 space-y-2">
                {notPublic.length > 0 && (
                  <p data-testid="not-public-reminder" className="text-sm text-[var(--color-on-surface)]">
                    {notPublic.map((r) => r.platform).join(' and ')} {notPublic.length === 1 ? 'was' : 'were'} not public when uploaded.
                    Make {notPublic.length === 1 ? 'it' : 'them'} public there; the studio can&apos;t check this for you.
                  </p>
                )}
                {onYoutube && (
                  <label className="inline-flex items-center gap-2 text-sm text-[var(--color-on-surface)] cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="youtube-checked"
                      checked={run?.stage4?.youtubeUnlistedVerified ?? false}
                      onChange={(e) => onSetYoutubeChecked(e.target.checked)}
                      className="size-4"
                    />
                    YouTube shows no copyright claims
                  </label>
                )}
              </div>
            )}

            <div className={master ? 'studio-publish-review' : ''}>
              {master && <PublishMasterReview key={master.downloadUrl} master={master} simple={!!simple} />}
              <div className="space-y-4 min-w-0">
                {!!master && <fieldset className="ember-card p-5 space-y-3" disabled={publishingPlatform !== null}>
                  <legend className="sr-only">Posting destinations</legend>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-sm" aria-live="polite">
                      {available.length ? platformsToPublish.length + ' of ' + available.length + ' available channels selected'
                        : readyPlatforms.length ? 'All connected channels have received this video' : 'Connect an account to post'}
                    </p>
                    {!!available.length && <button type="button" className="ember-link text-sm"
                      onClick={() => setSelected(platformsToPublish.length === available.length ? [] : available)}>
                      {platformsToPublish.length === available.length ? 'Clear selection' : 'Select all available'}
                    </button>}
                  </div>
                  <PublishDestinations readiness={platformReadiness} available={available} selected={destinations} onChange={setSelected}
                    delivery={id => publishDestination(id,publishDefaults,viaZernio ? 'zernio' : 'direct')?.label ?? 'Ready'}/>
                  {platformsToPublish.length > 0 && onSchedulePlatform && <div className="flex flex-wrap gap-2">
                    {platformsToPublish.map(id => <button key={id} type="button" className="btn btn-outline btn-sm"
                      disabled={!masterIsCurrent || !!postIssue(stage5.package,id,required)}
                      onClick={()=>onSchedulePlatform(id)}>
                      <Calendar className="size-3.5" aria-hidden="true" /> Schedule {PLATFORM_LABELS[id]}
                    </button>)}
                  </div>}
                </fieldset>}
                {editCopy}
                {simple ? (
                  <div className="ember-card p-5 space-y-4">
                    {platformsToPublish.map(id => <div key={id} className="text-sm break-words">
                      <strong>{PLATFORM_LABELS[id]}</strong>
                      <p className="whitespace-pre-wrap" dir="auto">{publishText(stage5.package,id)}</p>
                    </div>)}
                    <button type="button" className="btn btn-primary"
                      disabled={publishingPlatform !== null || !platformsToPublish.length || !masterMp4Filename || !masterIsCurrent}
                      onClick={() => setCheckpointTarget('all')}>Review &amp; publish ({platformsToPublish.length})</button>
                  </div>
                ) : (
                  <PlatformPublishCards
                    pkg={stage5.package}
                    receipts={stage5.receipts}
                    readiness={platformReadiness}
                    blockedReason={blockedReason}
                    publishing={publishingPlatform}
                    onPublish={setCheckpointTarget}
                    onConnect={onOpenPublishingAdmin}
                  />
                )}
              </div>
            </div>

            {/* Saved Platform Upload Receipts */}
            {stage5.receipts && stage5.receipts.length > 0 && (
              <details className="ember-card p-5">
                <summary className="cursor-pointer text-sm font-semibold text-[var(--color-on-surface)]">
                  Upload history ({stage5.receipts.length})
                </summary>
                <div className="divide-y divide-[var(--color-outline-variant)]">
                  {stage5.receipts.map((receipt) => {
                    const statusMeta = RECEIPT_STATUS_META[receipt.status];
                    return (
                      <div
                        key={receipt.id}
                        className="py-3 first:pt-1 last:pb-0 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[var(--color-on-surface)]">
                              {receipt.platform}
                            </span>
                            <span className={`ember-badge ${statusMeta.cls}`}>{statusMeta.label}</span>
                            <code className="font-mono text-[11px] text-[var(--color-on-surface-variant)]">
                              ID: {receipt.externalPostId}
                            </code>
                          </div>
                          {receipt.message && (
                            <p className="text-xs text-[var(--color-on-surface-variant)]">
                              {receipt.message}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="ember-data text-xs text-[var(--color-on-surface-variant)]">
                            {new Date(receipt.publishedAt).toLocaleString()}
                          </span>
                          {receipt.url && (
                            <a
                              href={receipt.url}
                              target="_blank"
                              rel="noreferrer"
                              className="btn btn-outline btn-sm"
                            >
                              Open
                              <ExternalLink className="size-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </details>
            )}
          </section>
        </>
      )}

      <ClaimsCheck claims={provenance?.claims} onDecide={onDecideClaims} />

      {/* Publication Schedule & Timeliness Card */}
      {onOpenScheduleTopic && (!simple || topicSchedules.length > 0) && (
        <section aria-label="Publication schedule" className="ember-card p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Calendar className="size-4 text-[var(--color-primary-strong)]" />
              <div>
                <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
                  Publication Schedule &amp; Timeliness
                </h2>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  Post later instead of now, or record when a post went out.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {onOpenCalendar && (
                <button type="button" onClick={onOpenCalendar} className="btn btn-outline btn-sm">
                  Full calendar
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenScheduleTopic(topic.id, topicSchedules[0])}
                className="btn btn-outline btn-sm"
              >
                <Calendar className="size-3.5" />
                {topicSchedules.length > 0 ? 'Add / Edit schedule' : 'Schedule publication'}
              </button>
            </div>
          </div>

          {topicSchedules.length === 0 ? (
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              Not scheduled yet. Schedule this video to sync it with Google Calendar, Outlook, or iCal and track planned vs. actual timeliness.
            </p>
          ) : (
            <div className="divide-y divide-[var(--color-outline-variant)] border border-[var(--color-outline-variant)] rounded-[var(--radius-md)]">
              {topicSchedules.map((slot) => {
                const evalInfo = schedulingConfig ? classifyScheduleSlot(slot, schedulingConfig) : null;
                return (
                  <div key={slot.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-[var(--color-on-surface)]">
                          {slot.platformId ? PLATFORM_LABELS[slot.platformId] : 'Primary Topic Target'}
                        </span>
                        {slot.autoPublish && (
                          <span className="ember-badge ember-badge-brand text-[10px] inline-flex items-center gap-0.5">
                            <Zap className="size-2.5" /> Auto-publish
                          </span>
                        )}
                        {evalInfo && (
                          <span
                            className={`ember-badge text-[10px] ${
                              evalInfo.classification === 'on_time' || evalInfo.classification === 'early'
                                ? 'ember-badge-success'
                                : evalInfo.classification === 'late'
                                  ? 'ember-badge-warning'
                                  : evalInfo.classification === 'overdue' || evalInfo.classification === 'blocked' || evalInfo.classification === 'failed'
                                    ? 'ember-badge-error'
                                    : 'ember-badge-neutral'
                            }`}
                          >
                            {evalInfo.classification.replace('_', ' ')}
                            {evalInfo.varianceMinutes !== null ? ` · ${formatVariance(evalInfo.varianceMinutes)}` : ''}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[var(--color-on-surface-variant)] ember-data">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3" />
                          Est: {new Date(slot.estimatedPublishAt).toLocaleString()}
                        </span>
                        {slot.actualPublishedAt && (
                          <span className="inline-flex items-center gap-1 text-[var(--color-on-surface)]">
                            <CheckCircle2 className="size-3 text-[var(--color-success)]" />
                            Actual: {new Date(slot.actualPublishedAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                      {slot.autoPublishError && (
                        <p className="text-[var(--color-error)]">{slot.autoPublishError}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenScheduleTopic(topic.id, slot)}
                      className="btn btn-outline btn-sm text-xs"
                    >
                      Edit / Log actual
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {!simple && stage5 && !isGeneratingPackage && (
        <>
          {/* 5B. 48-Hour Performance Telemetry */}
          <section className="ember-card overflow-hidden">
            <div className="p-6 border-b border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                    5B. Results after 48 hours
                  </h2>
                  {stage5.telemetry.some((t) => t.simulated) && (
                    <span className="ember-badge ember-badge-warning">
                      Sample figures simulated
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                  Posts published through Zernio fill in by themselves: views, likes and shares after 48 hours, retention from 72 hours. Numbers you type are kept. “n/a” means the platform does not report it.
                </p>
              </div>
              <button
                type="button"
                onClick={onAnalyzeTelemetry}
                disabled={isGeneratingFeedback}
                aria-busy={isGeneratingFeedback}
                className="btn btn-outline shrink-0"
              >
                {isGeneratingFeedback ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Zap className="size-4 text-[var(--color-primary-strong)]" />
                )}
                Analyze results
              </button>
            </div>

            <Stage5TelemetryChart telemetry={stage5.telemetry} />

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="ember-table-head h-10">
                    <th className="py-2 pl-6 pr-3">Platform</th>
                    <th className="py-2 px-3 text-right">Views (48h)</th>
                    <th className="py-2 px-3 text-right">3s Hold %</th>
                    <th className="py-2 px-3 text-right">5s Pass %</th>
                    <th className="py-2 px-3 text-right">Avg % Viewed</th>
                    <th className="py-2 px-3 text-right">Saves / 1K</th>
                    <th className="py-2 px-3 text-right">Shares / 1K</th>
                    <th className="py-2 pl-3 pr-6">Top Comment Demand</th>
                  </tr>
                </thead>
                <tbody className="ember-data">
                  {stage5.telemetry.map((row) => {
                    const derived = rates.find((r) => r.platform === row.platform);
                    const source = telemetrySource(row);
                    return (
                      <tr key={row.platform} className="ember-table-row">
                        <td className="py-3 pl-6 pr-3 font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <span>{row.platform}</span>
                            <span
                              className={`ember-badge min-h-[18px] px-1.5 text-[10px] ${
                                source.tone === 'neutral' ? '' : `ember-badge-${source.tone}`
                              }`}
                              title={row.countsCollectedAt ? `Collected ${new Date(row.countsCollectedAt).toLocaleString()}` : undefined}
                            >
                              {source.label}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <input
                            type="number"
                            aria-label={`${row.platform} 48h views`}
                            value={row.views48h}
                            onChange={(e) =>
                              handleMetricChange(row.platform, 'views48h', e.target.value)
                            }
                            className="field-input ember-data min-h-[32px] py-1 px-2 w-24 text-right text-sm"
                          />
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-[var(--color-success)]">
                          {formatRetention(row, 'holdRate3sPct')}
                        </td>
                        <td className="py-3 px-3 text-right text-[var(--color-on-surface)]">
                          {formatRetention(row, 'passRate5sPct')}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span
                            className={
                              (row.avgViewedPct ?? 0) >= 100
                                ? 'font-semibold text-[var(--color-success)]'
                                : 'text-[var(--color-on-surface)]'
                            }
                          >
                            {formatRetention(row, 'avgViewedPct')}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right text-[var(--color-on-surface-variant)]">
                          {derived?.savesPer1k !== null && derived?.savesPer1k !== undefined
                            ? derived.savesPer1k.toFixed(1)
                            : 'n/a'}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-[var(--color-primary-strong)]">
                          {derived ? derived.sharesPer1k?.toFixed(1) ?? 'n/a' : '0.0'}
                        </td>
                        <td className="py-3 pl-3 pr-6 text-[var(--color-on-surface-variant)] max-w-xs truncate">
                          “{row.topCommentTheme}”
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* 5C. Automated Feedback Loop (Reviewable Workspace Diff) */}
          <Stage5FeedbackDiff
            actions={stage5.feedbackActions}
            onApplyAction={onApplyFeedbackAction}
            onApplyAll={onApplyAllFeedback}
          />

        </>
      )}

      {!simple && <StageActionBar
        testId="stage5-next-bar"
        back={{ label: 'Video', onClick: onBack }}
        tone={next.tone}
        statusId="stage5-status"
        status={topic.status === 'published' ? `Topic #${topic.topicCode} is marked published. ${next.status}` : next.status}
      >
        {stage5 && topic.status !== 'published' && (
          <button
            type="button"
            onClick={onMarkPublished}
            disabled={!canMarkPublished}
            title="For a video posted outside the studio. Posts made here that go live are marked by themselves"
            className="btn btn-outline"
          >
            Mark published
          </button>
        )}
        {next.kind === 'done' ? (
          <span className="ember-badge ember-badge-success">
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            {next.label}
          </span>
        ) : (
          <StageActionButton
            data-testid="stage5-next-action"
            onClick={runNext}
            disabled={next.disabled}
            aria-busy={next.kind === 'busy'}
            aria-describedby="stage5-status"
            className={next.quiet ? 'btn btn-outline' : 'btn btn-primary'}
          >
            {next.kind === 'publish' && <Send className="size-4" aria-hidden="true" />}
            {next.label}
          </StageActionButton>
        )}
      </StageActionBar>}

      <PublishCheckpointDialog
        open={checkpointTarget !== null && masterIsCurrent}
        pkg={stage5?.package}
        requiredWording={required}
        topicCode={topic.topicCode}
        topicTitle={topic.title}
        masterFilename={masterMp4Filename ?? ''}
        durationSec={run?.stage4?.manifest.duration_sec}
        platforms={
          checkpointTarget === 'all'
            ? platformsToPublish
            : checkpointTarget
              ? [checkpointTarget]
              : []
        }
        publishDefaults={publishDefaults}
        transport={viaZernio ? 'zernio' : 'direct'}
        busy={publishingPlatform !== null}
        onConfirm={() => {
          const target = checkpointTarget;
          if (!target || !stage5 || !masterIsCurrent) return;
          const channels = target === 'all' ? platformsToPublish : [target];
          if (channels.some(id=>postIssue(stage5.package,id,required))) return;
          const runPublish = target === 'all' ? handlePublishAll() : handlePublishSingle(target);
          void runPublish.finally(() => setCheckpointTarget(null));
        }}
        onClose={() => setCheckpointTarget(null)}
      />
    </div>
  );
}
