import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { frameMarkPath } from './frameMark';

test('the V fills tall, square and wide frames, and matches the logo files', () => {
  for (const [file, width, height] of [['mark', 96, 96], ['mark-tall', 90, 160], ['mark-wide', 160, 90]] as const) {
    const svg = fs.readFileSync(new URL(`../../public/brand/${file}.svg`, import.meta.url), 'utf8');
    assert.ok(svg.includes(`d="${frameMarkPath(width, height)}"`), file);
  }
});

test('a frame without a size is refused', () => {
  assert.throws(() => frameMarkPath(0, 90), RangeError);
  assert.throws(() => frameMarkPath(90, Number.NaN), RangeError);
});

/** WCAG contrast of the pairs the studio draws, read from the token file itself. */
const css = fs.readFileSync(new URL('../brand/verio.css', import.meta.url), 'utf8');
const tokens = (start: string): Map<string, string> => {
  const block = css.slice(css.indexOf(start)).split('}')[0]!;
  return new Map([...block.matchAll(/(--v-[a-z-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
};
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

for (const [theme, start] of [['light', ':root {'], ['dark', ':root.dark']] as const) {
  test(`${theme} tokens meet WCAG AA`, () => {
    const t = tokens(start);
    const check = (fg: string, bg: string, min: number) => {
      const ratio = contrast(t.get(fg)!, t.get(bg)!);
      assert.ok(ratio >= min, `${fg} on ${bg}: ${ratio.toFixed(2)}, needs ${min}`);
    };
    for (const bg of ['--v-bg', '--v-sidebar', '--v-panel', '--v-surface', '--v-over']) {
      for (const fg of ['--v-on', '--v-body', '--v-muted', '--v-dim', '--v-link']) check(fg, bg, 4.5);
    }
    for (const bg of ['--v-bg', '--v-panel']) {
      check('--v-alert', bg, 4.5); check('--v-good', bg, 4.5);
      check('--v-accent', bg, 3); check('--v-strong-border', bg, 3);
    }
    check('--v-link', '--v-tint', 4.5);
    check('--v-action-ink', '--v-accent', 4.5);
    check('--v-action-ink', '--v-accent-hover', 4.5);
  });
}
