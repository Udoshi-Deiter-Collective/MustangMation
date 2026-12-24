import type { PipelineStage } from '../types/pipeline';

export const STAGE_NAMES: Record<PipelineStage, string> = {
  home: 'Studio Home',
  1: 'The List',
  2: 'AI Script Writer',
  3: 'AI Animator',
  4: 'Video Producer',
  5: 'Publisher & Monitor',
  calendar: 'Schedule & Calendar',
  catalogue: 'Video Catalogue',
  analytics: 'Analytics',
  playbook: 'Playbook & QA Rules',
};

export const SIGN_IN_TITLE = 'Sign in - MustangMation Studio';
export const STAGE_HEADING_ID = 'stage-heading';

/** Fixed stage name only: titles show in shared screens and history, so never include topic or user data. */
export function stageDocumentTitle(stage: PipelineStage): string {
  return `${STAGE_NAMES[stage]} - MustangMation Studio`;
}

interface HeadingLike {
  id?: string;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  focus(options?: { preventScroll?: boolean }): void;
}

interface RootLike {
  querySelector(selector: string): unknown;
}

/** Gives the first h1 an id (when it has none) and tabindex=-1 (when absent) so main can be labelled by it and it can take focus. */
export function labelStageHeading(root: ParentNode | RootLike | null): HTMLElement | null {
  const h1 = (root?.querySelector('h1') ?? null) as HeadingLike | null;
  if (!h1) return null;
  if (!h1.getAttribute('id')) h1.setAttribute('id', STAGE_HEADING_ID);
  if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
  return h1 as unknown as HTMLElement;
}

export function focusStageHeading(root: ParentNode | RootLike | null): boolean {
  const h1 = labelStageHeading(root) as unknown as HeadingLike | null;
  if (!h1) return false;
  h1.focus({ preventScroll: true });
  return true;
}

export const FOCUS_RETRY_FRAMES = 30;
/** A stage-focus request counts only for this long, so a click on the current stage cannot leak into a later background change. */
export const FOCUS_REQUEST_TTL_MS = 2000;

export interface FrameScheduler {
  request(fn: () => void): number;
  cancel(handle: number): void;
}

/**
 * Focuses the stage h1, retrying once per animation frame (at most maxFrames) until it has mounted.
 * Returns a cancel function. Calls onDone(true) when focus moved, onDone(false) when the budget ran out.
 */
export function focusStageHeadingWhenReady(
  root: () => ParentNode | RootLike | null,
  frames: FrameScheduler,
  onDone?: (focused: boolean) => void,
  maxFrames: number = FOCUS_RETRY_FRAMES,
): () => void {
  let handle = 0;
  let left = maxFrames;
  let cancelled = false;
  const tick = () => {
    if (cancelled) return;
    if (focusStageHeading(root())) {
      onDone?.(true);
      return;
    }
    left -= 1;
    if (left <= 0) {
      onDone?.(false);
      return;
    }
    handle = frames.request(tick);
  };
  handle = frames.request(tick);
  return () => {
    cancelled = true;
    frames.cancel(handle);
  };
}
