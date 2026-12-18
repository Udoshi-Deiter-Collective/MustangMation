import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { JobView } from '../types/jobs';
import { StudioApiError, toErrorNotice } from '../utils/apiError';
import { providerLabel } from '../utils/jobFormat';
import { cancelJobApi, retryJobApi } from '../utils/jobsApi';
import { jobsStore } from '../utils/jobsStore';
import { pushToast } from '../utils/toast';
import { JobCancelDialog } from './JobCancelDialog';
import { JobCostDialog } from './JobCostDialog';
import { JobStatusPanel } from './JobStatusPanel';

interface JobControlPanelProps {
  job: JobView;
  testId: string;
  dedupNotice?: 'running' | 'succeeded' | null;
  /** Re-submits the same request with force: true; the panel asks for cost confirmation first. */
  onNewTake?: () => Promise<void>;
  focusOnMount?: boolean;
  onDismiss?: () => void;
  children?: ReactNode;
}

/** Inline job panel plus the cancel, paid-retry and New take dialogs, shared by Stage 4 and scene clips. */
export function JobControlPanel({ job, testId, dedupNotice = null, onNewTake, focusOnMount = false, onDismiss, children }: JobControlPanelProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [retryOpen, setRetryOpen] = useState(false);
  const [takeOpen, setTakeOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (focusOnMount) wrapRef.current?.querySelector<HTMLElement>('[tabindex="-1"]')?.focus();
  }, [focusOnMount]);

  const fail = (err: unknown, fallback: string) => {
    const notice = toErrorNotice(err, fallback);
    pushToast(notice.message, 'error', { correlationId: notice.correlationId });
  };

  const confirmCancel = async () => {
    setBusy(true);
    try {
      const { job: updated } = await cancelJobApi(job.id);
      jobsStore.track(updated);
      pushToast(
        job.paid && job.providerAccepted
          ? `Job cancelled. ${providerLabel(job.provider)} may still bill for it.`
          : 'Job cancelled.',
        'success',
      );
      setCancelOpen(false);
    } catch (err) {
      setCancelOpen(false);
      fail(err, 'Could not cancel the job.');
    } finally {
      setBusy(false);
    }
  };

  const retry = async (confirmPaid: boolean) => {
    setBusy(true);
    try {
      const response = await retryJobApi(job.id, confirmPaid ? { confirmPaid: true } : {});
      jobsStore.track(response.job);
      setRetryOpen(false);
    } catch (err) {
      if (!confirmPaid && err instanceof StudioApiError && err.code === 'JOB_RETRY_CONFIRM_REQUIRED') {
        setRetryOpen(true);
      } else {
        setRetryOpen(false);
        fail(err, 'Could not retry the job.');
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmTake = async () => {
    if (!onNewTake) return;
    setBusy(true);
    try {
      await onNewTake();
      setTakeOpen(false);
    } catch (err) {
      setTakeOpen(false);
      fail(err, 'Could not start a new take.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={wrapRef} data-testid={testId}>
      <JobStatusPanel
        job={job}
        dedupNotice={dedupNotice}
        canCancel={job.canCancel}
        onCancel={() => setCancelOpen(true)}
        onRetry={() => void retry(false)}
        onNewTake={onNewTake ? () => setTakeOpen(true) : undefined}
        onDismiss={onDismiss}
      >
        {children}
      </JobStatusPanel>
      <JobCancelDialog job={job} open={cancelOpen} busy={busy} onConfirm={() => void confirmCancel()} onClose={() => setCancelOpen(false)} />
      <JobCostDialog
        open={retryOpen}
        variant="paid_retry"
        kind={job.kind}
        sceneNumber={job.sceneNumber}
        provider={job.provider}
        busy={busy}
        onConfirm={() => void retry(true)}
        onClose={() => setRetryOpen(false)}
      />
      <JobCostDialog
        open={takeOpen}
        variant="new_take"
        kind={job.kind}
        sceneNumber={job.sceneNumber}
        provider={job.provider}
        busy={busy}
        onConfirm={() => void confirmTake()}
        onClose={() => setTakeOpen(false)}
      />
    </div>
  );
}
