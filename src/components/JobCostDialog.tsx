import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import type { JobKind } from '../types/jobs';
import { kindLabel, providerLabel } from '../utils/jobFormat';
import { useFocusTrap } from '../utils/useFocusTrap';

interface JobCostDialogProps {
  open: boolean;
  variant: 'new_take' | 'paid_retry';
  kind: JobKind;
  sceneNumber?: number | null;
  provider: string | null;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function JobCostDialog({ open, variant, kind, sceneNumber = null, provider, busy, onConfirm, onClose }: JobCostDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Fallback when the opener is gone: the current stage heading, resolved while the dialog is open.
  const fallbackRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const heading = document.getElementById('stage-heading');
    if (heading && !heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    fallbackRef.current = heading;
  }, [open]);

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: cancelRef,
    isBusy: () => busy,
    restoreFallbackRef: fallbackRef,
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !busy || !dialog) return;
    const active = document.activeElement;
    const stranded = !dialog.contains(active) || (active instanceof HTMLButtonElement && active.disabled);
    if (stranded) dialog.focus();
  }, [open, busy]);

  if (!open) return null;

  const subject = kindLabel(kind, sceneNumber);
  const providerName = providerLabel(provider);
  let title: string;
  let body: string;
  if (variant === 'paid_retry') {
    title = `Retry this ${subject.toLowerCase()}?`;
    body = kind === 'video' && provider === 'omni'
      ? 'Google Omni makes a video in separately paid steps. Retrying keeps the finished steps and pays for the rest. A step that was cut off part way may be charged again.'
      : `${providerName} may already have started this work, so retrying could be charged twice. Retry only if you're sure it did not finish.`;
  } else {
    title = 'Make a new take?';
    body =
      kind === 'render'
        ? 'This renders the master again with the same inputs. It uses no provider credits. The current version stays available.'
        : `This runs ${subject} again and uses ${providerName} credits, even though the inputs haven't changed. The current version stays available until retention removes it.`;
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="job-cost-title"
      aria-describedby="job-cost-body"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} aria-busy={busy} className="ember-modal w-full max-w-[480px] space-y-4 outline-none">
        <h2 id="job-cost-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
          {title}
        </h2>
        <p id="job-cost-body" className="text-sm text-[var(--color-on-surface-variant)] break-words">
          {body}
        </p>
        <div className="flex items-end justify-between gap-2">
          <button ref={cancelRef} type="button" className="btn btn-outline" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <div className="flex flex-col items-end gap-1">
            <button type="button" className="btn btn-secondary" disabled={busy} aria-busy={busy} onClick={onConfirm}>
              {busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
              {variant === 'paid_retry' ? 'Retry anyway' : 'Make new take'}
            </button>
            {variant === 'new_take' && (
              <p className="text-xs text-[var(--color-on-surface-variant)]">Recorded in the audit trail with your name.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
