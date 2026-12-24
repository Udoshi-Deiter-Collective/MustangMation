import { useState } from 'react';
import { ArrowLeft, Clapperboard, Loader2 } from 'lucide-react';
import type { StoryboardScene } from '../types/pipeline';
import type { SceneClipView } from '../types/provenance';
import { defaultStyleOf } from '../data/visualStyles';
import { useJobs } from '../hooks/useJobs';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { submitJobApi } from '../utils/jobsApi';
import { jobsStore, selectControlJob } from '../utils/jobsStore';
import { newIdempotencyKey } from '../utils/studioRequest';
import { CLIP_MAX_SEC, clipSeconds, estimateClipCostUsd, formatUsd } from '../utils/videoClips';
import type { VisualStyles } from '../hooks/useVisualStyles';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import { ErrorReference } from './ErrorReference';
import { SceneClipControls } from './SceneClipControls';

interface VideoGenerationPanelProps {
  topicId: number;
  topicCode: string;
  scenes: StoryboardScene[];
  /** Null until the topic's clips are loaded; nothing can be bought before that. */
  clips: SceneClipView[] | null;
  approved: boolean;
  styles: VisualStyles;
  /** The style saved on this video; null = the account's default. */
  style: VisualStyleSnapshot | null;
  /** Jumps back to Stage 2D where the video style is selected. */
  onChangeStyleInStage2: () => void;
  /** Saves pending edits first, so every clip is made from what is on screen. */
  onFlush: () => Promise<void>;
  /** An earlier matching clip was used again, which finishes no job. */
  onReused: () => void;
}

const plural = (n: number): string => `${n} scene${n === 1 ? '' : 's'}`;

