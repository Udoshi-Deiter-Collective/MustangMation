import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Copy,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  Send,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Zap,
  AlertTriangle,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublicationScheduleSlot, SchedulingConfig } from '../types/calendar';
import type {
  MonetizationProfile,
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
import { evaluateMonetizationReadiness } from '../utils/qaValidator';
import { pushToast } from '../utils/toast';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { publishAttemptId, publishAttemptKey, publishPendingMessage, settlePublishAttempt } from '../utils/publishAttempts';
import { ErrorReference } from './ErrorReference';
import {
  CLAIMS_NEED_RESIGN,
  CLAIMS_NOT_SIGNED_OFF,
  CLAIMS_STATE_UNKNOWN,
  MASTER_NOT_CURRENT,
  MASTER_QA_NOT_MEASURED,
  masterPublishState,
} from '../utils/productionRun';
import { reapprovalReasonText } from '../utils/provenanceCopy';
import { applyManualMetric, formatRetention, telemetrySource } from '../utils/telemetryRows';
import type { TopicProvenance } from '../types/provenance';
import { MonetizationProfileModal } from './MonetizationProfileModal';
import { notPublicWhenUploaded, publishSummary, receiptNextStep, type PublishDefaults } from '../utils/publishOutcome';
import { PlatformScopeCards } from './PlatformScopeCards';
import { PublishCheckpointDialog } from './PublishCheckpointDialog';
import { Stage5FeedbackDiff } from './Stage5FeedbackDiff';
import { Stage5TelemetryChart } from './Stage5TelemetryChart';
import { Gauge } from './aicanvas/andromeda/components/Gauge';

const RECEIPT_STATUS_META: Record<PublishReceipt['status'], { label: string; cls: string }> = {
  unlisted_checking: { label: 'Unlisted · Checking', cls: 'ember-badge-info' },
  private: { label: 'Private', cls: 'ember-badge-neutral' },
  draft: { label: 'Draft', cls: 'ember-badge-warning' },
  published: { label: 'Published', cls: 'ember-badge-success' },
  failed: { label: 'Failed', cls: 'ember-badge-error' },
};

const PLATFORM_LABELS: Record<PublishPlatformId, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};

const ZERNIO_HINT = 'Connect this platform in your own Zernio account (Account → Zernio)';

/** How to make one upload public. Renders nothing for an upload that is already live. */
function PublishNextStep({ receipt, named = false }: { receipt: PublishReceipt; named?: boolean }) {
  const step = receiptNextStep(receipt);
  if (!step) return null;
  return (
    <li className="text-xs leading-5 text-[var(--color-on-surface)]">
      <strong className="font-semibold">{named ? receipt.platform : 'To make it public'}:</strong> {step.text}
      {step.link && (
        <>
          {' '}
          <a href={step.link.href} target="_blank" rel="noreferrer" className="font-semibold underline">{step.link.label}</a>
        </>
      )}
    </li>
  );
}

interface Stage5PublisherMonitorProps {
  provenance?: TopicProvenance | null;
  topic: TopicItem;
  run?: ProductionRun;
  monetization: MonetizationProfile;
  platformReadiness?: Record<PublishPlatformId, boolean>;
  onUpdateMonetization: (profile: MonetizationProfile) => void;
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
  onReviewClaims?: () => void;
  /** Set while unsaved edits would make the claims review show an older revision. */
  claimsReviewWait?: string | null;
  canMarkPublished: boolean;
  onMarkPublished: () => void;
  topicSchedules?: PublicationScheduleSlot[];
  schedulingConfig?: SchedulingConfig;
  onOpenScheduleTopic?: (topicId: number, slot?: PublicationScheduleSlot) => void;
  onOpenCalendar?: () => void;
  onDeleteTopic?: (topic: TopicItem) => void;
}

