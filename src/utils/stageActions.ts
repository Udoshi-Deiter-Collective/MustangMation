import type { PublishPlatformId } from '../types/admin';
import type { PublishReceipt } from '../types/pipeline';
import type { ApprovalNodeState } from '../types/provenance';
import { MASTER_CHECK_PENDING, type MasterPublishState } from './productionRun';

/** What a stage's action bar shows: one main button, and one sentence saying where things stand. */
export interface StageAction<Kind extends string> {
  kind: Kind;
  label: string;
  status: string;
  tone: 'ready' | 'todo' | 'busy';
  /** The way forward is optional here, so the button is not the page's main one. */
  quiet?: boolean;
  disabled?: boolean;
}

export type Stage3Kind = 'busy' | 'write-script' | 'create' | 'approve' | 'approve-continue' | 'continue';

export function stage3Action(input: {
  hasScript: boolean;
  sceneCount: number;
  busy: boolean;
  approving: boolean;
  approved: boolean;
  openFlags: number;
  generatesVideo: boolean;
  videoReady: boolean;
}): StageAction<Stage3Kind> {
  if (input.busy) return { kind: 'busy', label: 'Working…', status: 'Working on the storyboard.', tone: 'busy', disabled: true };
  if (!input.hasScript) return { kind: 'write-script', label: 'Go to script', status: 'Write the script first.', tone: 'todo' };
  if (input.sceneCount === 0) return { kind: 'create', label: 'Create storyboard', status: 'The script is ready.', tone: 'todo' };
  if (!input.approved) {
    const flags = input.openFlags > 0
      ? `${input.openFlags} critic ${input.openFlags === 1 ? 'note is' : 'notes are'} open. Approving accepts the storyboard as it is.`
      : null;
    return input.generatesVideo
      ? { kind: 'approve', label: 'Approve storyboard', status: flags ?? 'Approve the storyboard to generate its video.', tone: 'todo', disabled: input.approving }
      : { kind: 'approve-continue', label: 'Approve & continue', status: flags ?? `${input.sceneCount} scenes, waiting for your approval.`, tone: 'todo', disabled: input.approving };
  }
  if (input.generatesVideo && !input.videoReady) {
    return { kind: 'continue', label: 'Continue to video', status: 'Approved. Generate the video in the next stage.', tone: 'todo' };
  }
  return { kind: 'continue', label: 'Continue to video', status: 'Storyboard approved.', tone: 'ready' };
}

export type Stage4Kind =
  | 'busy' | 'restore' | 'continue' | 'recheck' | 'replace-upload' | 'open-stage3'
  | 'approve' | 'regenerate-narration' | 'render' | 'review-checks';

export interface Stage4ActionInput {
  busy: 'render' | 'webm' | null;
  hasStoryboard: boolean;
  lostUpload: boolean;
  external: boolean;
  readyToPublish: boolean;
  /** The run's own status; the server refuses to render without it. */
  storyboardApproved: boolean;
  /** The approval ledger, or null until it has loaded. */
  storyboard: { state: ApprovalNodeState; canApprove: boolean; blockedReason: string | null } | null;
  visualsBlockedReason: string | null;
  narrationStale: boolean;
  /** Set when regenerating the narration spends a provider's credits. */
  paidVoiceProvider: string | null;
  master: { passes: boolean; measured: boolean; current: boolean | null } | null;
  failedChecks: number;
}

/** Ordered so the button is always the first thing that has to happen next. */
export function stage4Action(input: Stage4ActionInput): StageAction<Stage4Kind> {
  const todo = (kind: Stage4Kind, label: string, status: string, disabled = false): StageAction<Stage4Kind> =>
    ({ kind, label, status, tone: 'todo', disabled });
  const { master, storyboard } = input;

  if (input.busy === 'render') return { kind: 'busy', label: 'Rendering…', status: 'Rendering. You can leave this page.', tone: 'busy', disabled: true };
  if (input.busy === 'webm') return { kind: 'busy', label: 'Recording…', status: 'Recording the WebM. Keep this tab in front.', tone: 'busy', disabled: true };
  if (input.lostUpload) return todo('restore', 'Restore uploaded video', 'This topic lost its link to the uploaded video.');
  if (input.readyToPublish) return { kind: 'continue', label: 'Continue to publish', status: 'The video passed its checks.', tone: 'ready' };

  const recheck = todo('recheck', 'Check this file', 'The video needs its file checks run again. This is free.');
  if (input.external) {
    return master?.passes && !master.measured
      ? recheck
      : todo('replace-upload', 'Replace video', 'The uploaded video did not pass its file checks.');
  }
  if (!input.hasStoryboard) return todo('open-stage3', 'Go to storyboard', 'Create the storyboard first, or upload a finished video.');
  if (!input.storyboardApproved || (storyboard !== null && storyboard.state !== 'approved')) {
    if (storyboard === null) return todo('open-stage3', 'Go to storyboard', 'The storyboard needs your approval before rendering.');
    const status = !storyboard.canApprove && storyboard.blockedReason
      ? storyboard.blockedReason
      : storyboard.state === 'needs_reapproval'
        ? 'The storyboard changed. Approve it again before rendering.'
        : 'The storyboard needs your approval before rendering.';
    return todo('approve', 'Approve storyboard', status, !storyboard.canApprove);
  }
  if (input.visualsBlockedReason) return todo('open-stage3', 'Go to storyboard', input.visualsBlockedReason);
  if (input.narrationStale) {
    const cost = input.paidVoiceProvider ? ` Regenerating uses ${input.paidVoiceProvider} credits.` : '';
    return todo('regenerate-narration', 'Regenerate voiceover, then render', `Narration is out of date.${cost}`);
  }
  if (!master) return todo('render', 'Generate video', 'Ready to generate the video.');
  if (master.current === false) return todo('render', 'Render again', 'Something changed since the last render.');
  if (!master.passes) return todo('render', 'Render again', 'The video failed a file check. See File QA.');
  if (!master.measured) return recheck;
  return todo('review-checks', 'See failed checks', `${input.failedChecks} ${input.failedChecks === 1 ? 'check needs' : 'checks need'} fixing.`);
}

