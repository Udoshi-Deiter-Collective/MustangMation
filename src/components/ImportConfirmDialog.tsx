import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import type { ErrorNotice } from '../utils/apiError';
import { useFocusTrap } from '../utils/useFocusTrap';
import { ErrorReference } from './ErrorReference';

interface ImportConfirmDialogProps {
  open: boolean;
  fileName: string;
  counts: { topics: number; pillars: number; runs: number };
  busy: boolean;
  error: ErrorNotice | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ImportConfirmDialog({ open, fileName, counts, busy, error, onConfirm, onCancel }: ImportConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Fallback when the file input that opened this is gone: the sidebar Import control.
  const fallbackRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    fallbackRef.current = document.querySelector<HTMLElement>('input[aria-label="Import studio workspace JSON"]');
  }, [open]);

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: onCancel,
    initialFocusRef: cancelRef,
    isBusy: () => busy,
    restoreFallbackRef: fallbackRef,
  });

  // Both buttons are disabled while importing, which drops focus to <body>; keep it on the dialog instead.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !busy || !dialog) return;
    const active = document.activeElement;
    // The browser drops focus from a control that just became disabled a moment later, so do not wait for that.
    const stranded = !dialog.contains(active) || (active instanceof HTMLButtonElement && active.disabled);
    if (stranded) dialog.focus();
  }, [open, busy]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-confirm-title"
      aria-describedby="import-confirm-body"
      data-testid="import-confirm-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} aria-busy={busy} className="ember-modal w-full max-w-[480px] space-y-4 outline-none">
        <h2 id="import-confirm-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
          Replace all workspace data?
        </h2>
        <p id="import-confirm-body" className="text-sm text-[var(--color-on-surface-variant)] break-words">
          {`Importing ${fileName} replaces every topic, pillar, run and section in your workspace with ${counts.topics} topics, ${counts.pillars} pillars and ${counts.runs} runs. The server saves a safety snapshot of the current data first.`}
        </p>
        {error && (
          <div role="alert" className="ember-alert ember-alert-error" data-testid="import-confirm-error">
            <div className="min-w-0">
              <p className="break-words">{error.message}</p>
              <ErrorReference correlationId={error.correlationId} className="mt-1" />
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn btn-outline" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" data-testid="confirm-import" className="btn btn-primary" disabled={busy} onClick={onConfirm}>
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            Replace all data
          </button>
        </div>
      </div>
    </div>
  );
}
