import { useEffect, useState } from 'react';
import { PROVIDERS } from '../types/admin';
import type { SceneClip } from '../types/media';
import type { StoryboardScene } from '../types/pipeline';
import { studioRequest } from '../utils/studioRequest';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';

export function SceneClipControls({ topicCode, scene, provider }: {
  topicCode: string;
  scene: StoryboardScene;
  provider: SceneClip['provider'];
}) {
  const [clip, setClip] = useState<SceneClip | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const url = `/api/media/scene-clips/${encodeURIComponent(topicCode)}/${scene.sceneNumber}`;

  useEffect(() => {
    let active = true;
    studioRequest<SceneClip | null>(url).then((result) => { if (active) setClip(result); })
      .catch((issue) => { if (active) setError(toErrorNotice(issue, 'Could not load the scene clip.')); });
    return () => { active = false; };
  }, [url]);

  async function update(refresh: boolean) {
    setBusy(true);
    setError(null);
    try {
      setClip(await studioRequest<SceneClip | null>(url, 'POST', refresh
        ? { refresh: true }
        : { prompt: scene.visualAction?.trim() || scene.assetPrompt }));
    } catch (issue) {
      setError(toErrorNotice(issue, 'The scene clip request failed.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
      <p className="text-xs font-semibold text-[var(--color-on-surface)]">
        Scene clip · {PROVIDERS[clip?.provider ?? provider].label}
      </p>
      <p className="text-xs text-[var(--color-on-surface-variant)]">
        Preview or download this clip separately from the master. Generation uses provider credits.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void update(clip?.status === 'pending')}
          className="btn btn-outline btn-sm"
        >
          {clip?.status === 'pending'
            ? 'Check clip status'
            : clip
              ? 'Generate another clip'
              : 'Generate scene clip'}
        </button>
        {clip?.status === 'pending' && (
          <span role="status" className="ember-badge ember-badge-info">
            Processing at provider
          </span>
        )}
        {clip?.status === 'failed' && (
          <span role="status" className="ember-badge ember-badge-error">
            Provider did not complete this clip
          </span>
        )}
      </div>
      {clip?.downloadUrl && (
        <div className="space-y-2">
          <video
            controls
            playsInline
            preload="none"
            className="max-h-64 max-w-full rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[#0E1117]"
            src={clip.downloadUrl}
          />
          <a className="ember-link inline-block text-xs font-semibold" href={clip.downloadUrl} download>
            Download scene clip
          </a>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-[var(--color-error)]">
          {error.message}{' '}
          <ErrorReference correlationId={error.correlationId} />
        </p>
      )}
      <a
        href="https://runwayml.com"
        target="_blank"
        rel="noreferrer"
        className="inline-block text-xs text-[var(--color-on-surface-variant)] underline underline-offset-2 hover:text-[var(--color-on-surface)]"
      >
        Powered by Runway
      </a>
    </div>
  );
}
