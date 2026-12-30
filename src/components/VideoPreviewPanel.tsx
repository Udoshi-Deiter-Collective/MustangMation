import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type { ProductionRun } from '../types/pipeline';
import { showStudioEmblem } from '../utils/productionRun';
import { fetchCaptionTimings } from '../utils/mediaQaApi';
import { announce } from '../utils/announce';
import { StudioApiError, toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { fetchTimeline, previewInput, type Preview, type TimelineResponse } from '../utils/previewApi';
import { ErrorReference } from './ErrorReference';

// Keep playback and media decoding out of the initial workspace load.
const PreviewPlayer = lazy(() => import('../video/PreviewPlayer').then((m) => ({ default: m.PreviewPlayer })));

interface VideoPreviewPanelProps {
  topicCode: string;
  requiredWording?: string;
  /** Still observe the saved timings while the operator is checking a master or overlay. */
  active?: boolean;
  embedded?: boolean;
  run: Pick<ProductionRun, 'format' | 'stage3' | 'stage4'>;
  title: string;
  /** Changes whenever the server may have new timings: a saved edit, or a finished voiceover or video. */
  refreshKey: unknown;
  /** The timings last loaded, for the parts of the stage that show the video's length. */
  onTimeline?: (response: TimelineResponse) => void;
}

function Notice({ tone, children }: { tone: 'info' | 'warning'; children: string }) {
  const Icon = tone === 'info' ? Info : AlertTriangle;
  return (
    <p className={`ember-alert ${tone === 'info' ? 'ember-alert-info' : 'ember-alert-warning'} text-sm`}>
      <Icon className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Plays the composition the finished video is made from, with the real voiceover once there is one. */
export function VideoPreviewPanel({ topicCode, requiredWording, run, title, refreshKey, onTimeline, active = true, embedded = false }: VideoPreviewPanelProps) {
  const hasCorrectedWords = Boolean(run.stage4?.captionTimings?.edited);
  const [response, setResponse] = useState<TimelineResponse | null>(null);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const [corrected, setCorrected] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [guides, setGuides] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onTimelineRef = useRef(onTimeline);
  useEffect(() => { onTimelineRef.current = onTimeline; });

  useEffect(() => {
    const controller = new AbortController();
    fetchTimeline(topicCode, controller.signal)
      .then(async (next) => {
        if (controller.signal.aborted) return;
        let usingCorrections = false;
        // Only the timing endpoint knows whether a correction still belongs to this take.
        // Never use an old basis or replace its authoritative scene cuts or tempo.
        if (hasCorrectedWords && next.timeline && next.voiceover) {
          const view = await fetchCaptionTimings(Number(topicCode), { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (view.available && view.source === 'editor' && Math.abs(view.durationSec-next.timeline.durationSec) < .04) {
            usingCorrections = true;
            next = { ...next, timeline: { ...next.timeline, words: view.words } };
          }
        }
        // Most refreshes change nothing; keeping the same object keeps the preview playing.
        setCorrected(usingCorrections);
        setResponse((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
        setError(null);
        setUnsaved(false);
        onTimelineRef.current?.(next);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const isUnsaved = err instanceof StudioApiError && err.status === 404;
        setResponse(null);
        setUnsaved(isUnsaved);
        setError(isUnsaved ? null : toErrorNotice(err, 'Could not load the preview.'));
      });
    return () => controller.abort();
  }, [topicCode, refreshKey, attempt, hasCorrectedWords, run.stage4?.captionTimings?.edited?.at]);

  const scenes = run.stage3?.scenes;
  const includeBrandMark = showStudioEmblem(run.stage4);
  const chosen = run.stage4?.pictureKind;
  const useFilm = chosen === undefined ? run.stage4?.visualSource !== 'studio' : chosen !== 'drawn';
  const preview = useMemo<Preview | null>(() => {
    if (!response || !scenes?.length) return null;
    try {
      return previewInput({ scenes, title, format: run.format, includeBrandMark, guides, response, topicCode, useFilm });
    } catch (err) {
      return { mode: 'problem', input: null, problem: toErrorNotice(err, 'The preview cannot be shown.').message };
    }
  }, [response, scenes, title, run.format, includeBrandMark, guides, topicCode, useFilm]);

  const mode = preview?.mode ?? null;
  const previousMode = useRef(mode);
  useEffect(() => {
    if (active && mode === 'narration' && previousMode.current !== null && previousMode.current !== 'narration') {
      announce('The preview now plays the voiceover.');
    }
    previousMode.current = mode;
  }, [mode, active]);

  if (!active || !scenes?.length) return null;
  const outOfSync = useFilm && response?.picture?.sync?.inSync === false ? response.picture.sync.reason : null;
  const guideChoice = preview?.input && (
    <label className="inline-flex items-center gap-2 text-sm text-[var(--color-on-surface)] cursor-pointer">
      <input type="checkbox" className="size-[18px]" checked={guides} onChange={(e) => setGuides(e.target.checked)} />
      Show safe zone and caption band
    </label>
  );
  return (
    <section data-testid="video-preview" aria-labelledby="video-preview-heading"
      className={embedded ? 'w-full space-y-2' : 'ember-card studio-board-preview p-4 space-y-2'}>
      <div className={embedded ? 'sr-only' : 'flex items-center justify-between gap-2'}>
        <h2 id="video-preview-heading" className="text-base font-semibold text-[var(--color-on-surface)]">
          {embedded ? 'Preview' : 'Free preview'}
        </h2>
        {!embedded && guideChoice}
      </div>

      {error && (
        <div role="alert" data-testid="preview-error" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-2">
            <p>{error.message}</p>
            <ErrorReference correlationId={error.correlationId} />
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          </div>
        </div>
      )}
      {unsaved && <Notice tone="info">The preview appears once the storyboard is saved.</Notice>}

      {preview?.mode === 'problem' && <Notice tone="warning">{preview.problem}</Notice>}
      {preview?.mode === 'planned' && (response?.voiceover ? (
        <Notice tone="info">This voiceover has no word timings, so these are the storyboard's planned timings. Generate the voiceover again to hear it here.</Notice>
      ) : (
        <p className="text-xs text-[var(--color-on-surface-variant)]">No voiceover yet. Using storyboard timing.</p>
      ))}
      {preview?.mode !== 'problem' && preview?.estimated && !corrected && (
        <Notice tone="warning">Caption timings are estimated for this voice. They may be off by a second or more.</Notice>
      )}
      {preview?.input && outOfSync && <Notice tone="warning">{`${outOfSync} The preview shows the drawn graphics.`}</Notice>}

      {preview?.input && (
        <>
          {embedded && guideChoice}
          <div className="studio-monitor mx-auto w-full max-w-[316px]">
            <Suspense fallback={<p className="text-sm text-[var(--color-on-surface-variant)]">Loading preview…</p>}>
              <PreviewPlayer input={preview.input} narrationSpeed={preview.narrationSpeed} narrationLeadSec={preview.narrationLeadSec} label="Video preview"
                onGuidesChange={setGuides} requiredWording={requiredWording}
                captionTiming={preview.mode === 'planned' ? 'planned storyboard' : corrected ? 'edited cues' : response?.timingSource ?? 'voiceover'} />
            </Suspense>
          </div>
          <p data-testid="preview-length" className="text-xs text-center text-[var(--color-on-surface-variant)]">
            Length: <span className="ember-data">{preview.input.timeline.durationSec.toFixed(1)} s</span>{' '}
            {preview.mode === 'narration' ? '(from the voiceover)' : '(planned)'}
          </p>
        </>
      )}
    </section>
  );
}
