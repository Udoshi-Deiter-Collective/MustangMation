import { ArrowLeft } from 'lucide-react';
import type { VisualStyle, VisualStyleSnapshot } from '../types/visualStyle';
import { defaultStyleOf } from '../data/visualStyles';

interface VideoStyleSummaryProps {
  /** The account's styles; null while they load. */
  styles: VisualStyle[] | null;
  /** The style saved on this video; null = the account's default. */
  style: VisualStyleSnapshot | null;
  disabled: boolean;
  /** Opens Stage 2D, where the style is chosen. */
  onChange: () => void;
}

/** Shows the style a video will be made in. It is chosen in Stage 2D. */
export function VideoStyleSummary({ styles, style, disabled, onChange }: VideoStyleSummaryProps) {
  const active = style ?? defaultStyleOf(styles ?? []);
  const deleted = style !== null && !styles?.some((s) => s.id === style.id);
  return (
    <div
      data-testid="stage3-video-style"
      className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/60 p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-[var(--color-on-surface-variant)]">Video style</span>
          <span className="ember-badge ember-badge-brand">{styles === null ? 'Loading style…' : active.name}</span>
          {styles !== null && style === null && <span className="ember-badge ember-badge-neutral">Default</span>}
          {styles !== null && deleted && <span className="ember-badge ember-badge-warning">Deleted from library</span>}
        </div>
        {styles !== null && <p className="text-xs text-[var(--color-on-surface-variant)] leading-5">{active.prompt}</p>}
      </div>
      <button type="button" onClick={onChange} disabled={disabled} className="btn btn-outline btn-sm shrink-0">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Change in Stage 2D
      </button>
    </div>
  );
}
