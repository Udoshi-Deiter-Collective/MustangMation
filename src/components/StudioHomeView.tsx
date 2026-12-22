import { useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clapperboard,
  Clock,
  FileText,
  Film,
  Layers,
  ListOrdered,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublicationScheduleSlot, SchedulingConfig } from '../types/calendar';
import type {
  ContentPillar,
  MonetizationProfile,
  PipelineStage,
  ProductionRun,
  TopicItem,
  TopicStatus,
} from '../types/pipeline';
import type { TopicProvenance } from '../types/provenance';
import { useJobs } from '../hooks/useJobs';
import { evaluateMonetizationReadiness } from '../utils/qaValidator';
import { kindLabel } from '../utils/jobFormat';
import { classifyScheduleSlot } from '../utils/timelinessMetrics';
import { useOptionalSessionUser } from './SessionUserContext';
import { Gauge } from './aicanvas/andromeda/components/Gauge';

interface StudioHomeViewProps {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  activeTopic: TopicItem;
  activeRun?: ProductionRun;
  provenance?: TopicProvenance | null;
  monetization: MonetizationProfile;
  platformReadiness?: Record<PublishPlatformId, boolean>;
  scheduleSlots?: PublicationScheduleSlot[];
  schedulingConfig?: SchedulingConfig;
  isAdmin: boolean;
  onSelectStage: (stage: PipelineStage) => void;
  onOpenTopicInStage: (topicId: number, stage: PipelineStage) => void;
  onPullNextQueued: () => void;
  onOpenAdminPublishing?: () => void;
  onReviewClaims?: () => void;
}

interface StudioTodoItem {
  id: string;
  tone: 'error' | 'warning' | 'info' | 'neutral';
  category: string;
  title: string;
  detail: string;
  actionLabel: string;
  onAction: () => void;
}

const STATUS_BADGE: Record<TopicStatus, { label: string; cls: string }> = {
  queued: { label: 'Queued', cls: 'ember-badge-neutral' },
  scripting: { label: 'Scripting', cls: 'ember-badge-warning' },
  storyboard: { label: 'Storyboard', cls: 'ember-badge-info' },
  producing: { label: 'Producing', cls: 'ember-badge-brand' },
  published: { label: 'Published', cls: 'ember-badge-success' },
};

function nextIncompleteStage(run?: ProductionRun): 2 | 3 | 4 | 5 {
  if (!run?.stage2) return 2;
  if (!run.stage3) return 3;
  if (!run.stage4) return 4;
  return 5;
}

function completedStageCount(run?: ProductionRun): number {
  let count = 1; // Stage 1 seed always exists
  if (run?.stage2) count += 1;
  if (run?.stage3) count += 1;
  if (run?.stage4) count += 1;
  if (run?.stage5) count += 1;
  return count;
}

function todoAccent(tone: StudioTodoItem['tone']): string {
  if (tone === 'error') return 'border-l-2 border-l-[var(--color-error)] bg-[var(--color-error-container)]/15';
  if (tone === 'warning') return 'border-l-2 border-l-[var(--color-on-warning-container)] bg-[var(--color-warning-container)]/20';
  if (tone === 'info') return 'border-l-2 border-l-[var(--color-tertiary)] bg-[var(--color-surface-container-low)]/75';
  return 'border-l-2 border-l-[var(--color-outline)] bg-[var(--color-surface-container-low)]/50';
}

function todoBadgeClass(tone: StudioTodoItem['tone']): string {
  if (tone === 'error') return 'ember-badge-error';
  if (tone === 'warning') return 'ember-badge-warning';
  if (tone === 'info') return 'ember-badge-info';
  return 'ember-badge-neutral';
}

