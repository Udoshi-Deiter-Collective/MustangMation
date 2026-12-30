import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { registerBrandFonts } from '../../../server/brandFonts';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from '../../../server/testSupport/compositionFixture';
import type { StoryboardScene } from '../../types/pipeline';
import { masterInputFromStoryboard, type MasterInput } from '../props';
import { findUndrawableText, FRAME_SIZE, measureLayout, renderFrame, type Ctx, type FrameMedia, type Picture } from './index';

const loaded = Object.fromEntries(registerBrandFonts().loaded.map((name) => [name, true]));
const canvas = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
const ctx = canvas.getContext('2d') as unknown as Ctx;

function solid(color: string): Picture {
  const tile = createCanvas(90, 160);
  const paint = tile.getContext('2d');
  paint.fillStyle = color;
  paint.fillRect(0, 0, 90, 160);
  return { source: tile as unknown as CanvasImageSource, width: 90, height: 160 };
}

function inputFor(scenes: StoryboardScene[] = fixtureScenes, extra: Partial<MasterInput> = {}, panels?: string[], title = FIXTURE_TITLE): MasterInput {
  const input = masterInputFromStoryboard({
    scenes, timeline: fixtureTimeline(scenes), title, format: 'rapid-30s', includeBrandMark: true, picture: null, hasAudio: false,
    assets: {}, ...(panels ? { panels } : {}),
  });
  return { ...input, ...extra };
}

const media: FrameMedia = { panels: new Map(), film: null, logo: solid('orange') };
const addresses = fixtureScenes.map((_, i) => `/api/media/download/render/panel-${i + 1}`);

function draw(input: MasterInput, frame: number, extra: Partial<FrameMedia> = {}, background: 'scene' | 'transparent' = 'scene'): Buffer {
  renderFrame(ctx, { input, layout: measureLayout(ctx, input, loaded), media: { ...media, ...extra }, frame, background });
  return Buffer.from(canvas.data());
}
const at = (pixels: Buffer, x: number, y: number) => [...pixels.subarray((y * FRAME_SIZE.width + x) * 4, (y * FRAME_SIZE.width + x) * 4 + 4)];

test('a frame looks the same whatever was drawn before it', () => {
  const comic = inputFor(fixtureScenes.map((scene) => ({ ...scene, comicEffect: 'BUZZ!' })), {}, addresses);
  const panels = { panels: new Map(fixtureScenes.map((scene, i) => [scene.sceneNumber, solid(['red', 'green', 'blue'][i % 3]!)])) };
  const first = draw(comic, 170, panels);
  for (const frame of [0, 162, 500, 839]) draw(comic, frame, panels);
  assert.ok(first.equals(draw(comic, 170, panels)));
});

test('drawing and measuring leave the context as they found it, also after an error', () => {
  const painted = () => {
    ctx.fillRect(0, 0, 10, 10);
    return [ctx.font, ...at(Buffer.from(canvas.data()), 5, 5)];
  };
  ctx.font = '11px serif';
  // Painted rather than read back: @napi-rs/canvas restores the colour but still reports the last one set.
  ctx.fillStyle = 'rgb(18, 52, 86)';
  draw(inputFor(fixtureScenes, { guides: true }), 100);
  assert.deepEqual(painted(), ['11px serif', 18, 52, 86, 255]);
  assert.throws(() => draw(inputFor(), 100, { logo: null }), /brand mark is not loaded/);
  assert.deepEqual(painted(), ['11px serif', 18, 52, 86, 255]);
});

test('missing pictures are named instead of leaving a hole', () => {
  assert.throws(() => draw(inputFor(fixtureScenes, {}, addresses), 0), /illustration for scene 1 is not loaded/);
  const film = inputFor(fixtureScenes, { picture: { key: 'picture', durationSec: 28, playbackRate: 1 } });
  assert.throws(() => draw(film, 0), /film is not loaded/);
});

test('over a film only the text layers are drawn', () => {
  const film = inputFor(fixtureScenes, { picture: { key: 'picture', durationSec: 28, playbackRate: 1 } });
  const over = draw(film, 100, {}, 'transparent');
  assert.equal(at(over, 540, 1700)[3], 0, 'nothing over the picture');
  assert.ok(over.some((value, i) => i % 4 === 3 && value === 255), 'text is there');
  assert.deepEqual(at(draw(film, 100, { film: solid('rgb(200, 30, 30)') }), 540, 1700), [200, 30, 30, 255]);
});

test('an illustration dissolves over the one before it', () => {
  const input = inputFor(fixtureScenes, {}, addresses);
  const panels = { panels: new Map(fixtureScenes.map((scene, i) => [scene.sceneNumber, solid(i === 0 ? 'rgb(255,0,0)' : 'rgb(0,0,255)')])) };
  const cut = Math.ceil(input.timeline.scenes[1]!.startSec * 30);
  assert.deepEqual(at(draw(input, cut - 1, panels), 540, 1700), [255, 0, 0, 255]);
  const [red, , blue, alpha] = at(draw(input, cut + 4, panels), 540, 1700);
  assert.ok(red! > 60 && blue! > 60 && alpha === 255, `halfway: ${red} ${blue}`);
  assert.deepEqual(at(draw(input, cut + 12, panels), 540, 1700), [0, 0, 255, 255]);
});

test('text in scripts the fonts lack is found before anything is paid for', () => {
  const check = (text: Partial<StoryboardScene>, title = 'Why ice floats') => findUndrawableText({ title, scenes: [{ ...fixtureScenes[0]!, ...text }] });
  for (const text of ['Ice floats: 9% lighter — “why”? 🧊 ½ × 2 → H₂O', 'Почему лёд плавает', 'لماذا يطفو الجليد', 'למה קרח צף', 'Γιατί ο πάγος', 'Tại sao băng nổi']) {
    assert.equal(check({ voiceover: text, kineticText: text }), null, text);
  }
  assert.deepEqual([check({ voiceover: '氷はなぜ浮くのか' })?.script, check({ kineticText: '얼음은 왜 뜰까' })?.script, check({ graphicLabels: { label: '冰' } })?.script],
    ['Japanese', 'Korean', 'Chinese or Japanese']);
  assert.match(check({}, 'बर्फ')!.message, /^The title has text in Hindi/);
  assert.equal(check({ voiceover: '冰' })?.sceneNumber, 1);
});
