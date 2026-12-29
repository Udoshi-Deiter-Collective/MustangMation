import { useState } from 'react';
import { Clapperboard, Loader2 } from 'lucide-react';
import type { StoryboardScene } from '../types/pipeline';
import type { VideoTakeView } from '../types/provenance';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import { defaultStyleOf } from '../data/visualStyles';
import { useControlJob } from '../hooks/useJobs';
import type { VisualStyles } from '../hooks/useVisualStyles';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { submitJobApi } from '../utils/jobsApi';
import { jobsStore } from '../utils/jobsStore';
import { selectVideoTakeApi } from '../utils/provenanceApi';
import { newIdempotencyKey } from '../utils/studioRequest';
import { formatUsd } from '../utils/videoClips';
import {
  VIDEO_MODELS, VIDEO_MODEL_IDS, VIDEO_PROVIDERS, VIDEO_PROVIDER_IDS, defaultVideoModel, estimateVideoCostUsd, isVideoModelId, videoModelName, videoProblem,
  videoSeconds, videoShots, type VideoModelId, type VideoProviderReadiness, type VideoProviderId } from '../utils/wholeVideo';
import { ErrorReference } from './ErrorReference';
import { JobControlPanel } from './JobControlPanel';
import { VideoStyleSummary } from './VideoStyleSummary';

interface WholeVideoPanelProps {
  topicId: number;
  /** Which providers this studio can use. */
  /** The Admin's provider, which the model list starts on. */
  preferred: VideoProviderId | null;
  providers: VideoProviderReadiness;
  scenes: StoryboardScene[];
  characters: string;
  /** Null until the topic's videos are loaded; nothing can be bought before that. */
  takes: VideoTakeView[] | null;
  /** The finished video uses the selected take, rather than scene clips or drawn graphics. */
  inUse: boolean;
  approved: boolean;
  styles: VisualStyles;
  /** The style saved on this video; null = the account's default. */
  style: VisualStyleSnapshot | null;
  /** Opens Stage 2D, where the style is chosen. */
  onChangeStyleInStage2: () => void;
  /** Saves pending edits first, so the video is made from what is on screen. */
  onFlush: () => Promise<void>;
  /** The selected video changed without a job finishing. */
  onChanged: () => void;
}

