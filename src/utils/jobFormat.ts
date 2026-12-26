import { JOB_STEPS } from '../types/jobs';
import type { Politeness } from './announce';
import type { JobKind, JobStepId, JobView } from '../types/jobs';

export interface JobStepItem {
  id: JobStepId | 'resumed';
  label: string;
  status: 'done' | 'current' | 'upcoming';
}

export type JobBadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'brand';

export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function queueLabel(position: number | null): string {
  if (position === null) return 'Queued';
  if (position <= 1) return 'Queued (next up)';
  return `Queued (${ordinal(position)})`;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function kindLabel(kind: JobKind, sceneNumber?: number | null): string {
  if (kind === 'render') return 'Master render';
  if (kind === 'tts') return 'Voiceover';
  if (kind === 'video') return 'Generated video';
  return sceneNumber != null ? `Video clip ${sceneNumber}` : 'Video clip';
}

const PROVIDERS: Record<string, string> = {
  runway: 'Runway',
  higgsfield: 'Higgsfield',
  fal: 'fal.ai',
  openart: 'OpenArt',
  veo: 'Veo',
  omni: 'Google Omni',
  gemini: 'Gemini',
  elevenlabs: 'ElevenLabs',
  deepgram: 'Deepgram',
  studio: 'Studio',
};

export function providerLabel(provider: string | null): string {
  if (provider === null) return 'Studio';
  return PROVIDERS[provider] ?? provider;
}

type StepContext = Pick<JobView, 'progressPct' | 'queuePosition' | 'provider' | 'params'>;

export function stepLabel(step: JobStepId, job: StepContext): string {
  switch (step) {
    case 'waiting_dependency':
      return 'Waiting for the step before';
    case 'queued':
      return queueLabel(job.queuePosition);
    case 'narration':
      return 'Narration';
    case 'captions':
      return 'Captions';
    case 'encoding':
      return job.progressPct === null ? 'Encoding' : `Encoding ${Math.round(job.progressPct)}%`;
    case 'qa_checks':
      return 'QA checks';
    case 'synthesizing':
      return 'Synthesizing narration';
    case 'fitting':
      return job.params.durationSec === undefined ? 'Fitting' : `Fitting to ${job.params.durationSec}s`;
    case 'saving':
      return 'Saving voiceover';
    case 'submitted':
      return `Submitted to ${providerLabel(job.provider)}`;
    case 'processing':
      return `Processing at ${providerLabel(job.provider)}`;
    case 'downloading':
      return 'Downloading video';
  }
}

export function stepList(job: JobView): JobStepItem[] {
  const ids: readonly JobStepId[] = job.steps.length > 0 ? job.steps : JOB_STEPS[job.kind];
  const currentIndex = job.state === 'succeeded' ? ids.length : ids.indexOf(job.step);
  const items: JobStepItem[] = ids.map((id, index) => ({
    id,
    // Queue position only matters while the job is still waiting; later it would read as stale.
    label: stepLabel(id, id === 'queued' && job.step !== 'queued' ? { ...job, queuePosition: null } : job),
    status: index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming',
  }));
  if (job.resumedAfterRestart) {
    const at = items.findIndex((item) => item.id === 'queued');
    items.splice(at + 1, 0, { id: 'resumed', label: 'Resumed after restart', status: 'done' });
  }
  return items;
}

export function jobBadge(job: JobView): { label: string; tone: JobBadgeTone } {
  switch (job.state) {
    case 'queued':
      return { label: 'Queued', tone: 'neutral' };
    case 'running':
      return job.cancelRequested ? { label: 'Cancelling', tone: 'warning' } : { label: 'Running', tone: 'info' };
    case 'succeeded':
      return { label: 'Done', tone: 'success' };
    case 'failed':
      return { label: 'Failed', tone: 'error' };
    case 'interrupted':
      return { label: 'Interrupted', tone: 'warning' };
    case 'cancelled':
      return job.error?.code === 'DEPENDENCY_FAILED'
        ? { label: 'Not started', tone: 'neutral' }
        : { label: 'Cancelled', tone: 'neutral' };
  }
}

export function failureText(job: JobView): string {
  if (job.state === 'interrupted') {
    return `Interrupted when the studio restarted. ${providerLabel(job.provider)} may or may not have started this work, so we didn't resubmit it. Retry?`;
  }
  if (job.state === 'cancelled') {
    if (job.error?.code === 'DEPENDENCY_FAILED') return job.error.message || 'Not started: voiceover did not finish.';
    const base = `Cancelled by ${(job.cancelledBy ?? job.createdBy).label}. The partial result was discarded.`;
    return job.paid && job.providerAccepted
      ? `${base} If the provider had accepted the work, it may still bill for it.`
      : base;
  }
  const message = job.error?.message ?? 'The job failed.';
  return job.error?.retryable && job.attempt > 1 ? `${message} We tried ${job.attempt} times.` : message;
}

export function announcementText(job: JobView): string {
  const operation = kindLabel(job.kind, job.sceneNumber);
  if (job.state === 'succeeded') return `${operation} finished for topic ${job.topicCode}.`;
  if (job.state === 'cancelled') return `${operation} cancelled.`;
  if (job.state === 'interrupted') return `${operation} was interrupted. You can retry it.`;
  const cause = job.error?.message.trim().replace(/\.$/, '') ?? '';
  const reference = job.error?.correlationId ? ` Reference ${job.error.correlationId}.` : '';
  return `${operation} failed for topic ${job.topicCode}.${cause === '' ? '' : ` ${cause}.`}${reference}`;
}

export function jobStartedText(job: JobView): string {
  return `${kindLabel(job.kind, job.sceneNumber)} started for topic ${job.topicCode}.`;
}

/** Failures interrupt; everything else waits its turn. */
export function announcementPoliteness(job: JobView): Politeness {
  return job.state === 'failed' ? 'assertive' : 'polite';
}
