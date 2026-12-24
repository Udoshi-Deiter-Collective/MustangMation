import { AlertTriangle } from 'lucide-react';
import { narrationStaleMessage } from '../utils/provenanceCopy';

/** What changed. The action bar carries the button that fixes it. */
export function StaleNarrationAlert({ changedScenes }: { changedScenes: number[] }) {
  return (
    <div className="ember-alert ember-alert-warning" role="alert">
      <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div>
        <p className="text-sm font-semibold">Narration is out of date</p>
        <p className="text-sm">{narrationStaleMessage(changedScenes)}</p>
      </div>
    </div>
  );
}
