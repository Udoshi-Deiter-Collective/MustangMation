import { useId, useRef, useState } from 'react';
import type { ClaimsCheckView, ClaimsDecision } from '../types/provenance';
import { claimsDecisionLine, claimsWarningCount } from '../utils/provenanceView';

interface ClaimsCheckProps {
  claims: ClaimsCheckView | undefined;
  /** Resolves once the answer is stored or refused; the caller reports either. */
  onDecide: (decision: ClaimsDecision, revision: string) => Promise<void>;
}

/** The AI critic's warnings about over-certain wording. Optional: publishing never waits for it. */
export function ClaimsCheck({ claims, onDecide }: ClaimsCheckProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const id = useId();
  if (!claims || claims.revision === null) return null;
  const { decision, revision, warnings } = claims;

  const decide = async (kind: ClaimsDecision) => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(kind, revision);
      setOpen(false);
      // The pressed button goes away with the decision, so focus moves to the section it belonged to.
      headingRef.current?.focus({ preventScroll: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="claims-check" aria-labelledby={`${id}-heading`} className="ember-card p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 ref={headingRef} id={`${id}-heading`} tabIndex={-1} className="text-base font-semibold text-[var(--color-on-surface)]">
            Claims check (optional)
          </h2>
          <p role="status" className="text-xs text-[var(--color-on-surface-variant)] break-words">
            {decision ? claimsDecisionLine(decision) : `${claimsWarningCount(warnings.length)} from the AI critic. You can publish either way.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={`${id}-list`} className="btn btn-outline btn-sm">
            {open ? 'Hide' : decision ? 'Show warnings' : 'Review'}
          </button>
          {!decision && (
            <button type="button" data-testid="skip-claims" onClick={() => void decide('skipped')} aria-disabled={busy} className="btn btn-outline btn-sm">
              Skip claims
            </button>
          )}
        </div>
      </div>
      <div id={`${id}-list`} hidden={!open} className="space-y-4">
        <ul className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)]">
          {warnings.map((w) => (
            <li key={w.key} className="py-3 space-y-1">
              <p className="text-xs text-[var(--color-on-surface-variant)]">{w.locationLabel}</p>
              <p className="text-sm text-[var(--color-on-surface)]">“{w.quote}”</p>
              <p className="text-xs text-[var(--color-on-surface-variant)]">{w.issue}</p>
              {w.suggestion && <p className="text-xs text-[var(--color-on-surface-variant)]">Suggestion: {w.suggestion}</p>}
            </li>
          ))}
        </ul>
        {!decision && (
          <button type="button" onClick={() => void decide('reviewed')} aria-disabled={busy} className="btn btn-outline btn-sm">
            Mark reviewed
          </button>
        )}
      </div>
    </section>
  );
}
