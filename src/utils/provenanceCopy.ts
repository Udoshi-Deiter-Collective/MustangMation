import type { ApprovalStage, ReapprovalReason } from '../types/provenance';

const MAX_LISTED = 3;

/** "scene 2", "scenes 2 and 5", "scenes 2, 5 and 7", "scenes 2, 5, 7 and 3 more". */
export function formatChangedScenes(scenes: number[]): string {
  const sorted = [...new Set(scenes)].sort((a, b) => a - b);
  if (sorted.length === 0) return 'the narration';
  if (sorted.length === 1) return `scene ${sorted[0]}`;
  if (sorted.length <= MAX_LISTED) return `scenes ${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`;
  return `scenes ${sorted.slice(0, MAX_LISTED).join(', ')} and ${sorted.length - MAX_LISTED} more`;
}

export function narrationStaleMessage(scenes: number[]): string {
  return `Narration is out of date — ${formatChangedScenes(scenes)} changed.`;
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export function reapprovalReasonText(reason: ReapprovalReason, ctx: { stage: ApprovalStage; approvedBy: string | null; approvedAt: string | null }): string {
  switch (reason.kind) {
    case 'narration_changed': {
      const where = reason.scenes.length > 0 ? `in ${formatChangedScenes(reason.scenes)}` : '';
      const head = `Narration changed${where ? ` ${where}` : ''}`;
      if (!ctx.approvedBy) return `${head} after the ${ctx.stage} was approved.`;
      const when = ctx.approvedAt && !Number.isNaN(Date.parse(ctx.approvedAt)) ? ` on ${DATE_FORMAT.format(new Date(ctx.approvedAt))}` : '';
      return `${head} after ${ctx.approvedBy} approved the ${ctx.stage}${when}.`;
    }
    case 'captions_changed': return 'Captions changed after the master was approved.';
    case 'visuals_changed': return 'Visuals changed after the master was approved.';
    case 'storyboard_changed': return 'Storyboard was edited after approval; the voiceover and master depend on it.';
    case 'voiceover_replaced': return 'A new voiceover replaced the one the master was approved with.';
    case 'master_replaced': return 'A new master replaced the approved one.';
    case 'claims_changed': {
      const noun = { script: 'Script text changed', research: 'Research sources changed', labels: 'On-screen labels changed', package: 'Publish copy changed' } as const;
      const head = reason.parts.length > 0 ? noun[reason.parts[0]] : 'Claim content changed';
      if (!ctx.approvedBy) return `${head} after the claims were signed off.`;
      const when = ctx.approvedAt && !Number.isNaN(Date.parse(ctx.approvedAt)) ? ` on ${DATE_FORMAT.format(new Date(ctx.approvedAt))}` : '';
      return `${head} after ${ctx.approvedBy} signed off the claims${when}.`;
    }
  }
}

const CAUSE_LABEL = { narration: 'Narration', captions: 'Captions', visuals: 'Visuals', storyboard: 'Storyboard' } as const;

export function selectiveInvalidationSummary(reset: ApprovalStage[], cause: keyof typeof CAUSE_LABEL): string {
  const head = `${CAUSE_LABEL[cause]} changed.`;
  if (reset.length === 0) return `${head} No approvals need to be redone.`;
  if (reset.length === 1) return `${head} Only the ${reset[0]} needs re-approval.`;
  const names = `${reset.slice(0, -1).map((s) => `the ${s}`).join(', ')} and ${reset[reset.length - 1]}`;
  const standing = !reset.includes('storyboard') ? ' The storyboard approval still stands.' : '';
  return `${head} The ${names.replace(/^the /, '')} need re-approval.${standing}`;
}
