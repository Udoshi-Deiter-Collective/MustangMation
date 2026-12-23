import { useEffect, useState } from 'react';
import { PROVIDERS } from '../types/admin';
import type { SceneClip } from '../types/media';
import type { StoryboardScene } from '../types/pipeline';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { JobControlPanel } from './JobControlPanel';
import { useControlJob, useJobTransitions } from '../hooks/useJobs';
import { submitJobApi } from '../utils/jobsApi';
import { jobsStore } from '../utils/jobsStore';
import { estimateClipCostUsd, formatUsd } from '../utils/videoClips';
import type { SceneClipView } from '../types/provenance';
import { newIdempotencyKey, studioRequest } from '../utils/studioRequest';
import { pushToast } from '../utils/toast';

export function SceneClipControls({ topicId, topicCode, scene, provider, approved = true, staleClip, hasVideo = false, onFlush, onReused }: {
  topicId: number;
  topicCode: string;
  scene: StoryboardScene;
  provider: SceneClip['provider'];
  approved?: boolean;
  /** The scene changed after its clip was made. */
  staleClip?: SceneClipView;
  /** A generated video for this scene exists (shown as its thumbnail). */
  hasVideo?: boolean;
  onFlush?: () => Promise<void>;
  onReused?: () => void;
}) {
  const isOmni = provider === 'omni';
  const [clip, setClip] = useState<SceneClip | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dedup, setDedup] = useState<'running' | 'succeeded' | null>(null);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const url = `/api/media/scene-clips/${encodeURIComponent(topicCode)}/${scene.sceneNumber}`;
  const job = useControlJob({ topicId, kind: 'scene_clip', sceneNumber: scene.sceneNumber });
  const jobActive = job !== null && (job.state === 'queued' || job.state === 'running');

  // One read of the stored clip so an existing ready clip shows; progress comes from the job.
  useEffect(() => {
    let active = true;
    studioRequest<SceneClip | null>(url).then((result) => { if (active) setClip(result); })
      .catch((issue) => { if (active) setError(toErrorNotice(issue, 'Could not load the scene clip.')); });
    return () => { active = false; };
  }, [url]);

  // A finished job supersedes the stored read.
  useJobTransitions((transition) => {
    const { job: finished, to } = transition;
    if (finished.topicId !== topicId || finished.kind !== 'scene_clip' || finished.sceneNumber !== scene.sceneNumber) return;
    if (to === 'succeeded' && finished.result?.kind === 'scene_clip') setClip(finished.result.clip);
  });

  async function generate(force: boolean) {
    await onFlush?.();
    await submitJobApi(
      { kind: 'scene_clip', topicId, sceneNumber: scene.sceneNumber, ...(isOmni ? {} : { prompt: scene.visualAction?.trim() || scene.assetPrompt }), force: force || undefined },
      newIdempotencyKey(),
    ).then((response) => {
      jobsStore.track(response.job);
      setDedup(response.deduplicated);
      if (response.deduplicated === 'succeeded') onReused?.();
    });
  }

  async function start() {
    setSubmitting(true);
    setError(null);
    try {
      await generate(false);
    } catch (issue) {
      setError(toErrorNotice(issue, 'The scene clip request failed.'));
    } finally {
      setSubmitting(false);
    }
  }

  const shownClip = job?.state === 'succeeded' && job.result?.kind === 'scene_clip' ? job.result.clip : clip;

  return (
    <div className="mt-2 space-y-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
      <p className="text-xs font-semibold text-[var(--color-on-surface)]">
        Video clip · {PROVIDERS[shownClip?.provider ?? provider].label}
      </p>
      <p className="text-xs text-[var(--color-on-surface-variant)]">
        {isOmni
          ? `Makes only this scene, with its narration, for about ${formatUsd(estimateClipCostUsd([scene]))}.`
          : 'A silent preview to watch or download. It is not used in the finished video. Generation uses provider credits.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={submitting || jobActive || (isOmni && !approved)}
          aria-busy={submitting || jobActive}
          onClick={() => void start()}
          className="btn btn-outline btn-sm"
        >
          {isOmni ? (hasVideo ? 'Redo this scene' : 'Generate this scene') : shownClip ? 'Generate another clip' : 'Generate scene clip'}
        </button>
        {staleClip && !jobActive && (
          <>
            <span className="ember-badge ember-badge-warning">Out of date</span>
            {staleClip.downloadUrl && <a className="ember-link text-xs font-semibold" href={staleClip.downloadUrl} target="_blank" rel="noreferrer">Watch the old clip</a>}
          </>
        )}
        {shownClip?.status === 'failed' && !jobActive && (
          <span role="status" className="ember-badge ember-badge-error">
            Provider did not complete this clip
          </span>
        )}
      </div>
      {job && (
        <JobControlPanel
          job={job}
          testId={`clip-job-panel-${scene.sceneNumber}`}
          dedupNotice={dedup}
          onNewTake={async () => {
            await generate(true);
            pushToast('New take queued.', 'success');
          }}
        />
      )}
      {!isOmni && shownClip?.downloadUrl && (
        <div className="space-y-2">
          <video
            controls
            playsInline
            preload="none"
            className="max-h-64 max-w-full rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[#0E1117]"
            src={shownClip.downloadUrl}
          />
          <a className="ember-link inline-block text-xs font-semibold" href={shownClip.downloadUrl} download>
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
      {!isOmni && <a
        href="https://runwayml.com"
        target="_blank"
        rel="noreferrer"
        className="inline-block text-xs text-[var(--color-on-surface-variant)] underline underline-offset-2 hover:text-[var(--color-on-surface)]"
      >
        Powered by Runway
      </a>}
    </div>
  );
}
