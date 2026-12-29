/** Test support: the same storyboards drawn by Remotion and by the compositor. Goes away with Remotion. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { openBrowser, renderStill, selectComposition, type ChromiumOptions } from '@remotion/renderer';
import { BRAND_LOGO_FILE } from '../src/video/brand';
import { FRAME_SIZE, measureLayout, renderFrame, type Ctx, type FrameMedia, type Picture } from '../src/video/compositor';
import { masterInputFromStoryboard, resolvedLayoutSchema, type ResolvedLayout } from '../src/video/props';
import type { StoryboardScene } from '../src/types/pipeline';
import { registerBrandFonts } from './brandFonts';
import { startAssetServer } from './remotion/assetServer';
import { bundlePath } from './remotion/bundlePath';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './remotion/compositionFixture';

const chromiumOptions: ChromiumOptions = { gl: 'swangle' };

export interface ParityCase { name: string; title: string; scenes: StoryboardScene[]; illustrated: boolean; frames: number[] }

const HEBREW = ['קרח צף על מים', 'המים מתרחבים ב-9%', 'מולקולות יוצרות סריג', 'צפיפות נמוכה יותר', 'לכן הקרח צף', 'בדקו בבית'];
const every = (step: number) => Array.from({ length: Math.floor(839 / step) + 1 }, (_, i) => i * step);

export const PARITY_CASES: ParityCase[] = [
  { name: 'drawn cards', title: FIXTURE_TITLE, scenes: fixtureScenes, illustrated: false, frames: [0, 2, 5, ...every(70).slice(1)] },
  { name: 'illustrated', title: FIXTURE_TITLE, scenes: fixtureScenes, illustrated: true, frames: [0, 30, ...every(75).slice(1)] },
  {
    name: 'comic', title: FIXTURE_TITLE, illustrated: true, frames: [0, 85, 150, 155, 170, 300, 450],
    scenes: fixtureScenes.map((scene, i) => ({ ...scene, comicEffect: ['BUZZ!', 'WHOOSH!', 'ZOOM!'][i % 3] })),
  },
  {
    name: 'right to left', title: 'למה קרח צף?', illustrated: false, frames: every(90),
    scenes: fixtureScenes.map((scene, i) => ({ ...scene, kineticText: HEBREW[i]!, highlightWords: [HEBREW[i]!.split(' ')[1]!] })),
  },
];

/** Six patterned pictures, so a wrong crop, zoom or dissolve shows. */
async function writePanels(dir: string): Promise<string[]> {
  return Promise.all(fixtureScenes.map(async (_, i) => {
    const canvas = createCanvas(900, 1400);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = `hsl(${i * 60} 45% 45%)`;
    ctx.fillRect(0, 0, 900, 1400);
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'white';
    for (let r = 80; r < 900; r += 120) { ctx.beginPath(); ctx.arc(450, 700, r, 0, 7); ctx.stroke(); }
    const file = path.join(dir, `panel-${i}.jpg`);
    await writeFile(file, canvas.toBuffer('image/jpeg', 95));
    return file;
  }));
}

const picture = async (file: string): Promise<Picture> => {
  const image = await loadImage(file);
  return { source: image as unknown as CanvasImageSource, width: image.width, height: image.height };
};

export interface ParityResult { remotion: ResolvedLayout; compositor: ResolvedLayout; stills: { frame: number; remotion: Canvas; compositor: Canvas }[] }

export async function drawBoth(test: ParityCase): Promise<ParityResult> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'verio-parity-'));
  const panels = test.illustrated ? await writePanels(dir) : [];
  const silence = path.join(dir, 'mix.wav');
  await writeFile(silence, Buffer.alloc(44));
  const assets = await startAssetServer({ audio: silence, picture: null, ...(panels.length ? { panels } : {}) });
  const browser = await openBrowser('chrome', { chromiumOptions });
  try {
    const input = masterInputFromStoryboard({
      scenes: test.scenes, timeline: fixtureTimeline(test.scenes), title: test.title, format: 'rapid-30s', includeBrandMark: true,
      picture: null, hasAudio: false, assets: {}, ...(assets.panels ? { panels: assets.panels } : {}),
    });
    const shared = { serveUrl: bundlePath(), inputProps: input, chromiumOptions, puppeteerInstance: browser, logLevel: 'error' } as const;
    const composition = await selectComposition({ ...shared, id: 'Master' });
    const remotion = resolvedLayoutSchema.parse(composition.props.layout);

    const fonts = registerBrandFonts();
    const canvas = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
    const ctx = canvas.getContext('2d') as unknown as Ctx;
    const compositor = measureLayout(ctx, input, Object.fromEntries(fonts.loaded.map((name) => [name, true])));
    const media: FrameMedia = {
      panels: new Map(await Promise.all(panels.map(async (file, i) => [i + 1, await picture(file)] as const))),
      film: null, logo: await picture(path.resolve('public', BRAND_LOGO_FILE)),
    };
    const stills: ParityResult['stills'] = [];
    for (const frame of test.frames) {
      const output = path.join(dir, `r-${frame}.png`);
      await renderStill({ ...shared, composition, frame, output, imageFormat: 'png', overwrite: true });
      const theirs = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
      theirs.getContext('2d').drawImage(await loadImage(await readFile(output)), 0, 0);
      renderFrame(ctx, { input, layout: compositor, media, frame, background: 'scene' });
      const ours = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
      ours.getContext('2d').drawImage(canvas, 0, 0);
      stills.push({ frame, remotion: theirs, compositor: ours });
    }
    return { remotion, compositor, stills };
  } finally {
    await browser.close({ silent: true });
    await assets.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Mean difference per colour channel (0-255), and the share of pixels that differ by more than 48 after a small blur. */
export function difference(a: Canvas, b: Canvas): { mean: number; changed: number } {
  const [w, h] = [FRAME_SIZE.width / 4, FRAME_SIZE.height / 4];
  // Quarter size averages edge smoothing away, so what remains is a real difference in place, size or colour.
  const pixels = (source: Canvas) => {
    const ctx = createCanvas(w, h).getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  };
  const [p, q] = [pixels(a), pixels(b)];
  let sum = 0;
  let changed = 0;
  for (let i = 0; i < p.length; i += 4) {
    const gaps = [0, 1, 2].map((c) => Math.abs(p[i + c]! - q[i + c]!));
    sum += gaps[0]! + gaps[1]! + gaps[2]!;
    if (Math.max(...gaps) > 48) changed += 1;
  }
  return { mean: sum / (w * h * 3), changed: changed / (w * h) };
}
