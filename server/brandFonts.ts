import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { getLogger } from './logger';

export const BRAND_FONT_FAMILIES = [
  { family: 'JetBrains Mono', slug: 'jetbrains-mono', weights: [400, 500, 600, 700] },
  { family: 'Bricolage Grotesque', slug: 'bricolage-grotesque', weights: [500, 600, 700] },
  { family: 'DM Sans', slug: 'dm-sans', weights: [400, 500, 600, 700] },
] as const;

export interface BrandFontStatus { loaded: string[]; missing: string[] }

const PROBE_TEXT = 'Hamburgefonstiv 6%';
const FALLBACK = 'DejaVu Sans';
let cached: BrandFontStatus | undefined;

function defaultResolve(slug: string, weight: number): string {
  return fileURLToPath(new URL(`../public/fonts/${slug}-latin-${weight}-normal.woff2`, import.meta.url));
}

function probeWidth(family: string): number {
  const ctx = createCanvas(10, 10).getContext('2d');
  ctx.font = `600 40px "${family}"`;
  return ctx.measureText(PROBE_TEXT).width;
}

/** Registers each weight under its family alias (without the alias every weight becomes its own family and 600 requests fall back). */
export function registerBrandFonts(opts: { resolveFile?: (slug: string, weight: number) => string } = {}): BrandFontStatus {
  if (cached) return cached;
  const resolve = opts.resolveFile ?? defaultResolve;
  const fallbackWidth = probeWidth(FALLBACK);
  const loaded: string[] = [];
  const missing: string[] = [];
  for (const { family, slug, weights } of BRAND_FONT_FAMILIES) {
    let allRegistered = true;
    for (const weight of weights) {
      try {
        if (!GlobalFonts.registerFromPath(resolve(slug, weight), family)) allRegistered = false;
      } catch {
        allRegistered = false;
      }
    }
    if (allRegistered && Math.abs(probeWidth(family) - fallbackWidth) > 2) loaded.push(family);
    else missing.push(family);
  }
  if (missing.length) getLogger().error({ missing }, 'Brand fonts failed to load; renders would use fallback faces');
  const status = { loaded, missing };
  if (!missing.length) cached = status;
  return status;
}

export function resetBrandFontsForTest(): void {
  cached = undefined;
}