const modelName = (id: string | null): string => (isVideoModelId(id) ? videoModelName(id) : 'Unknown model');
const listNames = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '');
/** OpenArt charges plan credits and only shows the amount once a video is made. */
const priceOf = (model: VideoModelId, seconds: number): string | null => {
  const usd = estimateVideoCostUsd(model, seconds);
  return usd === null ? null : formatUsd(usd);
};
const takeTime = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function WholeVideoPanel({ topicId, preferred, providers, scenes, characters, takes, inUse, approved, styles, style, onChangeStyleInStage2, onFlush, onChanged }: WholeVideoPanelProps) {
  const [chosen, setChosen] = useState<VideoModelId | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const job = useControlJob({ topicId, kind: 'video' });
  const running = job !== null && (job.state === 'queued' || job.state === 'running');

  const content = { style: (style ?? defaultStyleOf(styles.styles ?? [])).prompt, characters, ...videoShots(scenes) };
  const connected = VIDEO_PROVIDER_IDS.filter((id) => providers[id]);
  // With nothing connected the list still shows what could be, and `blocked` says what to do.
  const offered = connected.length > 0 ? connected : VIDEO_PROVIDER_IDS;
  const missing = VIDEO_PROVIDER_IDS.filter((id) => !providers[id]);
  const model = chosen && offered.includes(VIDEO_MODELS[chosen].provider) ? chosen : defaultVideoModel(content, providers, preferred);
  const provider = VIDEO_PROVIDERS[VIDEO_MODELS[model].provider];
  const seconds = videoSeconds(model, content.totalSec);
  const cost = seconds === null ? null : priceOf(model, seconds);
  const blocked = !approved ? 'Approve the storyboard to generate its video.' : videoProblem(model, content, providers);

  const selected = takes?.find((t) => t.selected) ?? null;
  // The same storyboard and model again is a new take; anything else is a first video for that combination.
  const anotherTake = takes?.some((t) => t.state === 'current' && t.model === model) === true;
  const action = takes?.length ? (anotherTake ? 'Make another take' : 'Generate again') : 'Generate picture only';

  async function attempt(work: () => Promise<void>, fallback: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(toErrorNotice(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  const generate = () => attempt(async () => {
    await onFlush();
    const response = await submitJobApi({ kind: 'video', topicId, model, ...(anotherTake ? { force: true } : {}) }, newIdempotencyKey());
    jobsStore.track(response.job);
    if (response.deduplicated === 'succeeded') onChanged();
    setConfirming(false);
  }, 'Could not start the video.');

  const use = (versionId: number) => attempt(async () => {
    await selectVideoTakeApi(topicId, versionId);
    onChanged();
  }, 'Could not switch to that video.');

  return (
    <section data-testid="whole-video" className="ember-card p-6 space-y-4">
      {!scenes.some(scene=>scene.panel || scene.pictorial) && <>
      <div className="space-y-1">
        <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">Generate a single take</h2>
        <p className="text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
          The whole storyboard is filmed in one pass, so people, objects and places carry through from scene to scene. This generates the picture only. Rendering adds the voiceover, captions and brand mark.
        </p>
      </div>

      <VideoStyleSummary styles={styles.styles} style={style} disabled={running || busy} onChange={onChangeStyleInStage2} />

      <div className="space-y-1">
        <label htmlFor="video-model" className="field-label text-xs">Video model</label>
        <select id="video-model" className="field-select w-full sm:w-auto" value={model} disabled={running || busy}
          onChange={(e) => { if (isVideoModelId(e.target.value)) { setChosen(e.target.value); setConfirming(false); } }}>
          {offered.map((providerId) => (
            <optgroup key={providerId} label={VIDEO_PROVIDERS[providerId].label}>
              {VIDEO_MODEL_IDS.filter((id) => VIDEO_MODELS[id].provider === providerId).map((id) => {
                const length = videoSeconds(id, content.totalSec);
                const { label, quality, maxSec } = VIDEO_MODELS[id];
                const price = length === null ? null : priceOf(id, length);
                return (
                  <option key={id} value={id} disabled={length === null}>
                    {label} · {quality} · {length === null ? `up to ${maxSec} s only` : `${length} s for ${price ? `about ${price}` : 'plan credits'}`}
                  </option>
                );
              })}
            </optgroup>
          ))}
        </select>
        <p className="text-xs text-[var(--color-on-surface-variant)]">
          {VIDEO_MODELS[model].note}{' '}
          <a href={provider.site} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-[var(--color-on-surface)]">Powered by {provider.label}</a>
        </p>
        {connected.length > 0 && missing.length > 0 && (
          <p data-testid="video-providers-missing" className="text-xs text-[var(--color-on-surface-variant)]">
            Not connected: {listNames(missing.map((id) => VIDEO_PROVIDERS[id].label))}. An admin can connect them in Admin, under AI &amp; Media.
          </p>
        )}
      </div>

      {blocked && <p data-testid="video-blocked" className="ember-alert ember-alert-info text-sm">{blocked}</p>}

      {confirming && !blocked && !running ? (
        <div data-testid="video-confirm" className="ember-alert ember-alert-warning flex-wrap items-center justify-between gap-3">
          <p>
            This makes one {seconds}-second video with {videoModelName(model)}
            {cost
              ? ` and costs about ${cost}, charged to your ${provider.account} account.`
              : `. It uses credits from the ${provider.account} account signed in on the studio server; ${provider.label} sets the amount.`}
          </p>
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-busy={busy} onClick={() => void generate()}>
              {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              {cost ? `Generate for about ${cost}` : 'Generate with plan credits'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setConfirming(false)}>Not now</button>
          </div>
        </div>
      ) : !running && (
        <button type="button" className={selected?.state === 'current' ? 'btn btn-outline' : 'btn btn-secondary'} disabled={blocked !== null || takes === null || busy} onClick={() => setConfirming(true)}>
          <Clapperboard className="size-4" aria-hidden="true" />
          {action}
        </button>
      )}

      </>}
      {error && <p role="alert" className="ember-alert ember-alert-error text-sm">{error.message} <ErrorReference correlationId={error.correlationId} /></p>}
      {job && <JobControlPanel job={job} testId="video-job-panel" />}

      {selected && (
        <div className="flex flex-col sm:flex-row gap-6">
          {selected.downloadUrl && (
            <video
              key={selected.versionId}
              src={`${selected.downloadUrl}#t=0.5`}
              controls
              playsInline
              preload="metadata"
              data-testid="whole-video-player"
              aria-label="Generated video"
              className={`w-[270px] h-[480px] shrink-0 rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[#0E1117] object-cover ${selected.state === 'stale' ? 'opacity-60' : ''}`}
            />
          )}
          <div className="min-w-0 flex-1 space-y-4">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                Take {selected.version} · {modelName(selected.model)}
                <span className={`ember-badge ml-2 ${selected.state === 'current' ? 'ember-badge-success' : 'ember-badge-warning'}`}>{selected.state === 'current' ? 'Ready' : 'Out of date'}</span>
              </p>
              <p className="text-sm text-[var(--color-on-surface-variant)]">
                {selected.state === 'current'
                  ? `${inUse ? 'Stage 4 uses this video.' : 'Stage 4 is set to use another picture; you can switch to this video there.'} Any sound you hear here is left out of the finished video.`
                  : 'The scenes, style or characters changed after this was made. Generate again to match them.'}
              </p>
            </div>
            {takes && takes.length > 1 && (
              <div>
                <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Other takes</h3>
                <ul className="mt-1 divide-y divide-[var(--color-outline-variant)]">
                  {takes.filter((t) => !t.selected).map((take) => (
                    <li key={take.versionId} data-testid={`take-${take.version}`} className="py-2 flex flex-wrap items-center justify-between gap-3 text-sm">
                      <span>
                        Take {take.version} · {modelName(take.model)} · {takeTime(take.createdAt)}
                        {take.state === 'stale' && <span className="ember-badge ember-badge-warning ml-2">Out of date</span>}
                      </span>
                      <span className="flex items-center gap-3">
                        {take.downloadUrl && <a className="ember-link text-xs font-semibold" href={take.downloadUrl} target="_blank" rel="noreferrer">Watch</a>}
                        <button type="button" className="btn btn-outline btn-sm" disabled={busy || running} onClick={() => void use(take.versionId)}>Use this take</button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
