import { Download } from 'lucide-react';
import type { ArtifactVersionView } from '../types/provenance';
import { providerLabel } from '../utils/jobFormat';

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

interface EarlierSceneClipsProps {
  topicCode: string;
  /** Clip versions whose file is still stored. */
  clips: readonly Pick<ArtifactVersionView, 'id' | 'sceneNumber' | 'version' | 'filename' | 'provider' | 'createdAt' | 'status'>[];
}

/** Clips made before the studio filmed the whole video in one pass. They can only be downloaded. */
export function EarlierSceneClips({ topicCode, clips }: EarlierSceneClipsProps) {
  if (clips.length === 0) return null;
  const ordered = [...clips].sort((a, b) => (a.sceneNumber ?? 0) - (b.sceneNumber ?? 0) || b.version - a.version);
  const hasReplaced = clips.some((clip) => clip.status === 'superseded');
  return (
    <details data-testid="earlier-scene-clips" className="ember-card p-5">
      <summary className="cursor-pointer text-sm font-semibold text-[var(--color-on-surface)]">Earlier scene clips ({clips.length})</summary>
      <p className="mt-3 max-w-[72ch] text-sm text-[var(--color-on-surface-variant)]">
        Scene clips are no longer generated or used in new videos. These files are kept so you can download them.
        {/* The retention policy deletes replaced versions, so promising to keep those would be untrue. */}
        {hasReplaced && ' Replaced clips are deleted 30 days after they were replaced, so download any you need.'}
      </p>
      <ul className="mt-3 divide-y divide-[var(--color-outline-variant)]">
        {ordered.map((clip) => {
          const replaced = clip.status === 'superseded';
          // The server treats a clip stored without a provider name as Runway's.
          const madeBy = providerLabel(clip.provider ?? 'runway');
          return (
            <li key={clip.id} className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0">
              <span className="text-sm text-[var(--color-on-surface)]">
                Scene {clip.sceneNumber} · {madeBy} · {DATE_FORMAT.format(new Date(clip.createdAt))}
                {replaced && <span className="ember-badge ember-badge-neutral ml-2">Replaced · v{clip.version}</span>}
              </span>
              <a
                className="btn btn-outline btn-sm"
                href={`/api/media/download/${encodeURIComponent(topicCode)}/${encodeURIComponent(clip.filename)}`}
                download
                aria-label={`Download scene ${clip.sceneNumber} clip${replaced ? `, version ${clip.version}` : ''}`}
              >
                <Download className="size-3.5" aria-hidden="true" />
                Download
              </a>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
