import { useState, useRef, useEffect } from 'react';
import { Clapperboard, Loader2 } from 'lucide-react';
import type { PictureKind, ProductionRun } from '../types/pipeline';
import { useControlJob, useJobs } from '../hooks/useJobs';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import type { GenerateVideoPlan, GenerateVideoRequest } from '../utils/generateVideo';
import { generateVideoApi, planVideoApi, uploadPresenterImageApi } from '../utils/jobsApi';
import { providerLabel } from '../utils/jobFormat';
import { jobsStore } from '../utils/jobsStore';
import { newIdempotencyKey } from '../utils/studioRequest';
import { formatUsd } from '../utils/videoClips';
import { PRESENTER_UPLOAD_NOTICE, VIDEO_MODELS, VIDEO_MODEL_IDS, VIDEO_PROVIDERS, isVideoModelId, presenterModels, videoModelName, type VideoModelId, type VideoProviderReadiness } from '../utils/wholeVideo';
import { ErrorReference } from './ErrorReference';
import { JobControlPanel } from './JobControlPanel';

interface GenerateVideoPanelProps {
  topicId: number;
  topicCode: string;
  run?: ProductionRun;
  providers: VideoProviderReadiness;
  approved: boolean;
  /** Records the choice on the run; the server refuses to generate until it is saved. */
  onPictureChoice: (picture: PictureKind) => void;
  /** Saves pending edits; rejects when the server does not have them. */
  onFlush: () => Promise<void>;
  /** The server changed the run (a presenter image was added). */
  onRefreshWorkspace: () => void;
}

export const PICTURES: { id: PictureKind; label: string; help: string }[] = [
  { id: 'drawn', label: 'Slideshow', help: 'Still illustrations with camera moves and narration. No video model charge.' },
  { id: 'illustrated', label: 'Animated Video', help: 'Generate motion for each illustrated panel. Provider charges apply.' },
  { id: 'presenter', label: 'Presenter', help: 'Make a portrait speak your narration with HeyGen Avatar 6 Turbo. Provider charges apply.' },
];

/** The studio's own voice is free; a provider bills its own account. */
function voiceoverText({ action, provider }: GenerateVideoPlan['voiceover']): string {
  if (action === 'reuse') return 'Keeps the current voiceover.';
  if (provider === 'studio') return "Makes a new voiceover with the studio's own voice, at no charge.";
  return `Makes a new voiceover, billed by ${providerLabel(provider)}.`;
}

