import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { JobView } from '../types/jobs';
import { StudioApiError, toErrorNotice } from '../utils/apiError';
import { cancelJobApi, retryJobApi } from '../utils/jobsApi';
import { formatElapsed, jobBadge, kindLabel, providerLabel, stepLabel } from '../utils/jobFormat';
import { jobsStore } from '../utils/jobsStore';
import { pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';
import { useJobs, useJobsTrayPolling } from '../hooks/useJobs';
import { ErrorReference } from './ErrorReference';
import { JobCancelDialog } from './JobCancelDialog';
import { JobCostDialog } from './JobCostDialog';
import { JobProgressBar } from './JobProgressBar';

interface JobsTrayProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLButtonElement | null>;
  onOpenTopic: (topicId: number) => void;
}

function rowElapsed(job: JobView, now: number): string {
  const start = Date.parse(job.startedAt ?? job.createdAt);
  const end = job.finishedAt !== null ? Date.parse(job.finishedAt) : now;
  return formatElapsed(Number.isNaN(start) ? 0 : end - start);
}

interface RowProps {
  job: JobView;
  now: number;
  onCancel: (job: JobView) => void;
  onRetry: (job: JobView) => void;
  onOpenTopic: (job: JobView) => void;
}

function JobRow({ job, now, onCancel, onRetry, onOpenTopic }: RowProps) {
  const badge = jobBadge(job);
  const canRetry = job.state === 'interrupted' || (job.state === 'failed' && job.error?.retryable === true);
  const active = job.state === 'queued' || job.state === 'running';
  const failed = job.state === 'failed' || job.state === 'interrupted';
  const titleId = `job-tray-title-${job.id}`;
  const opLabel = `Topic ${job.topicCode}, ${kindLabel(job.kind, job.sceneNumber)}`;
  return (
    <li
      data-job-id={job.id}
      className={`flex flex-col gap-2.5 border-t border-[var(--color-outline-variant)] px-5 py-3.5 first:border-t-0 ${
        failed ? 'border-l-2 border-l-[var(--color-error)] bg-[var(--color-error-container)]/20' : ''
      }`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`ember-badge ember-badge-${badge.tone} shrink-0`}>{badge.label}</span>
          <p id={titleId} className="text-sm font-semibold text-[var(--color-on-surface)] break-words">
            {`${kindLabel(job.kind, job.sceneNumber)} · ${job.topicCode}`}
          </p>
        </div>
        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] break-words tabular-nums">
          {`Started by ${job.createdBy.label} · ${rowElapsed(job, now)} · ${stepLabel(job.step, job)}`}
        </p>
      </div>

      {active && (
        <JobProgressBar
          percent={job.progressPct}
          valueText={stepLabel(job.step, job)}
          labelledBy={titleId}
        />
      )}

      {failed && job.error && (
        <div className="space-y-1 text-xs">
          <p className="text-[var(--color-error)] break-words">{job.error.message}</p>
          <ErrorReference correlationId={job.error.correlationId ?? undefined} />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {active && job.canCancel && !job.cancelRequested && (
          <button type="button" className="btn btn-outline btn-sm" aria-label={`Cancel job: ${opLabel}`} onClick={() => onCancel(job)}>
            Cancel job
          </button>
        )}
        {canRetry && (
          <button type="button" className="btn btn-outline btn-sm" aria-label={`Retry job: ${opLabel}`} onClick={() => onRetry(job)}>
            Retry
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" data-row-action="open-topic" aria-label={`Open topic ${job.topicCode}`} onClick={() => onOpenTopic(job)}>
          Open topic
        </button>
      </div>
    </li>
  );
}

export function JobsTray({ open, onClose, anchorRef, onOpenTopic }: JobsTrayProps) {
  const state = useJobs();
  useJobsTrayPolling(open);

  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [cancelTarget, setCancelTarget] = useState<JobView | null>(null);
  const [retryTarget, setRetryTarget] = useState<JobView | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogOpen = cancelTarget !== null || retryTarget !== null;

  const lastFocusedId = useRef<string | null>(null);
  const prevActiveIds = useRef<string[]>([]);
  // A click outside closes the tray but must not pull focus back from what the user clicked (P3 WR-10).
  const restoreFocusOnClose = useRef(true);
  // After a row's cancel, its Cancel job button is gone; focus goes to the row's Open topic instead (UI-SPEC).
  const returnFocusToRow = useRef<string | null>(null);

  const close = () => {
    onClose();
    anchorRef.current?.focus();
  };

  useEffect(() => {
    if (open) restoreFocusOnClose.current = true;
  }, [open]);

  // Paused while a cancel or retry dialog is open: the dialog renders outside the tray and runs its own trap, and an
  // active tray trap would pull Tab out of it, so Tab could never reach "Cancel job" or "Retry anyway" (P3 WR-10).
  useFocusTrap({
    active: open,
    paused: dialogOpen,
    containerRef,
    onEscape: () => {
      if (!dialogOpen) close();
    },
    initialFocusRef: titleRef,
    lockScroll: false,
    shouldRestoreFocus: () => restoreFocusOnClose.current,
  });

  useEffect(() => {
    const jobId = returnFocusToRow.current;
    if (cancelTarget !== null || jobId === null) return;
    returnFocusToRow.current = null;
    const frame = requestAnimationFrame(() => {
      const row = containerRef.current?.querySelector<HTMLElement>(`[data-job-id="${CSS.escape(jobId)}"]`);
      const target = row?.querySelector<HTMLElement>('[data-row-action="open-topic"]') ?? titleRef.current;
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [cancelTarget]);

  useEffect(() => {
    if (!open || !state.active.some((j) => j.state === 'running' || j.state === 'queued')) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, state.active]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (dialogOpen) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (containerRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      restoreFocusOnClose.current = false;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, dialogOpen, anchorRef, onClose]);

  // A row that moves Active -> Recent must not drop focus to <body>.
  useEffect(() => {
    const previous = prevActiveIds.current;
    const currentIds = state.active.map((j) => j.id);
    prevActiveIds.current = currentIds;
    const focused = lastFocusedId.current;
    const container = containerRef.current;
    if (!open || !container || focused === null || !previous.includes(focused) || currentIds.includes(focused)) return;
    // Focus survived (row not remounted): nothing to repair.
    if (container.contains(document.activeElement) && document.activeElement !== container) return;
    const following = previous.slice(previous.indexOf(focused) + 1).find((id) => currentIds.includes(id));
    const row = following ? container.querySelector<HTMLElement>(`[data-job-id="${CSS.escape(following)}"]`) : null;
    const moved = container.querySelector<HTMLElement>(`[data-job-id="${CSS.escape(focused)}"]`);
    const target = (row ?? moved)?.querySelector<HTMLElement>('button') ?? titleRef.current;
    target?.focus();
  }, [open, state.active]);

  if (!open) return null;

  const noJobsAtAll = state.loaded && state.active.length === 0 && state.recent.length === 0;
  const topicOpener = (job: JobView) => {
    onOpenTopic(job.topicId);
    onClose();
  };

  const confirmCancel = async () => {
    if (cancelTarget === null) return;
    const job = cancelTarget;
    setBusy(true);
    try {
      const result = await cancelJobApi(job.id);
      jobsStore.track(result.job);
      const bills = job.paid && job.providerAccepted;
      pushToast(bills ? `Job cancelled. ${providerLabel(job.provider)} may still bill for it.` : 'Job cancelled.', 'success');
      returnFocusToRow.current = job.id;
      setCancelTarget(null);
    } catch (err) {
      const notice = toErrorNotice(err, 'Could not cancel the job.');
      pushToast(notice.message, 'error', { correlationId: notice.correlationId });
      setCancelTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const runRetry = async (job: JobView, confirmPaid: boolean) => {
    setBusy(true);
    try {
      const result = await retryJobApi(job.id, confirmPaid ? { confirmPaid: true } : {});
      jobsStore.track(result.job);
      if (result.chained) jobsStore.track(result.chained);
      pushToast('Job queued again.', 'success');
      setRetryTarget(null);
    } catch (err) {
      // The server also asks for confirmation when a failed paid job already spent: show the cost warning then.
      if (!confirmPaid && err instanceof StudioApiError && err.code === 'JOB_RETRY_CONFIRM_REQUIRED') {
        setRetryTarget(job);
        return;
      }
      const notice = toErrorNotice(err, 'Could not retry the job.');
      pushToast(notice.message, 'error', { correlationId: notice.correlationId });
      setRetryTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const requestRetry = (job: JobView) => {
    if (job.paid && job.state === 'interrupted') setRetryTarget(job);
    else void runRetry(job, false);
  };

  const rowProps = { now, onCancel: setCancelTarget, onRetry: requestRetry, onOpenTopic: topicOpener };

  return (
    <>
      <div
        ref={containerRef}
        role="dialog"
        aria-labelledby={titleId}
        onFocusCapture={(event) => {
          const row = (event.target as HTMLElement).closest<HTMLElement>('[data-job-id]');
          lastFocusedId.current = row?.dataset.jobId ?? null;
        }}
        className="ember-card fixed left-2 right-2 top-14 z-40 flex max-h-[calc(100vh-96px)] flex-col overflow-hidden p-0 md:absolute md:left-auto md:right-0 md:top-full md:mt-2 md:w-[400px]"
      >
        <div className="flex items-start justify-between gap-3 p-6 pb-3">
          <div className="min-w-0">
            <h2 id={titleId} ref={titleRef} tabIndex={-1} className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)] outline-none">
              Jobs
            </h2>
            <p className="text-sm text-[var(--color-on-surface-variant)]">Renders, voiceovers and scene clips running across all topics.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-icon-sm shrink-0" aria-label="Close jobs" title="Close jobs" onClick={close}>
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pb-4">
          {state.pollingLost && (
            <div role="status" className="ember-alert ember-alert-warning mx-4 mb-3">
              <p>Can't reach the studio to update progress. Your job keeps running. Retrying…</p>
            </div>
          )}

          {state.error !== null && !state.loaded && (
            <div role="alert" className="ember-alert ember-alert-error mx-4 mb-3">
              <div className="min-w-0 space-y-2">
                <p>Could not load jobs.</p>
                <ErrorReference correlationId={toErrorNotice(state.error, '').correlationId} />
                <button type="button" className="btn btn-outline btn-sm" onClick={() => void jobsStore.refresh()}>
                  Retry loading
                </button>
              </div>
            </div>
          )}

          {noJobsAtAll ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-semibold text-[var(--color-on-surface)]">No jobs yet</p>
              <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
                Renders, voiceovers and scene clips you start will show up here with their progress.
              </p>
            </div>
          ) : (
            state.loaded && (() => {
              const attentionJobs = state.recent.filter(
                (j) => j.state === 'failed' || j.state === 'interrupted',
              );
              const settledRecent = state.recent.filter(
                (j) => j.state !== 'failed' && j.state !== 'interrupted',
              );
              return (
              <>
                {attentionJobs.length > 0 && (
                  <section className="mb-3">
                    <div className="flex items-center justify-between px-6 pb-1">
                      <p className="ember-overline text-[var(--color-error)] inline-flex items-center gap-1.5">
                        <AlertTriangle className="size-3.5" aria-hidden="true" />
                        Needs attention ({attentionJobs.length})
                      </p>
                    </div>
                    <ul aria-label="Jobs needing attention">
                      {attentionJobs.map((job) => (
                        <JobRow key={job.id} job={job} {...rowProps} />
                      ))}
                    </ul>
                  </section>
                )}
                <section>
                  <p className="ember-overline px-6 pb-1">Active</p>
                  {state.active.length === 0 ? (
                    <p className="px-6 py-3 text-sm text-[var(--color-on-surface-variant)]">Nothing is running right now.</p>
                  ) : (
                    <ul aria-label="Active jobs">
                      {state.active.map((job) => (
                        <JobRow key={job.id} job={job} {...rowProps} />
                      ))}
                    </ul>
                  )}
                </section>
                <section className="mt-3">
                  <p className="ember-overline px-6 pb-1">Recent</p>
                  <p className="px-6 pb-2 text-xs text-[var(--color-on-surface-variant)]">
                    Jobs from the last 24 hours. Older job records are kept for 90 days.
                  </p>
                  <ul aria-label="Recent jobs">
                    {settledRecent.map((job) => (
                      <JobRow key={job.id} job={job} {...rowProps} />
                    ))}
                  </ul>
                  {state.olderCursor !== null && (
                    <div className="px-6 pt-2">
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => void jobsStore.loadOlder()}>
                        Show older
                      </button>
                    </div>
                  )}
                </section>
              </>
              );
            })()
          )}
        </div>
      </div>

      <JobCancelDialog
        job={cancelTarget}
        open={cancelTarget !== null}
        busy={busy}
        onConfirm={() => void confirmCancel()}
        onClose={() => setCancelTarget(null)}
      />
      <JobCostDialog
        open={retryTarget !== null}
        variant="paid_retry"
        kind={retryTarget?.kind ?? 'render'}
        sceneNumber={retryTarget?.sceneNumber ?? null}
        provider={retryTarget?.provider ?? null}
        busy={busy}
        onConfirm={() => retryTarget && void runRetry(retryTarget, true)}
        onClose={() => setRetryTarget(null)}
      />
    </>
  );
}