export function VideoGenerationPanel({ topicId, topicCode, scenes, clips, approved, styles, style, onChangeStyleInStage2, onFlush, onReused }: VideoGenerationPanelProps) {
  const jobs = useJobs();
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);

  const rows = scenes.map((scene) => {
    const job = selectControlJob(jobs, { topicId, kind: 'scene_clip', sceneNumber: scene.sceneNumber });
    const running = job !== null && (job.state === 'queued' || job.state === 'running');
    const clip = clips?.find((c) => c.sceneNumber === scene.sceneNumber);
    return { scene, clip, running, ready: clip?.state === 'current', stale: clip?.state === 'stale' };
  });
  const ready = rows.filter((r) => r.ready).length;
  const running = rows.filter((r) => r.running).length;
  const todo = rows.filter((r) => !r.ready && !r.running).map((r) => r.scene);
  const tooLong = todo.filter((s) => clipSeconds(s) === null);
  const cost = formatUsd(estimateClipCostUsd(todo));
  const blocked = !approved
    ? 'Approve the storyboard to generate its video.'
    : tooLong.length > 0
      ? `Scene ${tooLong.map((s) => s.sceneNumber).join(', ')} is longer than ${CLIP_MAX_SEC} seconds. Split it into shorter scenes first.`
      : null;

  async function generate() {
    setSubmitting(true);
    setError(null);
    try {
      await onFlush();
      // One job per scene; the server returns the existing job if this is pressed twice, so nothing is bought twice.
      for (const scene of todo) {
        const response = await submitJobApi({ kind: 'scene_clip', topicId, sceneNumber: scene.sceneNumber }, newIdempotencyKey());
        jobsStore.track(response.job);
        if (response.deduplicated === 'succeeded') onReused();
      }
      setConfirming(false);
    } catch (err) {
      setError(toErrorNotice(err, 'Could not start the video.'));
    } finally {
      setSubmitting(false);
    }
  }

  const list = styles.styles ?? [];
  const listed = style ? list.find((s) => s.id === style.id) : undefined;
  const activeStyle = style ?? defaultStyleOf(list);
  const usingDefault = style === null;

  return (
    <section data-testid="video-generation" className="ember-card p-6 space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">3D. Video generation</h2>
          <p className="text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Google Omni films each scene with its narration, in the style chosen in Stage 2D. The storyboard stays as it is. Stage 4 joins the clips into the finished video.
          </p>
        </div>
        {todo.length > 0 && !confirming && (
          <button type="button" className="btn btn-primary shrink-0" disabled={blocked !== null || clips === null || submitting} onClick={() => setConfirming(true)}>
            <Clapperboard className="size-4" aria-hidden="true" />
            {ready + running === 0 ? 'Generate video' : `Generate ${plural(todo.length)}`}
          </button>
        )}
      </div>

      <div
        data-testid="stage3-video-style"
        className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/60 p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
      >
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-[var(--color-on-surface-variant)]">
              Video style
            </span>
            <span className="ember-badge ember-badge-brand">
              {styles.styles === null ? 'Loading style…' : activeStyle.name}
            </span>
            {styles.styles !== null && usingDefault && (
              <span className="ember-badge ember-badge-neutral">Default</span>
            )}
            {styles.styles !== null && style !== null && !listed && (
              <span className="ember-badge ember-badge-warning">Deleted from library</span>
            )}
          </div>
          {styles.styles !== null && (
            <p className="text-xs text-[var(--color-on-surface-variant)] leading-5">
              {activeStyle.prompt}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onChangeStyleInStage2}
          disabled={running > 0 || submitting}
          className="btn btn-outline btn-sm shrink-0"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Change in Stage 2D
        </button>
      </div>

      {clips !== null && (
        <p role="status" className="text-sm text-[var(--color-on-surface)]">
          {ready} of {plural(scenes.length)} ready{running > 0 ? `, ${running} being made` : ''}
          {rows.some((r) => r.stale) ? `. ${plural(rows.filter((r) => r.stale).length)} out of date (the scene, style or characters changed)` : ''}.
        </p>
      )}
      {todo.length > 0 && blocked && <p className="ember-alert ember-alert-info text-sm">{blocked}</p>}

      {confirming && todo.length > 0 && (
        <div data-testid="video-confirm" className="ember-alert ember-alert-warning flex-wrap items-center justify-between gap-3">
          <p>This makes {plural(todo.length)} and costs about {cost}, charged to your Google account.</p>
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={submitting || blocked !== null} aria-busy={submitting} onClick={() => void generate()}>
              {submitting && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              Generate for about {cost}
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={submitting} onClick={() => setConfirming(false)}>Not now</button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="ember-alert ember-alert-error text-sm">{error.message} <ErrorReference correlationId={error.correlationId} /></p>}

      <ul className="grid gap-4 lg:grid-cols-2">
        {rows.map(({ scene, clip, ready: current, stale }) => (
          <li key={scene.sceneNumber} data-testid={`clip-${scene.sceneNumber}`} className="flex gap-4 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-4">
            {clip?.downloadUrl && clip.state !== 'preview' ? (
              <video
                key={clip.versionId}
                src={`${clip.downloadUrl}#t=0.5`}
                controls
                playsInline
                preload="metadata"
                data-testid={`scene-video-${scene.sceneNumber}`}
                aria-label={`Video for scene ${scene.sceneNumber}`}
                className={`w-[152px] h-[270px] shrink-0 rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117] object-cover ${stale ? 'opacity-60' : ''}`}
              />
            ) : (
              <div className="w-[152px] h-[270px] shrink-0 rounded-[var(--radius-xl)] border border-dashed border-[var(--color-outline-variant)] flex items-center justify-center text-xs text-[var(--color-on-surface-variant)]">
                No video yet
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                Scene {scene.sceneNumber}
                {current && <span className="ember-badge ember-badge-success ml-2">Ready</span>}
                {stale && <span className="ember-badge ember-badge-warning ml-2">Out of date</span>}
              </p>
              <p className="text-xs text-[var(--color-on-surface-variant)] line-clamp-3">{scene.voiceover}</p>
              <SceneClipControls
                key={`${topicCode}-${scene.sceneNumber}`}
                topicId={topicId} topicCode={topicCode} scene={scene} provider="omni" approved={approved}
                hasVideo={current || stale} onFlush={onFlush} onReused={onReused}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
