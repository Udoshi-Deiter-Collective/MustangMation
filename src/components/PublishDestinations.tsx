import type { PublishPlatformId } from '../types/admin';

export const PLATFORM_LABELS: Record<PublishPlatformId, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};

interface Props {
  readiness?: Record<PublishPlatformId, boolean>;
  available?: PublishPlatformId[];
  selected: PublishPlatformId[];
  onChange: (ids: PublishPlatformId[]) => void;
}

export function PublishDestinations({ readiness, available, selected, onChange }: Props) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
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
            {PLATFORM_LABELS[id]}
            <span className="ml-auto text-xs">{!ready ? 'Connect account' : sent ? 'Sent' : 'Ready'}</span>
          </label>
        );
      })}
    </div>
  );
}
