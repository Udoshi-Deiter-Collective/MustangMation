import type { PublishPlatformId } from '../types/admin';

import { POST_LABELS as PLATFORM_LABELS } from '../utils/platformCopy';
export { PLATFORM_LABELS };

interface Props {
  readiness?: Record<PublishPlatformId, boolean>;
  available?: PublishPlatformId[];
  delivery?: (id: PublishPlatformId) => string;
  selected: PublishPlatformId[];
  onChange: (ids: PublishPlatformId[]) => void;
}

export function PublishDestinations({ readiness, available, delivery, selected, onChange }: Props) {
  return (
    <div className="studio-destinations grid gap-3 sm:grid-cols-2">
      {(Object.keys(PLATFORM_LABELS) as PublishPlatformId[]).map((id) => {
        const ready = Boolean(readiness?.[id]);
        const sent = ready && available && !available.includes(id);
        return (
          <label
            key={id}
            className="flex gap-2 items-center rounded-xl border border-[var(--color-outline-variant)] p-3 text-sm"
          >
            <input
              type="checkbox"
              disabled={!ready || sent}
              checked={ready && !sent && selected.includes(id)}
              onChange={(e) => onChange(e.target.checked ? [...selected, id] : selected.filter((x) => x !== id))}
            />
            <span>
              <strong className="block">{PLATFORM_LABELS[id]}</strong>
              <span className="block mt-1 text-xs text-[var(--color-on-surface-variant)]">
                {!ready ? 'Not connected' : sent ? 'Already sent' : delivery?.(id) || 'Ready'}
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
