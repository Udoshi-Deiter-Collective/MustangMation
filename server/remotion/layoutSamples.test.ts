import assert from 'node:assert/strict';
import test from 'node:test';
import type { ResolvedLayout } from '../../src/video/props';
import { captionLineStats, findFirstProof } from '../fileQa';
import { fontStatusFrom, layoutSamplesFrom } from './layoutSamples';

const box = (y: number) => ({ x: 200, y, w: 600, h: 60 });
const at = { sceneNumber: 1, showFromSec: 0, hideAtSec: 1, tone: 'text' as const };
const layout: ResolvedLayout = {
  captions: [
    { startSec: 0, endSec: 0.5, lines: [{ text: 'One bee makes', fontSize: 60, box: box(1080) }, { text: 'one tiny drop', fontSize: 60, box: box(1152) }] },
    { startSec: 0.5, endSec: 1, lines: [{ text: 'of honey', fontSize: 48, box: box(1160) }] },
  ],
  // A figure that wraps is one entry per line.
  stats: [
    { ...at, text: '2,000,000', fontSize: 80, box: box(700), showFromSec: 0.2 },
    { ...at, text: 'FLOWERS', fontSize: 80, box: box(790), showFromSec: 0.2 },
  ],
  texts: [{ ...at, kind: 'title', text: 'How many bees?', fontSize: 84, box: box(400), hideAtSec: 0.5 }, { ...at, kind: 'note', text: 'PER JAR', fontSize: 32, box: box(860) }],
  panels: [],
  brandMark: { x: 112, y: 280, w: 68, h: 68 },
  fonts: { 'DM Sans': true, 'JetBrains Mono': false },
};

test('every third frame holds the text on screen at that moment', () => {
  const samples = layoutSamplesFrom(layout, 30);
  assert.equal(samples.length, 10);
  assert.deepEqual(samples.map((sample) => sample.timeSec), Array.from({ length: 10 }, (_, i) => i / 10));
  const shown = (i: number) => samples[i]!.boxes.map((entry) => entry.text);
  assert.deepEqual(shown(0), ['MustangMation', 'One bee makes', 'one tiny drop', 'How many bees?', 'PER JAR']);
  assert.deepEqual(shown(2), ['MustangMation', 'One bee makes', 'one tiny drop', '2,000,000', 'FLOWERS', 'How many bees?', 'PER JAR']);
  assert.deepEqual(shown(5), ['MustangMation', 'of honey', '2,000,000', 'FLOWERS', 'PER JAR']);
  assert.equal(layoutSamplesFrom(layout, 31).length, 11);
});

test('boxes carry the role, font and opacity file QA looks for', () => {
  const samples = layoutSamplesFrom(layout, 30);
  assert.deepEqual(samples[0]!.boxes[1], {
    text: 'One bee makes', x0: 200, y0: 1080, x1: 800, y1: 1140, px: 60, font: '700 60px "DM Sans", "DejaVu Sans", sans-serif', role: 'caption', alpha: 1,
  });
  const roles = new Map(samples[2]!.boxes.map((entry) => [entry.text, entry.role]));
  assert.deepEqual([roles.get('2,000,000'), roles.get('FLOWERS'), roles.get('How many bees?'), roles.get('MustangMation')], ['proof', 'proof', 'label', 'label']);
  assert.deepEqual(captionLineStats(samples), { maxLines: 2, maxWordsPerLine: 3, minWordsPerLine: 2, outOfBand: [] });
  const proof = findFirstProof(samples);
  assert.deepEqual([proof?.timeSec, proof?.box.text], [0.2, '2,000,000']);
});

test('font status lists what loaded and what did not', () => {
  assert.deepEqual(fontStatusFrom(layout.fonts), { loaded: ['DM Sans'], missing: ['JetBrains Mono'] });
});
