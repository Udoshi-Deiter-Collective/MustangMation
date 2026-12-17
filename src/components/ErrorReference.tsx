import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { isCorrelationId, shortReference } from '../utils/apiError';

type CopyState = 'idle' | 'copied' | 'failed';

export function ErrorReference({ correlationId, className }: { correlationId?: string; className?: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (!isCorrelationId(correlationId)) return null;

  const flash = (next: CopyState) => {
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };

  const copy = () => {
    if (!navigator.clipboard?.writeText) {
      flash('failed');
      return;
    }
    navigator.clipboard.writeText(correlationId).then(() => flash('copied'), () => flash('failed'));
  };

  return (
    <span
      data-testid="error-reference"
      className={`inline-flex items-center gap-1.5 text-xs text-[var(--color-on-surface-variant)] ${className ?? ''}`}
    >
      Reference: <code className="ember-data" title={correlationId}>{shortReference(correlationId)}</code>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label="Copy full error reference"
        title="Copy full error reference"
        data-testid="copy-error-reference"
        onClick={copy}
      >
        {state === 'copied' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
      <span role="status" aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy unavailable — the full reference is in the tooltip' : ''}
      </span>
    </span>
  );
}
