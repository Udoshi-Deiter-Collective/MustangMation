import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { ErrorReference } from './ErrorReference';
import { dismissToast, useToasts, type ToastItem } from '../utils/toast';

function ToastCard({ item }: { item: ToastItem }) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    // DESIGN.md: auto-dismiss after 5s (never auto-dismiss errors), pause on hover/focus.
    if (item.tone === 'error' || paused) return;
    const timer = window.setTimeout(() => dismissToast(item.id), 5000);
    return () => window.clearTimeout(timer);
  }, [item.id, item.tone, paused]);

  return (
    <div
      role={item.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="ember-toast pointer-events-auto flex items-start gap-3 max-w-[380px] w-full"
    >
      {item.tone === 'success' ? (
        <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 mt-0.5 text-[var(--color-inverse-primary)]" />
      ) : item.tone === 'error' ? (
        <AlertTriangle aria-hidden="true" className="size-4 shrink-0 mt-0.5 text-[var(--color-inverse-primary)]" />
      ) : (
        <Info aria-hidden="true" className="size-4 shrink-0 mt-0.5 text-[var(--color-inverse-primary)]" />
      )}
      <div className="flex-1 min-w-0">
        <p className="text-sm leading-5 break-words">{item.message}</p>
        <ErrorReference correlationId={item.correlationId} className="mt-1" />
      </div>
      <button
        type="button"
        onClick={() => dismissToast(item.id)}
        aria-label="Dismiss notification"
        title="Dismiss notification"
        className="shrink-0 p-1 rounded-[var(--radius-sm)] opacity-80 hover:opacity-100 cursor-pointer"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastRegion() {
  const items = useToasts();
  return (
    <div
      role="region"
      aria-label="Notifications"
      className="pointer-events-none fixed bottom-24 right-6 z-[60] flex flex-col items-end gap-2 max-w-[calc(100vw-32px)]"
    >
      {items.map((item) => (
        <ToastCard key={item.id} item={item} />
      ))}
    </div>
  );
}
