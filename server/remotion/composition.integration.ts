import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';
import { renderMedia, selectComposition, type ChromiumOptions } from '@remotion/renderer';
import { CAPTION_BOX, SAFE_ZONE } from '../../src/video/layout';
import { masterInputFromStoryboard, resolvedLayoutSchema, type Box } from '../../src/video/props';
import { bundlePath } from './bundlePath';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './compositionFixture';

const run = promisify(execFile);
const chromiumOptions: ChromiumOptions = { gl: 'swangle' };
const inputProps = masterInputFromStoryboard({
  scenes: fixtureScenes, timeline: fixtureTimeline(), title: FIXTURE_TITLE, format: 'rapid-30s', includeBrandMark: true,
  picture: null, hasAudio: false, assets: {},
});
const select = (props: Record<string, unknown>) => selectComposition({
  serveUrl: bundlePath(), id: 'Master', inputProps: props, chromiumOptions, logLevel: 'error',
});

let workDir: string;
before(async () => {
  workDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-composition-test-'));
});
after(() => rm(workDir, { recursive: true, force: true }));

function assertInside(box: Box, zone: { x0: number; x1: number; y0: number; y1: number }, name: string) {
  assert.ok(box.x >= zone.x0 && box.x + box.w <= zone.x1 && box.y >= zone.y0 && box.y + box.h <= zone.y1, `${name}: ${JSON.stringify(box)}`);
}

/** Mean and brightest luma of one area of one decoded frame. */
async function luma(file: string, frame: number, area: { w: number; h: number; x: number; y: number }) {
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file, '-vf',
    `select=eq(n\\,${frame}),crop=${area.w}:${area.h}:${area.x}:${area.y},signalstats,metadata=print:file=-`, '-an', '-f', 'null', '-',
  ]);
  const read = (key: string) => {
    const value = new RegExp(`signalstats\\.${key}=([\\d.]+)`).exec(stdout)?.[1];
    assert.ok(value, `${key} was not measured`);
    return Number(value);
  };
  return { mean: read('YAVG'), max: read('YMAX') };
}

test('the composition returns its measured layout and draws it', { timeout: 180_000 }, async () => {
  const composition = await select(inputProps);
  assert.equal(composition.durationInFrames, 840);
  const layout = resolvedLayoutSchema.parse(composition.props.layout);
  assert.ok(layout.captions.length > 0);
  for (const page of layout.captions) {
    assert.ok(page.lines.length <= 2);
    for (const line of page.lines) {
      assertInside(line.box, CAPTION_BOX, line.text);
      assert.ok(line.fontSize >= 40 && line.fontSize <= 60, `${line.text}: ${line.fontSize} px`);
    }
  }
  for (const item of [...layout.stats, ...layout.texts, ...layout.panels]) assertInside(item.box, SAFE_ZONE, JSON.stringify(item));
  assert.deepEqual(layout.fonts, { 'Bricolage Grotesque': true, 'DM Sans': true, 'JetBrains Mono': true });
  assert.ok(layout.stats[0]!.showFromSec < 5);

  const outputLocation = path.join(workDir, 'master.mp4');
  await renderMedia({
    composition, serveUrl: bundlePath(), inputProps, codec: 'h264', pixelFormat: 'yuv420p', outputLocation, overwrite: true,
    frameRange: [0, 89], concurrency: 2, chromiumOptions, licenseKey: 'free-license', logLevel: 'warn',
  });
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=pix_fmt,width,height,r_frame_rate,nb_read_frames', '-of', 'json', outputLocation,
  ]);
  assert.deepEqual((JSON.parse(stdout) as { streams: unknown[] }).streams[0], {
    width: 1080, height: 1920, pix_fmt: 'yuv420p', r_frame_rate: '30/1', nb_read_frames: '90',
  });

  const background = await luma(outputLocation, 60, { w: 900, h: 200, x: 90, y: 40 });
  const captions = await luma(outputLocation, 60, { w: 900, h: 300, x: 90, y: 950 });
  assert.ok(captions.mean > background.mean + 2, `captions ${captions.mean}, background ${background.mean}`);
  assert.ok(captions.max > 180, `brightest caption pixel ${captions.max}`);
  for (const [name, area] of Object.entries({
    left: { w: 90, h: 1920, x: 0, y: 0 }, right: { w: 90, h: 1920, x: 990, y: 0 },
    top: { w: 1080, h: 270, x: 0, y: 0 }, bottom: { w: 1080, h: 670, x: 0, y: 1250 },
  })) {
    const { max } = await luma(outputLocation, 60, area);
    assert.ok(max <= 40, `${name} margin reaches luma ${max}`);
  }
  // File QA decodes the first figure at the moment the layout says it appears.
  const { x, y, w, h } = layout.stats[0]!.box;
  const figure = await luma(outputLocation, 0, { w: Math.floor(w), h: Math.floor(h), x: Math.ceil(x), y: Math.ceil(y) });
  assert.ok(figure.max >= 100, `first figure reaches luma ${figure.max}`);
});

test('a web address in storyboard text is refused before any frame is drawn', { timeout: 60_000 }, async () => {
  const scenes = inputProps.scenes.map((scene, i) => (i === 0 ? { ...scene, kineticText: 'https://example.invalid/x' } : scene));
  await assert.rejects(select({ ...inputProps, scenes }), /cannot be a web address/);
});
