import { type Edit } from './editorState';
import type { Playback } from './Preview';
import { type Campaign } from './model';

export type Section = 'Copy' | 'Design' | 'Media' | 'Product' | 'Motion' | 'Audio' | 'Variants' | 'Review';
export interface Controls {
  edit: Edit;
  clock: Playback;
  clipDuration?: number;
  index: number;
  select: (part: Section) => void;
  variant: string;
  selectVariant: (key:string) => void;
  showHistory: () => void;
  openExport: () => void;
  openProduction: () => void;
}
export const freshTrack = (id: string, loop = false): NonNullable<Campaign['voice']> => ({ id, volume:loop ? .25 : 1, start:0, loop });
export const providerNotice = 'This sends the supplied content to your configured provider and can use paid credits. Your ad will stay editable.';
