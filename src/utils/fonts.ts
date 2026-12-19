export const BRAND_FONT_LOADS = [
  '700 84px "Bricolage Grotesque"', '600 84px "Bricolage Grotesque"', '500 84px "Bricolage Grotesque"',
  '700 48px "DM Sans"', '600 48px "DM Sans"', '400 48px "DM Sans"',
  '700 28px "JetBrains Mono"', '600 28px "JetBrains Mono"', '500 28px "JetBrains Mono"',
] as const;

let pending: Promise<boolean> | undefined;

/** Resolves true when every brand face is loaded; false on failure or without document.fonts. Never rejects. */
export function ensureBrandFonts(): Promise<boolean> {
  if (pending) return pending;
  pending = (async () => {
    if (typeof document === 'undefined' || !document.fonts?.load) return false;
    try {
      const results = await Promise.all(BRAND_FONT_LOADS.map((font) => document.fonts.load(font)));
      return results.every((faces) => faces.length > 0);
    } catch {
      return false;
    }
  })();
  return pending;
}
