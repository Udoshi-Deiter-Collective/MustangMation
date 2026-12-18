import { AlertTriangle } from 'lucide-react';
import { narrationStaleMessage } from '../utils/provenanceCopy';

export function StaleNarrationAlert({ changedScenes, paidProviderLabel, busy, onRegenerateThenRender }: {
  changedScenes: number[];
  paidProviderLabel: string | null;
  busy: boolean;
  onRegenerateThenRender: () => void;
}) {
  return (
    <div className="ember-alert ember-alert-error flex flex-col gap-3" role="alert">
      <div className="flex items-start gap-2">
        <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div>
          <p className="text-sm font-semibold">Narration is out of date</p>
          <p className="text-sm">{narrationStaleMessage(changedScenes)}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" onClick={onRegenerateThenRender} disabled={busy} aria-busy={busy}>
          Regenerate voiceover, then render
        </button>
        {paidProviderLabel && (
          <p className="text-xs">Regenerating uses {paidProviderLabel} credits. Nothing runs until you click.</p>
        )}
      </div>
    </div>
  );
}