const PLATFORM_NAMES: Record<PublishPlatformId, string> = {
  youtube: 'YouTube Shorts', tiktok: 'TikTok', instagram: 'Instagram Reels', facebook: 'Facebook Reels',
};

/** Older receipts carry only the platform's name. Receipts are stored newest first. */
export function latestReceipt(receipts: readonly PublishReceipt[] | undefined, id: PublishPlatformId): PublishReceipt | null {
  return receipts?.find((r) => (r.platformId ? r.platformId === id : r.platform.toLowerCase().includes(id))) ?? null;
}

/** Connected platforms this video has not been sent to, so "publish" never posts the same video twice. */
export function platformsLeft(ready: readonly PublishPlatformId[], receipts: readonly PublishReceipt[] | undefined): PublishPlatformId[] {
  return ready.filter((id) => !receipts?.some((r) => r.status !== 'failed' && latestReceipt([r], id) !== null));
}

export const NO_VIDEO = 'Render or upload a video in Stage 4 first.';

export type Stage5Kind = 'busy' | 'create-package' | 'set-up' | 'open-stage4' | 'connect' | 'publish' | 'done';

export function stage5Action(input: {
  busy: 'package' | 'publish' | null;
  hasPackage: boolean;
  hasScript: boolean;
  published: boolean;
  master: Pick<MasterPublishState, 'publishable' | 'reason'>;
  hasFile: boolean;
  /** Editors cannot connect the studio's own accounts. */
  canConnect: boolean;
  ready: readonly PublishPlatformId[];
  left: readonly PublishPlatformId[];
  /** Connected, unsent destinations, including those the user has deselected. */
  available?: readonly PublishPlatformId[];
}): StageAction<Stage5Kind> {
  const { published } = input;
  if (input.busy === 'package') return { kind: 'busy', label: 'Writing…', status: 'Writing captions and titles.', tone: 'busy', disabled: true };
  if (input.busy === 'publish') return { kind: 'busy', label: 'Publishing…', status: 'Uploading. Keep this page open.', tone: 'busy', disabled: true };
  if (!input.hasPackage) {
    return input.hasScript
      ? { kind: 'create-package', label: 'Write captions & titles', status: 'Each platform needs a caption before publishing.', tone: 'todo' }
      : { kind: 'set-up', label: 'Set up captions', status: 'There is no script, so captions start from the topic.', tone: 'todo' };
  }
  if (input.ready.length > 0 && (input.available ?? input.left).length === 0) {
    return { kind: 'done', label: 'Sent everywhere', status: 'Sent to every connected platform.', tone: 'ready', disabled: true, quiet: true };
  }
  if (!input.master.publishable || !input.hasFile) {
    if (input.master.reason === MASTER_CHECK_PENDING) {
      return { kind: 'busy', label: 'Checking…', status: MASTER_CHECK_PENDING, tone: 'busy', disabled: true, quiet: true };
    }
    return { kind: 'open-stage4', label: 'Go to video', status: !input.hasFile ? NO_VIDEO : input.master.reason ?? NO_VIDEO, tone: 'todo', quiet: published };
  }
  if (input.ready.length === 0) {
    return {
      kind: 'connect',
      label: 'Connect a platform',
      status: input.canConnect ? 'No platform is connected yet.' : 'No platform is connected yet. Ask a studio admin to connect one.',
      tone: 'todo',
      quiet: published,
      disabled: !input.canConnect,
    };
  }
  if (!input.left.length) {
    return { kind: 'publish', label: 'Review posts', status: 'Select a destination to continue.', tone: 'todo', disabled: true };
  }
  const [first] = input.left;
  return {
    kind: 'publish',
    label: input.left.length === 1 ? `Publish to ${PLATFORM_NAMES[first]}` : `Publish to ${input.left.length} platforms`,
    status: published ? `${input.left.length} connected ${input.left.length === 1 ? 'platform does' : 'platforms do'} not have it yet.` : 'The video is ready to publish.',
    tone: 'ready',
  };
}

/** Which stages are finished, for the sidebar. Having some data in a stage is not the same as finishing it. */
export function finishedStages(input: { hasScript: boolean; storyboardApproved: boolean; videoReady: boolean; published: boolean }): Record<number, boolean> {
  return { 1: true, 2: input.hasScript, 3: input.storyboardApproved, 4: input.videoReady, 5: input.published };
}
