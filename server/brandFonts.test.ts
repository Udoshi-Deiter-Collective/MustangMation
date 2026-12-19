import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { BRAND_FONT_FAMILIES, registerBrandFonts, resetBrandFontsForTest } from './brandFonts';

const SAMPLE = 'Hamburgefonstiv 6%';
function width(font: string) {
  const ctx = createCanvas(10, 10).getContext('2d');
  ctx.font = font;
  return ctx.measureText(SAMPLE).width;
}

test('all brand families register and are idempotent', () => {
  resetBrandFontsForTest();
  const first = registerBrandFonts();
  assert.deepEqual(first, { loaded: BRAND_FONT_FAMILIES.map((f) => f.family), missing: [] });
  assert.deepEqual(registerBrandFonts(), first);
});

test('registered faces measure differently from the fallback and per weight', () => {
  registerBrandFonts();
  assert.ok(Math.abs(width('600 40px "JetBrains Mono"') - width('600 40px "DejaVu Sans"')) > 2);
  const widths = new Set([400, 600, 700].map((w) => width(`${w} 40px "DM Sans"`)));
  assert.equal(widths.size, 3);
});

test('a missing file reports the family as missing without throwing', () => {
  resetBrandFontsForTest();
  const status = registerBrandFonts({
    resolveFile: (slug, weight) => (slug === 'dm-sans' ? '/nonexistent/x.woff2' : `${process.cwd()}/public/fonts/${slug}-latin-${weight}-normal.woff2`),
  });
  assert.deepEqual(status.missing, ['DM Sans']);
  assert.ok(status.loaded.includes('JetBrains Mono'));
  resetBrandFontsForTest();
  registerBrandFonts();
});
