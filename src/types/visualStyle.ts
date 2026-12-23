/** What a storyboard was written for. Copied onto the run, so editing or deleting a style never changes finished work. */
export interface VisualStyleSnapshot {
  id: string;
  name: string;
  prompt: string;
}

export interface VisualStyle extends VisualStyleSnapshot {
  /** Built-in styles cannot be edited or deleted. */
  builtin: boolean;
  isDefault: boolean;
}

export interface VisualStyleList {
  styles: VisualStyle[];
}

export const STYLE_NAME_MAX = 80;
export const STYLE_PROMPT_MAX = 600;
export const CHARACTERS_MAX = 1200;
