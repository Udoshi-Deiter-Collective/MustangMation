/** Brand constants shared by the layout, the layers and the font loaders (Brand Visual Bible, HANDOFF section 5). */
export const PALETTE = {
  background: '#0E1117',
  accent: '#00F5A0',
  alert: '#FF4D6D',
  text: '#FFFFFF',
  card: '#151B26',
  muted: '#CBD5E1',
} as const;
/** The background colour, see-through, behind text that sits over a film. */
export const PLATE_COLOR = 'rgba(14, 17, 23, 0.86)';

export const FONT_FAMILIES = { headline: 'Bricolage Grotesque', body: 'DM Sans', figure: 'JetBrains Mono' } as const;

export interface BrandFace { family: string; weight: number }
export const FACES = {
  headline: { family: FONT_FAMILIES.headline, weight: 700 },
  caption: { family: FONT_FAMILIES.body, weight: 700 },
  note: { family: FONT_FAMILIES.body, weight: 500 },
  figure: { family: FONT_FAMILIES.figure, weight: 600 },
} as const satisfies Record<string, BrandFace>;

/** Every face the composition draws with; `file` is a staticFile() path. */
export const BRAND_FONT_FILES: readonly (BrandFace & { file: string })[] = [
  { ...FACES.headline, file: 'fonts/bricolage-grotesque-latin-700-normal.woff2' },
  { ...FACES.caption, file: 'fonts/dm-sans-latin-700-normal.woff2' },
  { ...FACES.note, file: 'fonts/dm-sans-latin-500-normal.woff2' },
  { ...FACES.figure, file: 'fonts/jetbrains-mono-latin-600-normal.woff2' },
];

export const BRAND_LOGO_FILE = 'assets/aistudio/mustangmation_0fe0acca.png';

/** CSS stack for a brand family; measuring and drawing must use the same one. */
export function fontStack(family: string): string {
  return `"${family}", "DejaVu Sans", ${family === FONT_FAMILIES.figure ? 'monospace' : 'sans-serif'}`;
}

export const CAPTION_DESIGN_PX = 60;
export const CAPTION_MIN_PX = 40;
export const CAPTION_LINE_HEIGHT = 1.2;
/** Widest caption line; with the plate's padding it fills x 90-990. */
export const CAPTION_MAX_WIDTH = 840;
