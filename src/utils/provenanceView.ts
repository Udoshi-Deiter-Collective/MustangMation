import type { ProductionRun } from '../types/pipeline';
import { wasCurrentWhenPublished } from './publishedVersion';
import type { ApprovalNode, ApprovalStage, ArtifactVersionView } from '../types/provenance';

export interface Badge {
  label: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'brand';
}

export type BuiltFromPart = 'storyboard' | 'voiceover' | 'captions';

const STAGE_LABELS: Record<ApprovalStage, string> = { storyboard: 'Storyboard', voiceover: 'Voiceover', master: 'Master', claims: 'Claims' };

export function stageLabel(stage: ApprovalStage): string {
  return STAGE_LABELS[stage];
}

const META_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
});
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function validDate(iso: string | null): Date | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return new Date(iso);
}

const shortHash = (hash: string): string => hash.slice(0, 8);

export function nodeBadge(node: Pick<ApprovalNode, 'state' | 'waitingOn'>): Badge {
  switch (node.state) {
    case 'approved': return { label: 'Approved', tone: 'success' };
    case 'needs_reapproval': return { label: 'Needs re-approval', tone: 'warning' };
    case 'not_approved': return { label: 'Not approved', tone: 'neutral' };
    case 'skipped': return { label: 'Skipped', tone: 'neutral' };
    case 'waiting': return { label: node.waitingOn ? `Waiting on ${node.waitingOn}` : 'Waiting', tone: 'neutral' };
  }
}

export function nodeMeta(node: Pick<ApprovalNode, 'state' | 'legacy' | 'approvedBy' | 'approvedAt' | 'approvedRevision'>): string | null {
  if (node.state === 'skipped') return 'Not needed. Audio comes from the video itself or is made during the render.';
  if (node.legacy) return 'Approved before approvals were tracked';
  if (!node.approvedBy && !node.approvedAt) return null;
  const parts: string[] = [node.approvedBy ? `Approved by ${node.approvedBy.label}` : 'Approved'];
  const when = validDate(node.approvedAt);
  // Newer ICU builds put a narrow no-break space before AM/PM; normalise so output is stable.
  if (when) parts.push(META_FORMAT.format(when).replace(/ /g, ' '));
  if (node.approvedRevision) parts.push(`revision ${shortHash(node.approvedRevision)}`);
  return parts.join(' · ');
}

export function versionBadges(v: Pick<ArtifactVersionView, 'status' | 'published' | 'legacy' | 'purgedAt'>): Badge[] {
  const badges: Badge[] = [];
  switch (v.status) {
    case 'active': badges.push({ label: 'Current', tone: 'info' }); break;
    case 'superseded': badges.push({ label: 'Superseded', tone: 'neutral' }); break;
    case 'failed': badges.push({ label: 'Failed QA', tone: 'error' }); break;
    case 'pending': badges.push({ label: 'In progress', tone: 'neutral' }); break;
    case 'cancelled': badges.push({ label: 'Cancelled', tone: 'neutral' }); break;
    case 'purged': break;
  }
  if (v.published && v.status !== 'failed' && v.status !== 'purged') badges.push({ label: 'Published', tone: 'brand' });
  if (v.legacy) badges.push({ label: 'Legacy, provenance unknown', tone: 'neutral' });
  if (v.status === 'purged' || v.purgedAt) badges.push({ label: 'Removed', tone: 'neutral' });
  return badges;
}

export function builtFromLine(v: Pick<ArtifactVersionView, 'storyboardRevision' | 'voiceoverRevision' | 'captionRevision'>): string | null {
  const parts: string[] = [];
  if (v.storyboardRevision) parts.push(`Storyboard ${shortHash(v.storyboardRevision)}`);
  if (v.voiceoverRevision) parts.push(`Voiceover ${shortHash(v.voiceoverRevision)}`);
  if (v.captionRevision) parts.push(`Captions ${shortHash(v.captionRevision)}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function builtFromTitle(
  v: Pick<ArtifactVersionView, 'storyboardRevision' | 'voiceoverRevision' | 'captionRevision' | 'jobId' | 'fingerprint'>,
  part: BuiltFromPart,
): string {
  const revision = part === 'storyboard' ? v.storyboardRevision : part === 'voiceover' ? v.voiceoverRevision : v.captionRevision;
  const name = part.charAt(0).toUpperCase() + part.slice(1);
  const pieces = [revision ? `${name} revision ${revision}` : name];
  if (v.jobId) pieces.push(`job ${v.jobId}`);
  if (v.fingerprint) pieces.push(`fingerprint ${v.fingerprint}`);
  return pieces.join(' · ');
}

export function purgedText(purgedAt: string | null, deletedBy?: string | null): string {
  const when = validDate(purgedAt);
  return `This version was ${deletedBy ? `deleted by ${deletedBy}` : 'removed by the retention policy'}${when ? ` on ${DAY_FORMAT.format(when)}` : ''}.`;
}

/** Why this version cannot be deleted, or null when it can. The server applies the same rules. */
export function deleteBlockedReason(
  v: Pick<ArtifactVersionView, 'status' | 'published' | 'createdAt' | 'supersededAt'>, topicPublished: boolean, run?: ProductionRun,
): string | null {
  if (v.published || (v.status === 'active' && topicPublished) || wasCurrentWhenPublished(v, run)) return "Published versions can't be deleted.";
  if (v.status === 'pending') return 'Still being made.';
  return null;
}

export function approveToast(stage: ApprovalStage): string {
  if (stage === 'claims') return 'Claims signed off.';
  return `${stageLabel(stage)} approved.`;
}

/** Provenance is shown only for the topic it belongs to; another topic's copy is never a stand-in (P3 WR-03). */
export function provenanceForTopic<T extends { topicId: number }>(provenance: T | null, topicId: number | null): T | null {
  return provenance !== null && topicId !== null && provenance.topicId === topicId ? provenance : null;
}

/**
 * Orders overlapping provenance responses (fetches and approvals): each request takes a ticket when it starts, and a
 * response is applied only if no later-started request has already been applied. An older fetch that lands after an
 * approval therefore cannot revert the chain (P3 WR-03).
 */
export function createResponseOrder(): { start: () => number; accept: (ticket: number) => boolean } {
  let issued = 0;
  let applied = 0;
  return {
    start: () => {
      issued += 1;
      return issued;
    },
    accept: (ticket) => {
      if (ticket < applied) return false;
      applied = ticket;
      return true;
    },
  };
}
