/** The compositor's encoder with real FFmpeg: a film, illustrations, refusals and cancelling. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';
import { createCanvas } from '@napi-rs/canvas';
import type { StoryboardScene } from '../src/types/pipeline';
import { compositorEncoder } from './compositorEncoder';
import { captionLineStats, measureLoudness } from './fileQa';
import { synthesizeLocalSpeech } from './headlessAudio';
import type { PictureEncodeInput } from './masterEncoder';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './testSupport/compositionFixture';

const run = promisify(execFile);
const FRAMES = 840;
let base: string;
let audioPath: string;

before(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'verio-compositor-test-'));
  audioPath = path.join(base, 'mix.wav');
  await writeFile(audioPath, await synthesizeLocalSpeech(fixtureScenes.map((scene) => scene.voiceover).join(' ')));
});
after(() => rm(base, { recursive: true, force: true }));

async function film(seconds: number): Promise<string> {
  const file = path.join(base, `film-${seconds}.mp4`);
  const part = (color: string) => ['-f', 'lavfi', '-i', `color=c=${color}:s=360x640:r=24:d=${seconds / 2}`];
  await run('ffmpeg', ['-v', 'error', '-y', ...part('red'), ...part('blue'), '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  return file;
}

async function encode(name: string, extra: Partial<PictureEncodeInput> = {}) {
  const workDir = path.join(base, name);
  await mkdir(workDir);
  return compositorEncoder({
    scenes: fixtureScenes, timeline: fixtureTimeline(), title: FIXTURE_TITLE, format: 'rapid-30s', frameCount: FRAMES, captionWords: undefined,
    includeBrandMark: true, audioPath, videoPath: null, workDir, timeoutMs: 280_000, ...extra,
  });
}

async function colorAt(file: string, frame: number): Promise<number[]> {
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),crop=2:2:540:1700`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
  return [...stdout.subarray(0, 3)];
}
const strongest = (rgb: number[]) => ['red', 'green', 'blue'][rgb.indexOf(Math.max(...rgb))];

test('a film fills the master at its own colours, with the words and the narration on top', { timeout: 300_000 }, async () => {
  const progress: number[] = [];
  const { masterPath, layout, fonts, captionLayout } = await encode('film', { videoPath: await film(25), onProgress: (pct) => progress.push(pct) });
  const { stdout } = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'format=duration:stream=codec_name,width,height,pix_fmt,r_frame_rate,bit_rate,nb_read_frames,sample_rate,channels', '-of', 'json', masterPath]);
  const { streams: [video, audio], format } = JSON.parse(stdout) as { streams: Record<string, string | number>[]; format: { duration: string } };
  assert.deepEqual([video!.codec_name, video!.width, video!.height, video!.pix_fmt, video!.r_frame_rate, video!.nb_read_frames], ['h264', 1080, 1920, 'yuv420p', '30/1', String(FRAMES)]);
  assert.ok(Number(video!.bit_rate) >= 5_000_000, `${video!.bit_rate} b/s`);
  assert.deepEqual([audio!.codec_name, audio!.sample_rate, audio!.channels], ['aac', '48000', 2]);
  assert.ok(Number(format.duration) <= 28 && Number(format.duration) > 27.98, `${format.duration} s`);
  // 25 s stretched to 28 s: the change halfway stays halfway.
  assert.deepEqual((await Promise.all([5, 410, 430, FRAMES - 1].map((frame) => colorAt(masterPath, frame)))).map(strongest), ['red', 'red', 'blue', 'blue']);
  const [mix, master] = await Promise.all([measureLoudness(audioPath), measureLoudness(masterPath)]);
  assert.ok(Math.abs(master!.lufs - mix!.lufs) < 0.5, `mix ${mix!.lufs} LUFS, master ${master!.lufs} LUFS`);
  assert.deepEqual(fonts.missing, []);
  assert.ok(captionLayout);
  assert.equal(captionLineStats(layout).outOfBand.length, 0);
  assert.ok(progress.length > 0);
});

test('bright card edges do not leak out of the safe zone when compressed', { timeout: 300_000 }, async () => {
  const { masterPath } = await encode('drawn', { title: 'Keyboard e2e 150' });
  for (const side of ['90:980:0:270', '90:980:990:270']) {
    const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', masterPath, '-vf', `extractplanes=y,crop=${side}`, '-f', 'rawvideo', '-'],
      { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
    const peak = stdout.reduce((most, luma) => Math.max(most, luma), 0);
    // File QA's limit is 40 and the background is about 30. Every frame is read, where file QA samples ten a second.
    assert.ok(stdout.length > 0 && peak <= 34, `${side}: brightest pixel ${peak}`);
  }
});

test('illustrations are read from the render folder, and a missing one is named', { timeout: 300_000 }, async () => {
  const id = (i: number) => String(i).repeat(64);
  const scenes = fixtureScenes.map((scene, i) => ({ ...scene, panel: { id: id(i) } })) as StoryboardScene[];
  await assert.rejects(encode('no-panels', { scenes }), { statusCode: 409, message: /illustration for scene \d could not be read/ });
  await assert.rejects(encode('half-panels', { scenes: [scenes[0]!, ...fixtureScenes.slice(1)] }), { statusCode: 400, message: /Finish illustrating/ });
  await Promise.all(scenes.map(async (_, i) => {
    const canvas = createCanvas(90, 160);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = i % 2 ? 'blue' : 'red';
    ctx.fillRect(0, 0, 90, 160);
    await writeFile(path.join(base, `panel-${id(i)}.jpg`), canvas.toBuffer('image/jpeg'));
  }));
  const { masterPath } = await encode('panels', { scenes });
  assert.deepEqual((await Promise.all([30, 250].map((frame) => colorAt(masterPath, frame)))).map(strongest), ['red', 'blue']);
});

test('a film too far from the narration, and a render without a timed voiceover, are refused', async () => {
  await assert.rejects(encode('fast', { videoPath: await film(40) }));
  await assert.rejects(encode('untimed', { timeline: null }), { statusCode: 400, message: /needs a voiceover with word timings/ });
});

test('cancelling stops the render', { timeout: 60_000 }, async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    await assert.rejects(encode('cancelled', { signal: controller.signal }), { code: 'JOB_CANCELLED' });
  } finally {
    clearTimeout(timer);
  }
});
