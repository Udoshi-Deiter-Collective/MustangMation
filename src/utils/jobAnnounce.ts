import type { JobView } from '../types/jobs';
import { TERMINAL_JOB_STATES } from '../types/jobs';
import { announcementText, kindLabel, stepLabel } from './jobFormat';

const MILESTONES = [25, 50, 75, 100] as const;

function plain(job: JobView): string {
  // Step names without live numbers: percent is only voiced at milestones.
  return stepLabel(job.step, { ...job, progressPct: null, queuePosition: null });
}

/** What a screen reader should hear for this update, or null for silence. Never per-percent. */
export function progressAnnouncement(prev: JobView | null, next: JobView): string | null {
  if (prev === null) return null;
  if (prev.state !== next.state && TERMINAL_JOB_STATES.includes(next.state)) return announcementText(next);
  if (prev.step !== next.step) return plain(next);
  if (next.step === 'encoding' && next.progressPct !== null) {
    const before = prev.progressPct ?? 0;
    const crossed = MILESTONES.filter((m) => before < m && next.progressPct !== null && next.progressPct >= m);
    const top = crossed[crossed.length - 1];
    if (top !== undefined) return `${kindLabel(next.kind, next.sceneNumber)}: encoding, ${top} percent.`;
  }
  return null;
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

function spokenElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(plural(h, 'hour'));
  if (m > 0) parts.push(plural(m, 'minute'));
  if (s > 0 || parts.length === 0) parts.push(plural(s, 'second'));
  return parts.join(' ');
}

/** aria-valuetext for the progress bar. */
export function indeterminateValueText(job: JobView, now: number): string {
  if (job.step === 'encoding' && job.progressPct !== null) return `Encoding ${Math.round(job.progressPct)}%`;
  const start = Date.parse(job.startedAt ?? job.createdAt);
  const elapsed = Number.isNaN(start) ? 0 : now - start;
  return `${plain(job)}, ${spokenElapsed(elapsed)} elapsed`;
}