export function GenerateVideoPanel({ topicId, topicCode, run, providers, approved, onPictureChoice, onFlush, onRefreshWorkspace }: GenerateVideoPanelProps) {
  const presenter = 'fal_heygen_avatar_6_turbo' as const;
  const presenterReady = presenterModels(providers).includes(presenter);
  const panels = run?.stage3?.scenes.filter(scene=>scene.panel).length ?? 0;
  const [picture, setPicture] = useState<PictureKind>(run?.stage4?.pictureKind ?? (panels ? 'illustrated' : 'drawn'));
  const [film, setFilm] = useState<VideoModelId | null>(null);
  const [plan, setPlan] = useState<GenerateVideoPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const voiceoverJob = useControlJob({ topicId, kind: 'tts' });
  const pictureJob = useControlJob({ topicId, kind: 'video' });
  const renderJob = useControlJob({ topicId, kind: 'render' });
  const jobs = [voiceoverJob, pictureJob, renderJob];
  const active = jobs.find((job) => job?.state === 'running') ?? jobs.find((job) => job?.state === 'queued') ?? null;
  const history = useJobs().recent.filter(job => job.topicId === topicId && job.chainId);
  const latestChain = history[0]?.chainId;
  const shown = active ?? jobs.find(job => job?.state === 'failed' && (!latestChain || job.chainId === latestChain)) ?? null;

  const image = run?.stage4?.presenterImage;
  const chosen = picture === 'presenter' ? presenter : picture === 'illustrated' && !panels ? film : null;
  const request: GenerateVideoRequest = { topicId, picture, ...(chosen ? { model: chosen } : {}) };
  const filmModels = VIDEO_MODEL_IDS.filter((id) => VIDEO_MODELS[id].kind === 'illustrated' && providers[VIDEO_MODELS[id].provider]);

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

  const check = () => attempt(async () => {
    onPictureChoice(picture);
    await onFlush();
    setPlan(await planVideoApi(request));
  }, 'Could not work out what the video needs.');

  // Entering from an approved board only requests a quote. Start is the sole purchase action.
  // Rendering from the action bar or a second tab also invalidates a quote.
  const masterFile = run?.stage4?.masterRender?.filename;
  useEffect(() => { setPlan(null); }, [active?.id, masterFile, approved]);

  const reviewed = useRef(false);
  useEffect(()=>{
    if (!approved || !panels || reviewed.current || busy || active || run?.stage4?.masterRender || run?.stage4?.pictureKind!==picture || (picture==='presenter' && !image)) return;
    reviewed.current=true;
    void check();
  }, [approved,panels,active,busy,picture,image]);

  const confirm = (confirmed: GenerateVideoPlan) => attempt(async () => {
    // The choice made by the first click has rendered by now, so this save includes it.
    await onFlush();
    const response = await generateVideoApi({ ...request, maxUsd: confirmed.maxUsd }, newIdempotencyKey());
    response.jobs.forEach((job) => jobsStore.track(job));
    setPlan(null);
  }, 'Could not start the video.');

  const upload = (file: File) => attempt(async () => {
    await onFlush();
    await uploadPresenterImageApi(topicCode, file);
    onRefreshWorkspace();
    setPlan(null);
  }, 'Could not upload the image.');

  const price = (p: GenerateVideoPlan): string =>
    p.maxUsd === null ? 'It uses provider plan credits; the provider sets the amount.'
      : p.maxUsd === 0 ? 'No picture is bought.'
        : `Video generation costs ${p.exact ? 'about' : 'at most about'} ${formatUsd(p.maxUsd)}.`;

  return (
    <section data-testid="generate-video" className="ember-card p-6 space-y-4">
      <div className="space-y-1">
        <h2 className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">Generate video</h2>
        <p className="text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
          Voiceover, picture, captions and master in one go. You see the price before anything is bought.
        </p>
      </div>

      <fieldset className="grid gap-3 md:grid-cols-3" disabled={busy || active !== null}>
        <legend className="field-label mb-3">Picture</legend>
        {PICTURES.map((option) => (
          <label key={option.id} className="studio-option flex items-start gap-3 text-sm text-[var(--color-on-surface)]">
            <input type="radio" disabled={option.id === 'presenter' && !presenterReady} name="picture-kind"  className="mt-1" checked={picture === option.id}
              onChange={() => { reviewed.current=true; setPicture(option.id); onPictureChoice(option.id); setPlan(null); }} />
            <span>
              <span className="block font-semibold">{option.label}</span>
              <span className="text-[var(--color-on-surface-variant)]"> {option.id === 'presenter' && !presenterReady ? 'Connect fal.ai in Admin to use Presenter.' : option.help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {picture === 'illustrated' && !panels && filmModels.length > 0 && (
        <div className="space-y-1">
          <label htmlFor="film-model" className="field-label text-xs">Video generator</label>
          <select id="film-model" className="field-select w-full sm:w-auto" disabled={busy || active !== null} value={film ?? ''}
            onChange={(e) => { setFilm(isVideoModelId(e.target.value) ? e.target.value : null); setPlan(null); }}>
            <option value="">Studio default (set in Admin)</option>
            {filmModels.map((id) => <option key={id} value={id}>{VIDEO_PROVIDERS[VIDEO_MODELS[id].provider].label}: {VIDEO_MODELS[id].label}</option>)}
          </select>
        </div>
      )}

      {picture === 'presenter' && (
        <div className="space-y-2">
          <p className="text-sm">{PRESENTER_UPLOAD_NOTICE}</p>
          <label htmlFor="presenter-image" className="field-label text-xs">Presenter picture (upright 9:16)</label>
          <input id="presenter-image" type="file" accept="image/png,image/jpeg,image/webp" className="field-input text-sm" disabled={busy || active !== null}
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file); }} />
          {image && <p className="text-xs text-[var(--color-on-surface-variant)]">A {image.width} × {image.height} picture is saved. Choose a file to replace it.</p>}
        </div>
      )}

      {plan?.problem && <p data-testid="generate-blocked" className="ember-alert ember-alert-info text-sm">{plan.problem}</p>}

      {plan && !plan.problem && active === null ? (
        <div data-testid="generate-confirm" className="ember-alert ember-alert-warning flex-wrap items-center justify-between gap-3">
          <p>
            {voiceoverText(plan.voiceover)} 
            {plan.film.model && plan.film.action === 'new' && panels>0 && picture==='illustrated' && `Up to ${plan.film.seconds} newly generated seconds across ${panels} panels, timed to narration. `}
            {plan.film.model && plan.film.action === 'new' && (!panels || picture!=='illustrated') && `Makes a ${plan.film.seconds}-second picture with ${videoModelName(plan.film.model)}. `}
            {plan.film.action === 'reuse' && 'Keeps the current picture. '}
            {plan.film.action === 'reuse-if-fits' && 'Keeps the current picture if it still fits, and buys a new one if not. '}
            {price(plan)}
          </p>
          <div className="flex gap-2">
            <button type="button" data-action="start" className="btn btn-secondary btn-sm" disabled={busy || !approved} aria-busy={busy} onClick={() => void confirm(plan)}>
              {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              Start
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setPlan(null)}>Not now</button>
          </div>
        </div>
      ) : active === null && (
        <button type="button" data-action="quote" className="btn btn-secondary" disabled={!approved || busy || (picture === 'presenter' && (!presenterReady || !image))} aria-busy={busy} onClick={() => void check()}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Clapperboard className="size-4" aria-hidden="true" />}
          Generate video
        </button>
      )}
      {!approved && <p className="text-xs text-[var(--color-on-surface-variant)]">Approve the storyboard to generate its video.</p>}

      {error && <p role="alert" className="ember-alert ember-alert-error text-sm">{error.message} <ErrorReference correlationId={error.correlationId} /></p>}
      {shown && <JobControlPanel job={shown} testId="generate-job-panel" />}
      {history.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer">Generation history</summary>
          <div className="overflow-auto">
            <table className="w-full text-left">
              <thead><tr><th>Started</th><th>Run</th><th>Step</th><th>Attempt</th><th>Status</th></tr></thead>
              <tbody>{history.map(job => (
                <tr key={job.id}>
                  <td>{new Date(job.createdAt).toLocaleString()}</td>
                  <td title={job.chainId}>{job.chainId?.slice(0, 8)}</td>
                  <td>{job.kind === 'tts' ? 'Voiceover' : job.kind === 'video' ? 'Picture' : 'Render'}</td>
                  <td>{job.attempt}</td><td>{job.state}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