export function StudioHomeView({
  topics,
  pillars,
  runs,
  activeTopic,
  activeRun,
  provenance = null,
  monetization,
  platformReadiness,
  scheduleSlots = [],
  schedulingConfig,
  isAdmin,
  onSelectStage,
  onOpenTopicInStage,
  onPullNextQueued,
  onOpenAdminPublishing,
  onReviewClaims,
}: StudioHomeViewProps) {
  const user = useOptionalSessionUser();
  const jobsState = useJobs();

  const activeTopics = useMemo(() => topics.filter((t) => !t.archived), [topics]);
  const topicMap = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
  const pillarMap = useMemo(() => new Map(pillars.map((p) => [p.id, p])), [pillars]);

  const scheduleAlerts = useMemo(() => {
    if (!schedulingConfig || scheduleSlots.length === 0) return { overdueOrBlocked: [] as PublicationScheduleSlot[], upcoming: [] as PublicationScheduleSlot[] };
    const overdueOrBlocked: PublicationScheduleSlot[] = [];
    const upcoming: PublicationScheduleSlot[] = [];
    const now = new Date();
    const horizonMs = now.getTime() + 7 * 86_400_000;
    for (const s of scheduleSlots) {
      if (s.status === 'cancelled' || s.actualPublishedAt) continue;
      const { classification } = classifyScheduleSlot(s, schedulingConfig, now);
      if (classification === 'overdue' || classification === 'blocked' || classification === 'failed') {
        overdueOrBlocked.push(s);
      } else if (Date.parse(s.estimatedPublishAt) <= horizonMs) {
        upcoming.push(s);
      }
    }
    upcoming.sort((a, b) => a.estimatedPublishAt.localeCompare(b.estimatedPublishAt));
    return { overdueOrBlocked, upcoming };
  }, [scheduleSlots, schedulingConfig]);

  const counts = useMemo(() => {
    const map: Record<TopicStatus, number> = {
      queued: 0,
      scripting: 0,
      storyboard: 0,
      producing: 0,
      published: 0,
    };
    for (const t of activeTopics) map[t.status] += 1;
    return map;
  }, [activeTopics]);

  const inProgressCount = counts.scripting + counts.storyboard + counts.producing;
  const nextQueued = useMemo(
    () =>
      [...activeTopics]
        .filter((t) => t.status === 'queued')
        .sort((a, b) => a.priority - b.priority)[0] ?? null,
    [activeTopics],
  );

  const attentionJobs = useMemo(
    () => jobsState.recent.filter((j) => j.state === 'failed' || j.state === 'interrupted'),
    [jobsState.recent],
  );

  const readyPlatformsCount = useMemo(
    () =>
      (['youtube', 'tiktok', 'instagram', 'facebook'] as PublishPlatformId[]).filter((pid) =>
        Boolean(platformReadiness?.[pid]),
      ).length,
    [platformReadiness],
  );

  const readiness = useMemo(() => evaluateMonetizationReadiness(monetization), [monetization]);
  const igHealthy = Boolean(monetization.igAccountStatusChecked);
  const eligibleGatesCount = [
    readiness.tiktokEligible,
    readiness.ytCliffReady,
    igHealthy,
    readiness.fbFastTrackEligible,
  ].filter(Boolean).length;

  // Compute real, live Studio To-Dos prioritized by urgency
  const todos = useMemo<StudioTodoItem[]>(() => {
    const items: StudioTodoItem[] = [];

    // 1. Failed or interrupted background jobs
    for (const job of attentionJobs.slice(0, 2)) {
      items.push({
        id: `job-${job.id}`,
        tone: 'error',
        category: job.state === 'failed' ? 'Failed job' : 'Interrupted job',
        title: `${kindLabel(job.kind, job.sceneNumber)} failed on #${job.topicCode}`,
        detail: job.error?.message || 'Inspect diagnostics or retry this job from Stage 4.',
        actionLabel: 'Inspect job',
        onAction: () => onOpenTopicInStage(job.topicId, 4),
      });
    }

    // 1b. Overdue or auto-publish blocked schedule slots
    for (const slot of scheduleAlerts.overdueOrBlocked.slice(0, 2)) {
      const t = topicMap.get(slot.topicId);
      const code = t?.topicCode ?? String(slot.topicId).padStart(3, '0');
      const isGateErr = slot.status === 'blocked' || slot.status === 'failed';
      items.push({
        id: `sched-alert-${slot.id}`,
        tone: isGateErr ? 'error' : 'warning',
        category: isGateErr ? 'Auto-publish' : 'Overdue schedule',
        title: `#${code} ${slot.platformId ? `(${slot.platformId}) ` : ''}${isGateErr ? `auto-publish ${slot.status}` : 'missed estimated publish time'}`,
        detail: slot.autoPublishError || `Planned for ${new Date(slot.estimatedPublishAt).toLocaleString()}. Reschedule or log actual publish time.`,
        actionLabel: 'Open calendar',
        onAction: () => onSelectStage('calendar'),
      });
    }

    // 2. Active topic provenance approvals / claims sign-off
    if (provenance && activeTopic.status !== 'published') {
      const claimsNode = provenance.chain.find((n) => n.stage === 'claims');
      if (claimsNode && claimsNode.state !== 'approved') {
        items.push({
          id: `claims-${activeTopic.id}`,
          tone: 'warning',
          category: 'Editorial gate',
          title:
            claimsNode.state === 'needs_reapproval'
              ? `Re-sign off claims for #${activeTopic.topicCode}`
              : `Sign off research & claims for #${activeTopic.topicCode}`,
          detail: 'Claims sign-off is required before publishing the rendered master.',
          actionLabel: 'Review claims',
          onAction: () => {
            if (onReviewClaims) onReviewClaims();
            else onOpenTopicInStage(activeTopic.id, 4);
          },
        });
      }

      const reapprovalNodes = provenance.chain.filter(
        (n) => n.stage !== 'claims' && n.state === 'needs_reapproval',
      );
      for (const node of reapprovalNodes.slice(0, 2)) {
        items.push({
          id: `reapprove-${activeTopic.id}-${node.stage}`,
          tone: 'warning',
          category: 'Stale approval',
          title: `${node.stage[0].toUpperCase()}${node.stage.slice(1)} needs re-approval on #${activeTopic.topicCode}`,
          detail: 'An upstream edit changed the inputs tied to the previous approval.',
          actionLabel: node.stage === 'storyboard' ? 'Open Stage 3' : 'Open Stage 4',
          onAction: () => onOpenTopicInStage(activeTopic.id, node.stage === 'storyboard' ? 3 : 4),
        });
      }
    }

    // 3. Unresolved Critic flags or unsourced research stats on active topic
    const openCriticCount = activeRun?.stage3?.criticFlags.filter((f) => !f.resolved).length ?? 0;
    if (openCriticCount > 0) {
      items.push({
        id: `critic-${activeTopic.id}`,
        tone: 'warning',
        category: 'Critic gate',
        title: `Resolve ${openCriticCount} critic ${openCriticCount === 1 ? 'flag' : 'flags'} on #${activeTopic.topicCode}`,
        detail: 'Run AI Critic refinement or review flagged scenes in Stage 3 before rendering.',
        actionLabel: 'Open Stage 3',
        onAction: () => onOpenTopicInStage(activeTopic.id, 3),
      });
    }

    const unsourcedStats =
      activeRun?.stage2?.researchStats.filter((s) => !s.citations || s.citations.length === 0).length ?? 0;
    if (unsourcedStats > 0 && activeTopic.status !== 'published') {
      items.push({
        id: `unsourced-${activeTopic.id}`,
        tone: 'info',
        category: 'Citations',
        title: `Attach sources to ${unsourcedStats} stat${unsourcedStats === 1 ? '' : 's'} on #${activeTopic.topicCode}`,
        detail: 'Verified citations speed up Claims sign-off and strengthen factual accuracy.',
        actionLabel: 'Add sources',
        onAction: () => onOpenTopicInStage(activeTopic.id, 2),
      });
    }

    // 4. Unapplied Stage 5 feedback loop actions across any active run
    for (const topic of activeTopics) {
      const run = runs[topic.id];
      const pendingFeedback = run?.stage5?.feedbackActions.filter((a) => !a.applied).length ?? 0;
      if (pendingFeedback > 0) {
        items.push({
          id: `feedback-${topic.id}`,
          tone: 'info',
          category: 'Feedback loop',
          title: `Review ${pendingFeedback} telemetry action${pendingFeedback === 1 ? '' : 's'} from #${topic.topicCode}`,
          detail: 'Apply winning hooks, visual templates, and queue bumps back into Stages 1–3.',
          actionLabel: 'Review diff',
          onAction: () => onOpenTopicInStage(topic.id, 5),
        });
        break; // keep list crisp (show top episode with pending feedback)
      }
    }

    // 5. Publishing platform readiness (admin-only actionable setup)
    if (isAdmin && readyPlatformsCount === 0 && onOpenAdminPublishing) {
      items.push({
        id: 'setup-publishing',
        tone: 'neutral',
        category: 'Publishing setup',
        title: 'Connect publishing accounts (YouTube, TikTok, Reels)',
        detail: 'Configure official platform credentials or Zernio transport in Studio Administration.',
        actionLabel: 'Configure',
        onAction: onOpenAdminPublishing,
      });
    }

    // 6. Next queued episode ready to kick off
    if (nextQueued) {
      items.push({
        id: `next-queued-${nextQueued.id}`,
        tone: 'neutral',
        category: 'Up next in queue',
        title: `Start #${nextQueued.topicCode} · ${nextQueued.title}`,
        detail: nextQueued.learningPearl,
        actionLabel: 'Pull seed',
        onAction: onPullNextQueued,
      });
    }

    return items.slice(0, 6);
  }, [
    attentionJobs,
    scheduleAlerts.overdueOrBlocked,
    topicMap,
    provenance,
    activeTopic,
    activeRun,
    activeTopics,
    runs,
    isAdmin,
    readyPlatformsCount,
    nextQueued,
    onOpenTopicInStage,
    onOpenAdminPublishing,
    onReviewClaims,
    onPullNextQueued,
    onSelectStage,
  ]);

  // Recent / active episode runs to jump back into
  const recentRuns = useMemo(() => {
    return activeTopics
      .filter((t) => Boolean(runs[t.id]?.stage2) || t.id === activeTopic.id)
      .sort((a, b) => {
        if (a.id === activeTopic.id) return -1;
        if (b.id === activeTopic.id) return 1;
        return a.priority - b.priority;
      })
      .slice(0, 5);
  }, [activeTopics, runs, activeTopic.id]);

  const activeStageSteps: Array<{
    stage: 1 | 2 | 3 | 4 | 5;
    label: string;
    ready: boolean;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { stage: 1, label: '01 Queue', ready: true, icon: ListOrdered },
    { stage: 2, label: '02 Script', ready: Boolean(activeRun?.stage2), icon: FileText },
    { stage: 3, label: '03 Storyboard', ready: Boolean(activeRun?.stage3), icon: Layers },
    { stage: 4, label: '04 Render & QA', ready: Boolean(activeRun?.stage4), icon: Film },
    { stage: 5, label: '05 Publish', ready: Boolean(activeRun?.stage5), icon: Send },
  ];

  const primaryIsNextSeed = activeTopic.status === 'published' && Boolean(nextQueued);
  const resumeStage = nextIncompleteStage(activeRun);

  const pipelineBars: Array<{ label: string; count: number; color: string }> = [
    { label: 'Published', count: counts.published, color: 'bg-[var(--color-success)]' },
    { label: 'Producing (Stage 4)', count: counts.producing, color: 'bg-[var(--color-primary)]' },
    { label: 'Storyboard (Stage 3)', count: counts.storyboard, color: 'bg-[var(--color-tertiary)]' },
    { label: 'Scripting (Stage 2)', count: counts.scripting, color: 'bg-[var(--color-on-warning-container)]' },
    { label: 'Queued (Stage 1)', count: counts.queued, color: 'bg-[var(--color-outline)]' },
  ];

  const greeting = user?.displayName ? `Welcome back, ${user.displayName}` : 'Studio Overview';

  return (
    <div className="space-y-8" data-testid="studio-home">
      {/* Header + Single Primary CTA */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            MustangMation Studio · Command Center
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            {greeting}
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Track pipeline progress across {activeTopics.length} active topics, clear open editorial approvals and job alerts, and jump straight back into production.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onSelectStage(1)}
            className="btn btn-outline"
          >
            <ListOrdered className="size-4" aria-hidden="true" />
            Topic queue
          </button>
          {primaryIsNextSeed && nextQueued ? (
            <button
              type="button"
              onClick={onPullNextQueued}
              className="btn btn-primary"
            >
              Start next seed (<span className="ember-data">#{nextQueued.topicCode}</span>)
              <ArrowRight className="size-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onOpenTopicInStage(activeTopic.id, resumeStage)}
              className="btn btn-primary"
            >
              Resume <span className="ember-data">#{activeTopic.topicCode}</span> (Stage {resumeStage})
              <ArrowRight className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* 4-Up Executive KPI Strip */}
      <section aria-label="Studio KPI summary" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onSelectStage('catalogue')}
          className="ember-card-interactive p-5 text-left flex flex-col justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Episodes published</span>
            <Clapperboard className="size-4 text-[var(--color-success)] shrink-0" aria-hidden="true" />
          </div>
          <div>
            <p className="text-2xl font-bold ember-data text-[var(--color-on-surface)]">
              {counts.published}{' '}
              <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">
                / {activeTopics.length}
              </span>
            </p>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              {inProgressCount} in progress · {counts.queued} queued
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenTopicInStage(activeTopic.id, resumeStage)}
          className="ember-card-interactive p-5 text-left flex flex-col justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Active episode</span>
            <Sparkles className="size-4 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-base font-bold text-[var(--color-on-surface)] truncate">
              <span className="ember-data text-[var(--color-primary-strong)] mr-1.5">
                #{activeTopic.topicCode}
              </span>
              {activeTopic.title}
            </p>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
              {completedStageCount(activeRun)}/5 stages ready · {STATUS_BADGE[activeTopic.status].label}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenTopicInStage(activeTopic.id, 4)}
          className="ember-card-interactive p-5 text-left flex flex-col justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Background jobs</span>
            {attentionJobs.length > 0 ? (
              <AlertTriangle className="size-4 text-[var(--color-error)] shrink-0" aria-hidden="true" />
            ) : (
              <Activity className="size-4 text-[var(--color-tertiary)] shrink-0" aria-hidden="true" />
            )}
          </div>
          <div>
            <p className="text-2xl font-bold ember-data text-[var(--color-on-surface)]">
              {jobsState.active.length}{' '}
              <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">active</span>
            </p>
            <p
              className={`mt-1 text-xs ${
                attentionJobs.length > 0
                  ? 'font-semibold text-[var(--color-error)]'
                  : 'text-[var(--color-on-surface-variant)]'
              }`}
            >
              {attentionJobs.length > 0
                ? `${attentionJobs.length} job${attentionJobs.length === 1 ? '' : 's'} need attention`
                : 'No failed or interrupted jobs'}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectStage(5)}
          className="ember-card-interactive p-5 text-left flex flex-col justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="ember-overline text-[var(--color-on-surface-variant)]">Publishing &amp; gates</span>
            <TrendingUp className="size-4 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
          </div>
          <div>
            <p className="text-2xl font-bold ember-data text-[var(--color-on-surface)]">
              {readyPlatformsCount}{' '}
              <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">/ 4 connected</span>
            </p>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              {eligibleGatesCount}/4 monetization gates met
            </p>
          </div>
        </button>
      </section>

      {/* Main 2-Column Command Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Actionable To-Dos + Active Episode Quick Stepper */}
        <div className="xl:col-span-7 space-y-6">
          <section
            aria-labelledby="home-todos-heading"
            data-testid="home-todos"
            className="ember-card overflow-hidden"
          >
            <div className="p-5 sm:p-6 border-b border-[var(--color-outline-variant)] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2
                  id="home-todos-heading"
                  className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
                >
                  Actionable To-Dos
                </h2>
                <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)]">
                  Live items pulled from your active episode approvals, failed jobs, critic flags, and feedback loop.
                </p>
              </div>
              <span className="ember-badge ember-badge-neutral ember-data">
                {todos.length} open
              </span>
            </div>

            {todos.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <CheckCircle2 className="size-7 text-[var(--color-success)] mx-auto" aria-hidden="true" />
                <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                  All caught up
                </p>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  No pending approvals, failed jobs, or unresolved feedback actions.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[var(--color-outline-variant)]">
                {todos.map((item) => (
                  <li
                    key={item.id}
                    className={`p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${todoAccent(item.tone)}`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`ember-badge min-h-[20px] px-1.5 text-[10px] ${todoBadgeClass(item.tone)}`}>
                          {item.category}
                        </span>
                        <span className="text-sm font-semibold text-[var(--color-on-surface)] break-words">
                          {item.title}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--color-on-surface-variant)] leading-5">
                        {item.detail}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={item.onAction}
                      className="btn btn-outline btn-sm shrink-0 self-start sm:self-center"
                    >
                      {item.actionLabel}
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Active Episode 5-Stage Quick Jump */}
          <section aria-labelledby="home-active-episode" className="ember-card p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="ember-overline text-[var(--color-primary-strong)]">Active episode workspace</p>
                <h2
                  id="home-active-episode"
                  className="mt-1 text-lg font-semibold text-[var(--color-on-surface)] break-words"
                >
                  <span className="ember-data text-[var(--color-primary-strong)] mr-1.5">
                    #{activeTopic.topicCode}
                  </span>
                  {activeTopic.title}
                </h2>
                <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                  {activeTopic.learningPearl}
                </p>
              </div>
              <span className={`ember-badge shrink-0 ${STATUS_BADGE[activeTopic.status].cls}`}>
                {STATUS_BADGE[activeTopic.status].label}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {activeStageSteps.map((step) => {
                const Icon = step.icon;
                return (
                  <button
                    key={step.stage}
                    type="button"
                    onClick={() => onOpenTopicInStage(activeTopic.id, step.stage)}
                    className={`rounded-[var(--radius-md)] border p-2.5 text-left transition-colors cursor-pointer flex flex-col gap-1.5 ${
                      step.ready
                        ? 'border-[var(--color-success)]/35 bg-[var(--color-success-container)]/20 hover:bg-[var(--color-success-container)]/35'
                        : 'border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] hover:bg-[var(--color-surface-container)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <Icon className="size-3.5 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
                      {step.ready ? (
                        <CheckCircle2 className="size-3.5 text-[var(--color-success)] shrink-0" aria-hidden="true" />
                      ) : (
                        <Clock className="size-3.5 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <span className="text-xs font-semibold text-[var(--color-on-surface)] truncate">
                      {step.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Right: Upcoming Schedule + Pipeline Health + Recent Episodes + Monetization Snapshot */}
        <div className="xl:col-span-5 space-y-6">
          {/* Upcoming Publication Schedule */}
          <section aria-labelledby="home-upcoming-schedule" className="ember-card p-5 sm:p-6 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="size-4 text-[var(--color-primary-strong)]" aria-hidden="true" />
                <h2
                  id="home-upcoming-schedule"
                  className="text-base font-semibold text-[var(--color-on-surface)]"
                >
                  Upcoming Schedule (7d)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onSelectStage('calendar')}
                className="btn btn-outline btn-sm text-xs"
              >
                Open calendar
              </button>
            </div>
            {scheduleAlerts.upcoming.length === 0 ? (
              <p className="text-xs text-[var(--color-on-surface-variant)]">
                No publications scheduled in the next 7 days. Plan your upcoming drops in Schedule &amp; Calendar.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--color-outline-variant)]">
                {scheduleAlerts.upcoming.slice(0, 4).map((slot) => {
                  const t = topicMap.get(slot.topicId);
                  return (
                    <li key={slot.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--color-on-surface)] truncate">
                          <span className="ember-data text-[var(--color-primary-strong)] mr-1.5">
                            #{t?.topicCode ?? slot.topicId}
                          </span>
                          {t?.title ?? `Topic #${slot.topicId}`}
                        </p>
                        <p className="text-[11px] text-[var(--color-on-surface-variant)] ember-data mt-0.5 flex items-center gap-1.5">
                          <span>
                            {new Date(slot.estimatedPublishAt).toLocaleString(undefined, {
                              weekday: 'short',
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </span>
                          <span>· {slot.platformId ?? 'All platforms'}</span>
                          {slot.autoPublish && (
                            <span className="inline-flex items-center gap-0.5 text-[var(--color-primary-strong)] font-sans font-semibold">
                              <Zap className="size-2.5" /> Auto
                            </span>
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenTopicInStage(slot.topicId, 5)}
                        className="btn btn-outline btn-sm text-[11px] shrink-0"
                      >
                        Stage 5
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Pipeline Stage Distribution */}
          <section aria-labelledby="home-pipeline-health" className="ember-card p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="home-pipeline-health"
                className="text-base font-semibold text-[var(--color-on-surface)]"
              >
                Pipeline Distribution
              </h2>
              <button
                type="button"
                onClick={() => onSelectStage(1)}
                className="ember-link text-xs font-semibold cursor-pointer"
              >
                View all {activeTopics.length}
              </button>
            </div>
            <div className="space-y-3">
              {pipelineBars.map((bar) => {
                const pct = activeTopics.length > 0 ? Math.round((bar.count / activeTopics.length) * 100) : 0;
                return (
                  <div key={bar.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[var(--color-on-surface)] font-medium">{bar.label}</span>
                      <span className="ember-data text-[var(--color-on-surface-variant)]">
                        {bar.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--color-surface-container)] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${bar.color}`}
                        style={{ width: `${Math.max(bar.count > 0 ? 4 : 0, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Recent & Active Runs */}
          <section aria-labelledby="home-recent-runs" className="ember-card overflow-hidden">
            <div className="p-5 border-b border-[var(--color-outline-variant)] flex items-center justify-between gap-2">
              <h2 id="home-recent-runs" className="text-base font-semibold text-[var(--color-on-surface)]">
                In-Progress &amp; Recent Episodes
              </h2>
              <button
                type="button"
                onClick={() => onSelectStage('catalogue')}
                className="ember-link text-xs font-semibold cursor-pointer"
              >
                Catalogue
              </button>
            </div>
            <ul className="divide-y divide-[var(--color-outline-variant)]">
              {recentRuns.map((topic) => {
                const run = runs[topic.id];
                const pillar = pillarMap.get(topic.pillarId);
                const statusMeta = STATUS_BADGE[topic.status];
                const targetStage = topic.status === 'published' ? 5 : nextIncompleteStage(run);
                return (
                  <li key={topic.id} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="ember-data text-xs font-semibold text-[var(--color-primary-strong)] shrink-0">
                          #{topic.topicCode}
                        </span>
                        <span className="text-sm font-medium text-[var(--color-on-surface)] truncate">
                          {topic.title}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)] truncate">
                        {pillar ? `P${pillar.code} · ${pillar.name}` : 'Unassigned'} · {completedStageCount(run)}/5 stages
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`ember-badge min-h-[20px] px-1.5 text-[10px] ${statusMeta.cls}`}>
                        {statusMeta.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenTopicInStage(topic.id, targetStage)}
                        className="btn btn-outline btn-sm px-2.5"
                      >
                        Open
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Monetization Gate Snapshot */}
          <section aria-labelledby="home-monetization" className="ember-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 id="home-monetization" className="text-base font-semibold text-[var(--color-on-surface)]">
                Monetization Gates
              </h2>
              <div className="flex items-center gap-2">
                {isAdmin && onOpenAdminPublishing && (
                  <button
                    type="button"
                    onClick={onOpenAdminPublishing}
                    className="btn btn-ghost btn-sm px-2"
                  >
                    <Settings2 className="size-3.5" aria-hidden="true" />
                    Accounts
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSelectStage(5)}
                  className="ember-link text-xs font-semibold cursor-pointer"
                >
                  Stage 5
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[
                {
                  label: 'TikTok CRP',
                  short: 'CRP',
                  pct: Math.min(100, Math.round(Math.min(monetization.tiktokFollowers / 10_000, monetization.tiktokViews30d / 100_000) * 100)),
                  ok: readiness.tiktokEligible,
                },
                {
                  label: 'YT Shorts',
                  short: 'YPP',
                  pct: Math.min(100, Math.round((monetization.youtubeShortsViews90d / 10_000_000) * 100)),
                  ok: readiness.ytCliffReady,
                },
                {
                  label: 'IG Reels',
                  short: 'IG',
                  pct: igHealthy ? 100 : 35,
                  ok: igHealthy,
                },
                {
                  label: 'FB Track',
                  short: 'FB',
                  pct: Math.min(100, Math.round(Math.min(monetization.fbReelsPosted30d / 15, monetization.fbDistinctDays30d / 10) * 100)),
                  ok: readiness.fbFastTrackEligible,
                },
              ].map((gate) => (
                <div
                  key={gate.label}
                  className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/70 p-3 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--color-on-surface)] truncate">
                      {gate.label}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--color-on-surface-variant)]">
                      {gate.ok ? 'Eligible' : 'In progress'}
                    </p>
                  </div>
                  <Gauge
                    value={gate.pct}
                    max={100}
                    size="sm"
                    variant={gate.ok ? 'accent' : 'warning'}
                    style={gate.ok ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
                    unit="%"
                    label={gate.short}
                    ariaLabel={`${gate.label} ${gate.pct}%`}
                  />
                </div>
              ))}
            </div>
            <div className="pt-2 border-t border-[var(--color-outline-variant)] flex items-center justify-between text-xs text-[var(--color-on-surface-variant)]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-[var(--color-primary-strong)]" aria-hidden="true" />
                Playbook &amp; live QA rules
              </span>
              <button
                type="button"
                onClick={() => onSelectStage('playbook')}
                className="ember-link font-semibold cursor-pointer"
              >
                Open Playbook
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
