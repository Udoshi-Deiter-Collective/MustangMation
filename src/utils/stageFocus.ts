import type { PipelineStage } from '../types/pipeline';

export const STAGE_NAMES: Record<PipelineStage, string> = {
  1: 'The List',
  2: 'AI Script Writer',
  3: 'AI Animator',
  4: 'Video Producer',
  5: 'Publisher & Monitor',
  catalogue: 'Video Catalogue',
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
  h1.focus({ preventScroll: false });
  return true;
}
