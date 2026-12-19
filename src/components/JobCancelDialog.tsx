import { useEffect, useRef, type RefObject } from 'react';
import { Loader2 } from 'lucide-react';
import type { JobView } from '../types/jobs';
import { kindLabel, providerLabel } from '../utils/jobFormat';
import { useFocusTrap } from '../utils/useFocusTrap';

interface JobCancelDialogProps {
  job: JobView | null;
  open: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  /** Where focus lands on close when the opener is gone (e.g. the tray title); default none. */
  fallbackRef?: RefObject<HTMLElement | null>;
}

export function JobCancelDialog({ job, open, busy, onConfirm, onClose, fallbackRef }: JobCancelDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const visible = open && job !== null;

  useFocusTrap({
    active: visible,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: keepRef,
    isBusy: () => busy,
    restoreFallbackRef: fallbackRef,
  });

  // Disabled buttons drop focus to <body>; keep it on the dialog while the cancel is in flight.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!visible || !busy || !dialog) return;
    const active = document.activeElement;
    const stranded = !dialog.contains(active) || (active instanceof HTMLButtonElement && active.disabled);
    if (stranded) dialog.focus();
  }, [visible, busy]);

  if (!visible || job === null) return null;

  const provider = providerLabel(job.provider);
  const providerBills = job.paid && job.providerAccepted;
  const body = providerBills
    ? `We'll ask ${provider} to stop and discard the result when it arrives. ${provider} may still charge for work it already accepted.`
    : 'The job stops and any partial files are discarded. You can start it again later.';

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="job-cancel-title"
      aria-describedby="job-cancel-body"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} aria-busy={busy} className="ember-modal w-full max-w-[480px] space-y-4 outline-none">
        <h2 id="job-cancel-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
          {`Cancel this ${kindLabel(job.kind, job.sceneNumber).toLowerCase()}?`}
        </h2>
        <p id="job-cancel-body" className="text-sm text-[var(--color-on-surface-variant)] break-words">
          {body}
        </p>
        <div className="flex justify-between gap-2">
          <button ref={keepRef} type="button" className="btn btn-outline" disabled={busy} onClick={onClose}>
            Keep job
          </button>
          <button type="button" className="btn btn-destructive min-w-[7.5rem]" disabled={busy} aria-busy={busy} onClick={onConfirm}>
            {busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
            {busy ? 'Cancelling…' : 'Cancel job'}
          </button>
        </div>
      </div>
    </div>
  );
}
