import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Ban, Check, ChevronDown, ChevronRight, CircleCheck, CircleX, Clock, Copy, Loader2, RotateCcw, Sparkles, Terminal, TriangleAlert } from 'lucide-react';
import type { JobState, JobView } from '../types/jobs';
import { indeterminateValueText, progressAnnouncement } from '../utils/jobAnnounce';
import { failureText, formatElapsed, jobBadge, kindLabel, providerLabel, stepLabel, stepList } from '../utils/jobFormat';
import { pushToast } from '../utils/toast';
import { ErrorReference } from './ErrorReference';
import { JobProgressBar } from './JobProgressBar';

export interface JobStatusPanelProps {
  job: JobView;
  dedupNotice?: 'running' | 'succeeded' | null;
  canCancel: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onNewTake?: () => void;
  onDismiss?: () => void;
  /** Artifact controls shown once the job has succeeded. */
  children?: ReactNode;
}

const ACTIVE: readonly JobState[] = ['queued', 'running'];

function relativeAgo(iso: string, now: number): string {
  const diff = Math.max(0, now - Date.parse(iso));
  const minutes = Math.floor(diff / 60000);
  if (Number.isNaN(minutes) || minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

function StateIcon({ state, cancelling }: { state: JobState; cancelling: boolean }) {
  const cls = 'size-3';
  if (cancelling) return <Loader2 className={`${cls} motion-safe:animate-spin`} aria-hidden="true" />;
  switch (state) {
    case 'queued':
      return <Clock className={cls} aria-hidden="true" />;
    case 'running':
      return <Loader2 className={`${cls} motion-safe:animate-spin`} aria-hidden="true" />;
    case 'succeeded':
      return <CircleCheck className={cls} aria-hidden="true" />;
    case 'failed':
      return <CircleX className={cls} aria-hidden="true" />;
    case 'cancelled':
      return <Ban className={cls} aria-hidden="true" />;
    case 'interrupted':
      return <TriangleAlert className={cls} aria-hidden="true" />;
  }
}

export function JobStatusPanel({
  job,
  dedupNotice = null,
  canCancel,
  onCancel,
  onRetry,
  onNewTake,
  onDismiss,
  children,
}: JobStatusPanelProps) {
  const headlineId = useId();
  const active = ACTIVE.includes(job.state);
  const [now, setNow] = useState(() => Date.now());
  const [announcement, setAnnouncement] = useState('');
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const prevRef = useRef<JobView | null>(null);

  // One timer per mounted panel, only while the job is still moving.
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    const text = progressAnnouncement(prevRef.current, job);
    prevRef.current = job;
    if (text !== null) setAnnouncement(text);
  }, [job]);

  const badge = jobBadge(job);
  const cancelling = job.state === 'running' && job.cancelRequested;
  const startMs = Date.parse(job.startedAt ?? job.createdAt);
  const endMs = active || job.finishedAt === null ? now : Date.parse(job.finishedAt);
  const elapsed = formatElapsed(Number.isNaN(startMs) ? 0 : endMs - startMs);
  const steps = stepList(job);
  const determinate = job.step === 'encoding' && job.progressPct !== null;
  const canRetry = job.state === 'interrupted' || (job.state === 'failed' && job.error?.retryable === true);

  const copyId = () => {
    navigator.clipboard.writeText(job.id).then(
      () => pushToast('Job ID copied.', 'success'),
      () => pushToast('Could not copy the job ID.', 'error'),
    );
  };

  return (
    <div className="space-y-3 rounded-md border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
      {dedupNotice === 'running' && (
        <div role="status" className="ember-alert ember-alert-info">
          <p>{`This is already running, started by ${job.createdBy.label} ${relativeAgo(job.createdAt, now)}. Showing its progress.`}</p>
        </div>
      )}
      {dedupNotice === 'succeeded' && (
        <div role="status" className="ember-alert ember-alert-info">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p>This was already made with the same inputs. Showing the existing result.</p>
            {onNewTake && (
              <button type="button" className="ember-link text-sm font-semibold" onClick={onNewTake}>
                New take
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className={`ember-badge ember-badge-${badge.tone} inline-flex items-center gap-1`}>
          <StateIcon state={job.state} cancelling={cancelling} />
          {badge.label}
        </span>
        <p id={headlineId} tabIndex={-1} className="text-sm font-semibold text-[var(--color-on-surface)] outline-none">
          {`${kindLabel(job.kind, job.sceneNumber)} · ${stepLabel(job.step, job)}`}
        </p>
      </div>

      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" aria-label="Steps">
        {steps.map((item, index) => (
          <li
            key={item.id}
            aria-current={item.status === 'current' ? 'step' : undefined}
            className={`flex items-center gap-1 ${
              item.status === 'current'
                ? 'font-semibold text-[var(--color-on-surface)]'
                : 'text-[var(--color-on-surface-variant)]'
            }`}
          >
            {item.status === 'done' && <Check className="size-3" aria-hidden="true" />}
            <span>{item.label}</span>
            {index < steps.length - 1 && <span aria-hidden="true">→</span>}
          </li>
        ))}
      </ol>

      {active && (
        <div className="space-y-1">
          <JobProgressBar
            percent={determinate ? job.progressPct : null}
            valueText={indeterminateValueText(job, now)}
            labelledBy={headlineId}
          />
          {!determinate && (
            <p className="hidden text-xs text-[var(--color-on-surface-variant)] motion-reduce:block">Working…</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-on-surface-variant)]">
        <span aria-hidden="true" className="tabular-nums">
          {elapsed}
        </span>
        <span>{`Started by ${job.createdBy.label}`}</span>
        <span className="inline-flex items-center gap-1">
          <span className="font-mono break-all">{job.id}</span>
          <button type="button" className="btn btn-ghost btn-icon-sm" aria-label="Copy job ID" title="Copy job ID" onClick={copyId}>
            <Copy className="size-3.5" aria-hidden="true" />
          </button>
        </span>
      </div>

      {job.state === 'succeeded' && (
        <div className="space-y-3">
          <p className="text-sm text-[var(--color-on-surface)]">{`Done in ${elapsed}.`}</p>
          {children}
          {onNewTake && dedupNotice !== 'succeeded' && (
            <div className="pt-1">
              <button type="button" className="btn btn-outline" onClick={onNewTake}>
                <Sparkles className="size-4" aria-hidden="true" />
                New take
              </button>
            </div>
          )}
        </div>
      )}

      {job.state === 'failed' && (
        <div role="alert" data-testid="job-error-recovery" className="ember-alert ember-alert-error flex-col items-stretch gap-2.5">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {job.error?.code && (
                <span className="ember-badge ember-badge-error ember-data min-h-[20px] px-1.5 text-[11px]">
                  {job.error.code}
                </span>
              )}
              {job.error?.status != null && (
                <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px]">
                  HTTP {job.error.status}
                </span>
              )}
              <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px]">
                Attempt {job.attempt} of {job.maxAttempts}
              </span>
              {job.provider && (
                <span className="ember-badge ember-badge-neutral min-h-[20px] px-1.5 text-[11px]">
                  {providerLabel(job.provider)}
                </span>
              )}
            </div>

            <p className="text-sm font-medium break-words">{failureText(job)}</p>

            <p className="text-xs opacity-90">
              <span className="font-semibold">Next step:</span>{' '}
              {canRetry
                ? job.paid && job.providerAccepted
                  ? 'Provider accepted the prior call — confirm before retrying to avoid duplicate spend.'
                  : 'Transient or recoverable failure — retry from the failed step below.'
                : 'Check Admin credentials, quota, or scene inputs before starting a fresh run.'}
            </p>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <ErrorReference correlationId={job.error?.correlationId ?? undefined} />
              <button
                type="button"
                aria-expanded={showDiagnostics}
                onClick={() => setShowDiagnostics((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-semibold underline underline-offset-2 cursor-pointer"
              >
                <Terminal className="size-3.5" aria-hidden="true" />
                {showDiagnostics ? 'Hide diagnostics' : 'Diagnostic details'}
                {showDiagnostics ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </button>
            </div>

            {showDiagnostics && (
              <pre className="ember-code text-[11px] whitespace-pre-wrap break-all mt-1">
{JSON.stringify(
  {
    jobId: job.id,
    kind: job.kind,
    failedStep: job.step,
    provider: job.provider ?? 'studio',
    attempt: `${job.attempt}/${job.maxAttempts}`,
    code: job.error?.code ?? 'UNKNOWN',
    httpStatus: job.error?.status ?? null,
    retryable: job.error?.retryable ?? false,
    correlationId: job.error?.correlationId ?? null,
    message: job.error?.message ?? null,
  },
  null,
  2,
)}
              </pre>
            )}
          </div>
        </div>
      )}

      {job.state === 'interrupted' && (
        <div role="alert" data-testid="job-error-recovery" className="ember-alert ember-alert-warning flex-col items-stretch gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="ember-badge ember-badge-warning ember-data min-h-[20px] px-1.5 text-[11px]">
              Interrupted at {stepLabel(job.step, job)}
            </span>
            <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px]">
              Attempt {job.attempt} of {job.maxAttempts}
            </span>
          </div>
          <p className="text-sm break-words">{failureText(job)}</p>
          <p className="text-xs opacity-90">
            <span className="font-semibold">Next step:</span> Retry to restart from a clean worker, or dismiss if the output is already usable.
          </p>
        </div>
      )}

      {job.state === 'cancelled' && (
        <p role="status" className="text-sm text-[var(--color-on-surface-variant)] break-words">
          {failureText(job)}
        </p>
      )}

      {(canRetry || (job.state === 'interrupted' && onDismiss) || (active && canCancel)) && (
        <div className="flex flex-wrap items-center gap-2">
          {canRetry && (
            <button type="button" className="btn btn-outline" onClick={onRetry}>
              <RotateCcw className="size-4" aria-hidden="true" />
              Retry job
            </button>
          )}
          {job.state === 'interrupted' && onDismiss && (
            <button type="button" className="btn btn-ghost" onClick={onDismiss}>
              Dismiss notice
            </button>
          )}
          {active && canCancel && !cancelling && (
            <button type="button" className="btn btn-outline btn-sm" onClick={onCancel}>
              Cancel job
            </button>
          )}
        </div>
      )}

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </div>
  );
}
