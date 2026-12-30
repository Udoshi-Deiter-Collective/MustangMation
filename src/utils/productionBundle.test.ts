import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../server/brandFonts';
import type { StoryboardScene } from '../types/pipeline';
import { FRAME_SIZE, measureLayout, renderFrame, type Ctx, type Picture } from '../video/compositor';
import { masterInputFromStoryboard } from '../video/props';
import type { DraftSource } from './previewDraft';
import { cleanScene, productionNotes } from './productionBundle';
import { formatSrt, parseSrt } from '../campaign/captions';

function source(kind: 'panels' | 'graphics' | 'film'): DraftSource {
  const scenes: StoryboardScene[] = [1, 2].map((number) => ({
    sceneNumber: number,
    startSec: 15 * (number - 1),
    endSec: 15 * number,
    kineticText: number === 1 ? 'Explore' : 'Come home',
    voiceover: 'Your next trip',
    visualAction: 'Sun on the sea.',
    visualTemplate: 'metric-callout',
    highlightWords: [],
    hasFace: false,
    audioSfx: '',
    assetPrompt: 'Beach',
    comicEffect: 'WOW!',
    camera: 'still',
  }));
  const input = masterInputFromStoryboard({
    format: 'rapid-30s',
    title: 'Bring your friends',
    scenes,
    includeBrandMark: true,
    guides: true,
    hasAudio: false,
    timeline: {
      durationSec: 30,
      speed: 1,
      source: 'estimated',
      scenes: scenes.map(({ sceneNumber, startSec, endSec }) => ({ sceneNumber, startSec, endSec })),
      words: [
        { start: 0.115, end: 1.1, text: 'Explore.' },
        { start: 15.08, end: 17.32, text: 'Relax.' },
      ],
    },
    picture: kind === 'film' ? { durationSec: 24, playbackRate: 0.8 } : null,
    panels:
      kind === 'panels' ? scenes.map((s) => '/api/media/download/123/picture' + s.sceneNumber + '.jpg') : undefined,
    assets: kind === 'film' ? { picture: '/api/media/download/123/ready.mp4' } : {},
  });
  const solid = (color: string): Picture => {
    const tile = createCanvas(90, 160);
    const ctx = tile.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 90, 160);
    return { source: tile as unknown as CanvasImageSource, width: 90, height: 160 };
  };
  const canvas = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
  const layout = measureLayout(
    canvas.getContext('2d') as unknown as Ctx,
    input,
    Object.fromEntries(registerBrandFonts().loaded.map((name) => [name, true])),
  );
  return {
    input,
    layout,
    media: {
      panels: new Map([
        [1, solid('red')],
        [2, solid('blue')],
      ]),
      logo: solid('orange'),
      film: null,
    },
    narrationSpeed: 1,
    narrationLeadSec: 0,
    captionTiming: 'edited cues',
  };
}

test('a clean panel begins with that illustration, even at the first frame of a dissolve', () => {
  const original = source('panels');
  const clean = cleanScene(original, 1);
  assert.deepEqual(
    clean.input.timeline.scenes.map((s) => s.sceneNumber),
    [2],
  );
  assert.deepEqual(
    [clean.input.guides, clean.input.includeBrandMark, clean.input.scenes[1].comicEffect],
    [false, false, undefined],
  );
  const canvas = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
  const context = canvas.getContext('2d');
  renderFrame(context as unknown as Ctx, { ...clean, frame: 450, media: original.media, background: 'scene' });
  const pixels = canvas.data();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] !== 0 || pixels[i + 1] !== 0 || pixels[i + 2] !== 255 || pixels[i + 3] !== 255)
      assert.fail('A transition, caption or emblem leaked into the panel at pixel ' + i / 4);
  }
  assert.equal(original.input.includeBrandMark, true);
  assert.equal(original.input.timeline.scenes.length, 2);
  assert.equal(original.input.scenes[1].comicEffect, 'WOW!');
  assert.ok(original.layout.captions.length > 0);
});

test('drawn lettering stays with graphic panels while film notes preserve speed and measured subtitle pages', () => {
  const chart = cleanScene(source('graphics'), 0);
  assert.equal(chart.layout.captions.length, 0);
  assert.ok(chart.layout.texts.some((t) => t.kind === 'kinetic'));
  assert.ok(!chart.layout.texts.some((t) => t.kind === 'title'));
  const film = source('film');
  assert.deepEqual(cleanScene(film, 0).layout.texts, []);
  const notes = productionNotes(film);
  assert.deepEqual(notes.scenes[1].source, { offsetSec: 12, endSec: 24, rate: 0.8, loop: false });
  assert.equal(notes.scenes[0].headline, 'Explore');
  assert.ok(!JSON.stringify(notes).includes('/api/'));
  const timed = parseSrt(formatSrt(notes.captions), 30);
  assert.equal(timed.length, film.layout.captions.length);
  film.layout.captions.forEach((page, i) => {
    assert.equal(timed[i].text, page.lines.map((l) => l.text).join('\n'));
    assert.ok(Math.abs(timed[i].start - page.startSec) < 0.00051);
    assert.ok(Math.abs(timed[i].end - page.endSec) < 0.00051);
  });
});