export function Stage5PublisherMonitor({
  provenance = null,
  topic,
  run,
  monetization,
  platformReadiness,
  onUpdateMonetization,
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
  onReviewClaims,
  claimsReviewWait = null,
  canMarkPublished,
  onMarkPublished,
  topicSchedules = [],
  schedulingConfig,
  onOpenScheduleTopic,
  onOpenCalendar,
  onDeleteTopic,
}: Stage5PublisherMonitorProps) {
  const stage5 = run?.stage5;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [monetizationModalOpen, setMonetizationModalOpen] = useState(false);
  const [diskArtifacts, setDiskArtifacts] = useState<RenderArtifactInfo[]>([]);
  const [publishingPlatform, setPublishingPlatform] = useState<PublishPlatformId | 'all' | null>(null);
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
  const masterBlockedTitle = publishState.reason ?? MASTER_NOT_CURRENT;
  const claimsNode = provenance?.chain.find((node) => node.stage === 'claims');
  const claimsBlocked = publishState.claimsState !== 'approved';
  const claimsUnknown = provenance == null || publishState.claimsState === null;
  const claimsStaleReason = claimsNode?.state === 'needs_reapproval'
    ? claimsNode.reasons.map((reason) => reapprovalReasonText(reason, { stage: 'claims', approvedBy: claimsNode.approvedBy?.label ?? null, approvedAt: claimsNode.approvedAt })).join(' ')
    : null;
  const showBlockers = topic.status !== 'published';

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
    if (!stage5 || !masterMp4Filename || !masterIsCurrent || readyPlatforms.length === 0) return;
    setPublishingPlatform('all');
    setPublishFeedback(null);
    const attempt = publishAttemptId('all', topic.id, readyPlatforms, masterMp4Filename);
    try {
      const { results, receiptsRecorded } = await publishToAllPlatforms(
        {
          topicCode: topic.topicCode,
          filename: masterMp4Filename,
          package: stage5.package,
          durationSec: run?.stage4?.manifest.duration_sec,
          platforms: readyPlatforms,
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

  const rates = useMemo(
    () => (stage5?.telemetry ? computeTelemetryRates(stage5.telemetry) : []),
    [stage5?.telemetry],
  );

  const readiness = useMemo(
    () => evaluateMonetizationReadiness(monetization),
    [monetization],
  );

  const handleCopy = (key: string, label: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    pushToast(`Copied ${label} copy to clipboard.`, 'success');
    setTimeout(() => setCopiedKey(null), 1500);
  };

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
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 5 · AI Publisher, Monetization & Feedback Loop
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            Distribution & Telemetry
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Cross-post one clean master across TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels, track revenue KPIs, and route 48-hour telemetry directly back into Stages 1–3.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {stage5 && (
            <button
              type="button"
              onClick={onGeneratePackage}
              disabled={!run?.stage2 || isGeneratingPackage}
              aria-busy={isGeneratingPackage}
              className="btn btn-outline"
            >
              {isGeneratingPackage ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              Regenerate metadata
            </button>
          )}
          {onDeleteTopic && (
            <button
              type="button"
              onClick={() => onDeleteTopic(topic)}
              disabled={publishingPlatform !== null}
              className="btn btn-outline text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35 hover:border-[var(--color-error)]/40"
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Delete topic
            </button>
          )}
        </div>
      </div>

      {showBlockers && claimsBlocked && (
        <div role="status" data-testid="claims-blocker" className="ember-alert ember-alert-warning">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div className="space-y-2">
            <p>{claimsUnknown ? CLAIMS_STATE_UNKNOWN : publishState.claimsState === 'needs_reapproval' ? CLAIMS_NEED_RESIGN : CLAIMS_NOT_SIGNED_OFF}</p>
            {claimsStaleReason && <p className="text-xs">{claimsStaleReason}</p>}
            {!claimsUnknown && onReviewClaims && (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={claimsReviewWait !== null}
                  aria-describedby={claimsReviewWait ? 'claims-review-wait-stage5' : undefined}
                  onClick={onReviewClaims}
                >
                  Review and sign off claims
                </button>
                {claimsReviewWait && <p id="claims-review-wait-stage5" className="text-xs">{claimsReviewWait}</p>}
              </>
            )}
          </div>
        </div>
      )}

      {showBlockers && !claimsBlocked && !publishState.qaMeasured && (
        <div role="status" data-testid="qa-blocker" className="ember-alert ember-alert-warning">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <p>{MASTER_QA_NOT_MEASURED}</p>
        </div>
      )}

      {showBlockers && !masterIsCurrent && (
        <p id="publish-blocked-help" className="text-xs text-[var(--color-on-surface-variant)]">
          Publishing is blocked. See the notes above.
        </p>
      )}

      {provenance?.masterCurrent === false && topic.status !== 'published' && (
        <div role="status" data-testid="publish-blocker" className="ember-alert ember-alert-warning">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <p>{MASTER_NOT_CURRENT}</p>
        </div>
      )}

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

      {/* Publication Schedule & Timeliness Card */}
      {onOpenScheduleTopic && (
        <section aria-label="Publication schedule" className="ember-card p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Calendar className="size-4 text-[var(--color-primary-strong)]" />
              <div>
                <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
                  Publication Schedule &amp; Timeliness
                </h2>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  Set an estimated publish day/time, stagger by platform, enable gate-checked auto-publish, or log actual publish timestamps.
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
              Not scheduled yet. Schedule this episode to sync it with Google Calendar, Outlook, or iCal and track planned vs. actual timeliness.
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

      {/* Monetization Thresholds Strip */}
      <section aria-label="Platform monetization readiness gates" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
            Platform Monetization Gates
          </h2>
          <button
            type="button"
            onClick={() => setMonetizationModalOpen(true)}
            className="btn btn-outline btn-sm"
          >
            <SlidersHorizontal className="size-3.5" />
            Update account metrics
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="ember-card p-5 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                TikTok CRP
              </span>
              <span
                className={`ember-badge shrink-0 ${
                  readiness.tiktokEligible ? 'ember-badge-success' : 'ember-badge-warning'
                }`}
              >
                {readiness.tiktokEligible ? 'Eligible' : 'Below gate'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-[var(--color-on-surface-variant)] leading-4 min-w-0">
                Revenue KPI: % viewers past 5s on &gt;1:00 videos · Personal account
              </p>
              <Gauge
                value={Math.min(
                  100,
                  Math.round(
                    Math.min(
                      monetization.tiktokFollowers / 10_000,
                      monetization.tiktokViews30d / 100_000,
                    ) * 100,
                  ),
                )}
                max={100}
                size="sm"
                variant={readiness.tiktokEligible ? 'accent' : 'warning'}
                style={readiness.tiktokEligible ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
                unit="%"
                label="CRP"
                ariaLabel={`TikTok CRP readiness ${Math.min(100, Math.round(Math.min(monetization.tiktokFollowers / 10_000, monetization.tiktokViews30d / 100_000) * 100))}%`}
              />
            </div>
          </div>
          <p className="ember-data text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
            {(monetization.tiktokFollowers / 1000).toFixed(1)}K/10K · {(monetization.tiktokViews30d / 1000).toFixed(0)}K/100K
          </p>
        </div>

        <div className="ember-card p-5 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                YT Shorts · Feb 2027
              </span>
              <span
                className={`ember-badge shrink-0 ${
                  readiness.ytCliffReady ? 'ember-badge-success' : 'ember-badge-error'
                }`}
              >
                {readiness.ytCliffReady ? 'Cleared' : 'Below 10M'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-[var(--color-on-surface-variant)] leading-4 min-w-0">
                10M engaged views / 90d (~111K/day) · Accept YPP terms by Jan 31
              </p>
              <Gauge
                value={Math.min(100, Math.round((monetization.youtubeShortsViews90d / 10_000_000) * 100))}
                max={100}
                size="sm"
                variant={readiness.ytCliffReady ? 'accent' : 'fault'}
                style={readiness.ytCliffReady ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
                unit="%"
                label="YPP"
                ariaLabel={`YouTube Shorts 10M view gate ${Math.min(100, Math.round((monetization.youtubeShortsViews90d / 10_000_000) * 100))}%`}
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 text-sm ember-data text-[var(--color-on-surface)]">
            <span className="font-semibold whitespace-nowrap">
              {(monetization.youtubeShortsViews90d / 1_000_000).toFixed(2)}M / 10M
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-on-surface-variant)] cursor-pointer whitespace-nowrap shrink-0">
              <input
                type="checkbox"
                checked={monetization.youtubeTermsAccepted}
                onChange={(e) =>
                  onUpdateMonetization({
                    ...monetization,
                    youtubeTermsAccepted: e.target.checked,
                  })
                }
                className="size-4"
              />
              YPP Terms
            </label>
          </div>
        </div>

        <div className="ember-card p-5 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                Instagram Reels
              </span>
              <span className="ember-badge ember-badge-success shrink-0">
                Originality OK
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-[var(--color-on-surface-variant)] leading-4 min-w-0">
                Optimize Sends ÷ Reach & Likes ÷ Reach · Monthly Account Status check
              </p>
              <Gauge
                value={100}
                max={100}
                size="sm"
                variant="accent"
                style={{ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties}
                unit="%"
                label="IG"
                ariaLabel="Instagram Reels originality status 100%"
              />
            </div>
          </div>
          <p className="ember-data text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
            Checked: {monetization.igAccountStatusChecked}
          </p>
        </div>

        <div className="ember-card p-5 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                FB Fast Track
              </span>
              <span
                className={`ember-badge shrink-0 ${
                  readiness.fbFastTrackEligible ? 'ember-badge-success' : 'ember-badge-warning'
                }`}
              >
                {readiness.fbFastTrackEligible ? '$1K–$3K Ready' : 'In progress'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-[var(--color-on-surface-variant)] leading-4 min-w-0">
                Cross-post clean master: ≥15 Reels across ≥10 distinct days / 30d
              </p>
              <Gauge
                value={Math.min(
                  100,
                  Math.round(
                    Math.min(
                      monetization.fbReelsPosted30d / 15,
                      monetization.fbDistinctDays30d / 10,
                    ) * 100,
                  ),
                )}
                max={100}
                size="sm"
                variant={readiness.fbFastTrackEligible ? 'accent' : 'warning'}
                style={readiness.fbFastTrackEligible ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
                unit="%"
                label="FB"
                ariaLabel={`Facebook Fast Track cadence ${Math.min(100, Math.round(Math.min(monetization.fbReelsPosted30d / 15, monetization.fbDistinctDays30d / 10) * 100))}%`}
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 text-sm ember-data text-[var(--color-on-surface)]">
            <span className="font-semibold whitespace-nowrap">
              {monetization.fbReelsPosted30d}/15 · {monetization.fbDistinctDays30d}/10d
            </span>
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
              className="btn btn-ghost btn-sm px-2"
            >
              + Log post
            </button>
          </div>
        </div>
        </div>
      </section>

      {!stage5 && !isGeneratingPackage && (
        <div className="ember-card p-12 text-center">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Generate Multi-Platform Package
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
            Compile search-optimized captions, TikTok pinned comment asks, YouTube Shorts SEO titles, Instagram cover-frame specs, and Facebook cross-post copy.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            {run?.stage2 ? (
              <button
                type="button"
                onClick={onGeneratePackage}
                className="btn btn-primary"
              >
                Generate Stage 5 package
              </button>
            ) : (
              <button
                type="button"
                onClick={onInitializeManualStage5}
                className="btn btn-primary"
              >
                Initialize manual package &amp; telemetry
              </button>
            )}
          </div>
        </div>
      )}

      {isGeneratingPackage && (
        <div className="ember-card p-12 text-center space-y-3" role="status">
          <Loader2 className="size-6 text-[var(--color-primary-strong)] animate-spin mx-auto" />
          <p className="text-base font-semibold text-[var(--color-on-surface)]">
            Tailoring metadata for TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels…
          </p>
        </div>
      )}

      {stage5 && !isGeneratingPackage && (
        <>
          {/* 5A. Multi-Platform Publishing Package & One-Click Distribution */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                5A. Multi-Platform Publishing Package &amp; One-Click Upload
              </h2>
              {onOpenPublishingAdmin && (
                <button
                  type="button"
                  onClick={onOpenPublishingAdmin}
                  className="btn btn-outline btn-sm"
                >
                  <Settings2 className="size-3.5" />
                  Configure platform accounts
                </button>
              )}
            </div>

            {/* One-Click Multi-Platform Distribution Bar + Platform Scope Cards */}
            <div className="ember-card p-4 sm:p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[var(--color-on-surface)]">
                      Direct Official API Distribution
                    </span>
                    {masterMp4Filename ? (
                      <span className="ember-badge ember-badge-success font-mono text-[11px]">
                        MP4: {masterMp4Filename}
                      </span>
                    ) : (
                      <span className="ember-badge ember-badge-warning">
                        Render or upload an MP4 in Stage 4 first
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--color-on-surface-variant)]">
                    Every external upload opens a per-operation approval checkpoint with exact API scopes and records a receipt.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!masterMp4Filename || !masterIsCurrent || readyPlatforms.length === 0 || publishingPlatform !== null}
                    aria-busy={publishingPlatform === 'all'}
                    onClick={() => setCheckpointTarget('all')}
                    title={
                      !masterMp4Filename
                        ? 'Render or upload a master MP4 first'
                        : !masterIsCurrent
                          ? masterBlockedTitle
                          : readyPlatforms.length === 0
                          ? viaZernio ? ZERNIO_HINT : 'Configure at least one platform in Admin → Publishing Platforms'
                          : `Review & upload ${masterMp4Filename} to all ${readyPlatforms.length} connected platforms`
                    }
                    className="btn btn-secondary"
                  >
                    {publishingPlatform === 'all' ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Send className="size-4" />
                    )}
                    {publishingPlatform === 'all'
                      ? 'Uploading to platforms…'
                      : `Publish to all connected (${readyPlatforms.length})`}
                  </button>
                </div>
              </div>

              <PlatformScopeCards
                platformReadiness={platformReadiness}
                receipts={stage5.receipts}
                onOpenPublishingAdmin={onOpenPublishingAdmin}
              />
            </div>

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

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* TikTok */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">TikTok</h3>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!masterMp4Filename || !masterIsCurrent || !platformReadiness?.tiktok || publishingPlatform !== null}
                      aria-busy={publishingPlatform === 'tiktok'}
                      onClick={() => setCheckpointTarget('tiktok')}
                      title={
                        !platformReadiness?.tiktok
                          ? viaZernio ? ZERNIO_HINT : 'Add TikTok credentials in Admin → Publishing Platforms'
                          : !masterMp4Filename
                            ? 'Render or upload an MP4 first'
                            : !masterIsCurrent
                              ? masterBlockedTitle
                              : 'Upload directly via TikTok Content Posting API v2'
                      }
                      className="btn btn-outline btn-sm"
                    >
                      {publishingPlatform === 'tiktok' ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Send className="size-3.5" />
                      )}
                      Send to TikTok
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          'tiktok',
                          'TikTok',
                          `${stage5.package.tiktok.caption}\n\nPinned comment: ${stage5.package.tiktok.pinnedComment}`,
                        )
                      }
                      className="btn btn-ghost btn-sm"
                    >
                      {copiedKey === 'tiktok' ? (
                        <Check className="size-3.5 text-[var(--color-success)]" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      {copiedKey === 'tiktok' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Caption (Keyword included)
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface)] leading-5">
                    {stage5.package.tiktok.caption}
                  </p>
                </div>
                <div className="pt-3 border-t border-[var(--color-outline-variant)]">
                  <p className="ember-overline text-[var(--color-primary-strong)]">
                    Pinned Comment (Placed here, not 45–60s video slot)
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] leading-5">
                    {stage5.package.tiktok.pinnedComment}
                  </p>
                </div>
              </div>

              {/* YouTube Shorts */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    YouTube Shorts
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!masterMp4Filename || !masterIsCurrent || !platformReadiness?.youtube || publishingPlatform !== null}
                      aria-busy={publishingPlatform === 'youtube'}
                      onClick={() => setCheckpointTarget('youtube')}
                      title={
                        !platformReadiness?.youtube
                          ? viaZernio ? ZERNIO_HINT : 'Add YouTube OAuth credentials in Admin → Publishing Platforms'
                          : !masterMp4Filename
                            ? 'Render or upload an MP4 first'
                            : !masterIsCurrent
                              ? masterBlockedTitle
                              : 'Upload via YouTube Data API v3'
                      }
                      className="btn btn-outline btn-sm"
                    >
                      {publishingPlatform === 'youtube' ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Send className="size-3.5" />
                      )}
                      Upload to YouTube
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          'yt',
                          'YouTube Shorts',
                          `${stage5.package.youtubeShorts.title}\n\n${stage5.package.youtubeShorts.description}`,
                        )
                      }
                      className="btn btn-ghost btn-sm"
                    >
                      {copiedKey === 'yt' ? (
                        <Check className="size-3.5 text-[var(--color-success)]" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      {copiedKey === 'yt' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">SEO Title</p>
                  <p className="mt-1.5 text-base font-semibold text-[var(--color-on-surface)]">
                    {stage5.package.youtubeShorts.title}
                  </p>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Description
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] leading-5">
                    {stage5.package.youtubeShorts.description}
                  </p>
                </div>
                <p className="text-xs font-semibold text-[var(--color-primary-strong)] pt-3 border-t border-[var(--color-outline-variant)]">
                  Related video funnel: {stage5.package.youtubeShorts.relatedVideoLink}
                </p>
              </div>

              {/* Instagram Reels */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    Instagram Reels
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!masterMp4Filename || !masterIsCurrent || !platformReadiness?.instagram || publishingPlatform !== null}
                      aria-busy={publishingPlatform === 'instagram'}
                      onClick={() => setCheckpointTarget('instagram')}
                      title={
                        !platformReadiness?.instagram
                          ? viaZernio ? ZERNIO_HINT : 'Add Instagram Account ID & token in Admin → Publishing Platforms'
                          : !masterMp4Filename
                            ? 'Render or upload an MP4 first'
                            : !masterIsCurrent
                              ? masterBlockedTitle
                              : 'Publish via Meta Graph API Reels resumable flow'
                      }
                      className="btn btn-outline btn-sm"
                    >
                      {publishingPlatform === 'instagram' ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Send className="size-3.5" />
                      )}
                      Publish to IG Reels
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy('ig', 'Instagram Reels', stage5.package.instagramReels.caption)}
                      className="btn btn-ghost btn-sm"
                    >
                      {copiedKey === 'ig' ? (
                        <Check className="size-3.5 text-[var(--color-success)]" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      {copiedKey === 'ig' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Caption (Sends-optimized)
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface)] leading-5">
                    {stage5.package.instagramReels.caption}
                  </p>
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] pt-3 border-t border-[var(--color-outline-variant)]">
                  <strong className="text-[var(--color-on-surface)] font-semibold">
                    1:1 Cover Frame:
                  </strong>{' '}
                  {stage5.package.instagramReels.coverFrameSpec}
                </p>
              </div>

              {/* Facebook Reels */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    Facebook Reels (Fast Track)
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!masterMp4Filename || !masterIsCurrent || !platformReadiness?.facebook || publishingPlatform !== null}
                      aria-busy={publishingPlatform === 'facebook'}
                      onClick={() => setCheckpointTarget('facebook')}
                      title={
                        !platformReadiness?.facebook
                          ? viaZernio ? ZERNIO_HINT : 'Add Facebook Page ID & token in Admin → Publishing Platforms'
                          : !masterMp4Filename
                            ? 'Render or upload an MP4 first'
                            : !masterIsCurrent
                              ? masterBlockedTitle
                              : 'Publish via Meta Graph API Page Video Reels'
                      }
                      className="btn btn-outline btn-sm"
                    >
                      {publishingPlatform === 'facebook' ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Send className="size-3.5" />
                      )}
                      Publish to FB Reels
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy('fb', 'Facebook Reels', stage5.package.facebookReels.caption)}
                      className="btn btn-ghost btn-sm"
                    >
                      {copiedKey === 'fb' ? (
                        <Check className="size-3.5 text-[var(--color-success)]" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      {copiedKey === 'fb' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Cross-Post Caption
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface)] leading-5">
                    {stage5.package.facebookReels.caption}
                  </p>
                </div>
                <p className="ember-data text-xs text-[var(--color-on-surface-variant)] pt-3 border-t border-[var(--color-outline-variant)]">
                  Creator Fast Track cadence slot: Day {stage5.package.facebookReels.fastTrackSlotDay} of 30
                </p>
              </div>
            </div>

            {/* Saved Platform Upload Receipts */}
            {stage5.receipts && stage5.receipts.length > 0 && (
              <div className="ember-card p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">
                    Platform Upload Receipts ({stage5.receipts.length})
                  </h3>
                  <span className="text-xs text-[var(--color-on-surface-variant)]">
                    Saved automatically to workspace
                  </span>
                </div>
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
                          <ul><PublishNextStep receipt={receipt} /></ul>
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
              </div>
            )}
          </section>

          {/* 5B. 48-Hour Performance Telemetry */}
          <section className="ember-card overflow-hidden">
            <div className="p-6 border-b border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                    5B. 48-Hour Performance Telemetry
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
                Analyze telemetry with AI Monitor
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
            isPublished={topic.status === 'published'}
            onApplyAction={onApplyFeedbackAction}
            onApplyAll={onApplyAllFeedback}
          />

          {/* Stage 5 Bottom Completion Footer */}
          <footer
            data-testid="stage5-next-bar"
            className="pt-6 border-t border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="space-y-1">
              <p className="ember-overline text-[var(--color-on-surface-variant)]">Pipeline completion</p>
              <p className="text-sm text-[var(--color-on-surface)]">
                {topic.status === 'published'
                  ? `Topic #${topic.topicCode} is marked published.`
                  : canMarkPublished
                    ? `All checks passed — ready to mark Topic #${topic.topicCode} as published.`
                    : 'Complete claims sign-off, measured QA, and unlisted check before marking published.'}
              </p>
              {topic.status !== 'published' && notPublic.length > 0 && (
                <p data-testid="not-public-reminder" className="text-xs text-[var(--color-on-surface-variant)]">
                  {notPublic.map((r) => r.platform).join(' and ')} {notPublic.length === 1 ? 'was' : 'were'} not public when uploaded.
                  Make {notPublic.length === 1 ? 'it' : 'them'} public first; the studio can&apos;t check this for you.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {topic.status === 'published' ? (
                <span className="ember-badge ember-badge-success">
                  <CheckCircle2 className="size-3.5" />
                  Published
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onMarkPublished}
                  disabled={!canMarkPublished}
                  title="Requires publishing metadata, passed QA, and an unlisted claim check"
                  aria-describedby={showBlockers && !masterIsCurrent ? 'publish-blocked-help' : undefined}
                  className={claimsBlocked ? 'btn btn-outline' : 'btn btn-primary'}
                >
                  Mark published
                </button>
              )}
            </div>
          </footer>
        </>
      )}

      <MonetizationProfileModal
        open={monetizationModalOpen}
        profile={monetization}
        onSave={onUpdateMonetization}
        onClose={() => setMonetizationModalOpen(false)}
      />

      <PublishCheckpointDialog
        open={checkpointTarget !== null}
        topicCode={topic.topicCode}
        topicTitle={topic.title}
        masterFilename={masterMp4Filename ?? ''}
        durationSec={run?.stage4?.manifest.duration_sec}
        platforms={
          checkpointTarget === 'all'
            ? readyPlatforms
            : checkpointTarget
              ? [checkpointTarget]
              : []
        }
        publishDefaults={publishDefaults}
        transport={viaZernio ? 'zernio' : 'direct'}
        busy={publishingPlatform !== null}
        onConfirm={() => {
          const target = checkpointTarget;
          if (!target) return;
          const runPublish = target === 'all' ? handlePublishAll() : handlePublishSingle(target);
          void runPublish.finally(() => setCheckpointTarget(null));
        }}
        onClose={() => setCheckpointTarget(null)}
      />
    </div>
  );
}
