import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';
import { renderMedia } from '@remotion/renderer';
import { captionLineStats, measureLoudness } from '../fileQa';
import { synthesizeLocalSpeech } from '../headlessAudio';
import type { PictureEncodeInput } from '../masterEncoder';
import { startAssetServer, type AssetServer } from './assetServer';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './compositionFixture';
import { remotionEncoder, type RemotionEncoderDeps } from './renderer';

const run = promisify(execFile);
const timeline = fixtureTimeline();
const FRAMES = 840;
const previousTabs = process.env.RENDER_BROWSER_TABS;
const consoleMethods = { log: console.log, warn: console.warn, error: console.error };
/** What Remotion printed and what the page wrote to its console. */
let lines: string[] = [];
let servers: AssetServer[] = [];
let base: string;
let audioPath: string;

before(async () => {
  process.env.RENDER_BROWSER_TABS = '2';
  for (const method of ['log', 'warn', 'error'] as const) {
    console[method] = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  }
  base = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-remotion-test-'));
  audioPath = path.join(base, 'mix.wav');
  await writeFile(audioPath, await synthesizeLocalSpeech(fixtureScenes.map((scene) => scene.voiceover).join(' ')));
});
after(async () => {
  Object.assign(console, consoleMethods);
  if (previousTabs === undefined) delete process.env.RENDER_BROWSER_TABS;
  else process.env.RENDER_BROWSER_TABS = previousTabs;
  await rm(base, { recursive: true, force: true });
});

/** Red for the first half, then blue, and green for the last second. The sound runs past the picture, as many films' does. */
async function film(name: string, seconds: number): Promise<string> {
  const file = path.join(base, name);
  const part = (color: string, length: number) => ['-f', 'lavfi', '-i', `color=c=${color}:s=360x640:r=24:d=${length}`];
  await run('ffmpeg', [
    '-v', 'error', ...part('red', seconds / 2), ...part('blue', seconds / 2 - 1), ...part('green', 1),
    '-f', 'lavfi', '-i', `sine=frequency=880:duration=${seconds + 0.4}`, '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
  ]);
  return file;
}

async function encode(name: string, videoPath: string | null, extra: Partial<PictureEncodeInput> = {}, frameRange?: [number, number]) {
  lines = [];
  servers = [];
  const workDir = path.join(base, name);
  await mkdir(workDir);
  const deps: RemotionEncoderDeps = {
    ...(frameRange ? { renderMediaImpl: ((options: Parameters<typeof renderMedia>[0]) => renderMedia({ ...options, frameRange })) as typeof renderMedia } : {}),
    startAssetServerImpl: async (files) => {
      const server = await startAssetServer(files);
      servers.push(server);
      return server;
    },
    onBrowserLine: (_, line) => { lines.push(line); },
  };
  return remotionEncoder({
    scenes: fixtureScenes, timeline, title: FIXTURE_TITLE, format: 'rapid-30s', frameCount: FRAMES, captionWords: undefined, includeBrandMark: true,
    audioPath, videoPath, workDir, timeoutMs: 280_000, ...extra,
  }, deps);
}

/** Which of red, green and blue is strongest at one point of one decoded frame. */
async function colorAt(file: string, frame: number, y = 1600): Promise<string> {
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),crop=2:2:540:${y}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { encoding: 'buffer' });
  assert.ok(stdout.length >= 3, `frame ${frame} was not decoded`);
  const rgb = [...stdout.subarray(0, 3)];
  // The background is nearly black: an empty frame has no strong channel.
  return Math.max(...rgb) < 90 ? `background (${rgb})` : ['red', 'green', 'blue'][rgb.indexOf(Math.max(...rgb))]!;
}

/** Names of all processes started, directly or not, by this one. */
function descendants(): string[] {
  const processes = readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    try {
      const match = /^\d+ \((.*)\) (\S) (\d+)/s.exec(readFileSync(`/proc/${pid}/stat`, 'utf8'));
      return match && match[2] !== 'Z' ? [{ pid: Number(pid), name: match[1]!, parent: Number(match[3]) }] : [];
    } catch {
      return []; // It ended while being listed.
    }
  });
  const under = (parent: number): string[] => processes.filter((entry) => entry.parent === parent).flatMap((entry) => [entry.name, ...under(entry.pid)]);
  return under(process.pid);
}

const noFallback = () => assert.deepEqual(lines.filter((line) => /CORS|cross-origin|falling back|fallback/i.test(line)), []);
const secondsOf = async (file: string) => Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).stdout);

test('a shorter film and the narration are loaded from the listener and fill the master', { timeout: 300_000 }, async () => {
  const progress: number[] = [];
  const { masterPath, layout, fonts } = await encode('short', await film('film-25.mp4', 25), { onProgress: (pct) => progress.push(pct) });
  const stats = servers[0]!.stats();
  for (const name of ['audio.wav', 'picture.mp4'] as const) assert.ok(stats[name].completedGets >= 1, `${name}: ${JSON.stringify(stats)}`);
  noFallback();
  assert.equal(progress.at(-1), 100);

  const { stdout } = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,pix_fmt,r_frame_rate,bit_rate,nb_read_frames,sample_rate', '-of', 'json', masterPath]);
  const [video, audio] = (JSON.parse(stdout) as { streams: Record<string, string | number>[] }).streams;
  assert.deepEqual([video!.codec_name, video!.width, video!.height, video!.pix_fmt, video!.r_frame_rate, video!.nb_read_frames], ['h264', 1080, 1920, 'yuv420p', '30/1', String(FRAMES)]);
  assert.ok(Number(video!.bit_rate) >= 5_000_000, `flat colours still measure ${video!.bit_rate} b/s`);
  assert.deepEqual([audio!.codec_name, audio!.sample_rate], ['aac', '48000']);
  const [mix, master] = await Promise.all([measureLoudness(audioPath), measureLoudness(masterPath)]);
  assert.ok(mix!.lufs > -40, 'the narration is audible');
  assert.ok(Math.abs(master!.lufs - mix!.lufs) < 0.5, `mix ${mix!.lufs} LUFS, master ${master!.lufs} LUFS`);
  const seconds = await secondsOf(masterPath);
  assert.ok(seconds <= 28 && seconds > 27.99, `a narration that fills its format may not run over it: ${seconds} s`);

  assert.equal(await colorAt(masterPath, 120, 960), 'red');
  // 25 s stretched to 28 s: the change halfway stays halfway, and the last second starts at 26.88 s.
  assert.deepEqual(await Promise.all([410, 430, 800, 812, FRAMES - 1].map((frame) => colorAt(masterPath, frame))), ['red', 'blue', 'blue', 'green', 'green']);
  assert.deepEqual(fonts.missing, []);
  const captions = captionLineStats(layout);
  assert.ok(captions.maxLines >= 1 && captions.maxLines <= 2 && captions.outOfBand.length === 0, JSON.stringify(captions));
});

test('a longer film is played faster and ends with the master', { timeout: 300_000 }, async () => {
  const from = 780;
  const { masterPath } = await encode('long', await film('film-31.mp4', 31), {}, [from, FRAMES - 1]);
  noFallback();
  assert.ok(Math.abs(await secondsOf(masterPath) - 2) < 0.1);
  // 31 s shortened to 28 s: the last second starts at 27.1 s, frame 813.
  assert.deepEqual(await Promise.all([780, 806, 819, FRAMES - 1].map((frame) => colorAt(masterPath, frame - from))), ['blue', 'blue', 'green', 'green']);
});

test('a render cancelled after three seconds leaves no file, browser or listener', { timeout: 120_000 }, async () => {
  const controller = new AbortController();
  let browserSeen = false;
  const timer = setTimeout(() => {
    browserSeen = descendants().some((name) => name.startsWith('chrome'));
    controller.abort();
  }, 3000);
  try {
    await assert.rejects(encode('cancelled', await film('film-28.mp4', 28), { signal: controller.signal }), { name: 'AbortError', code: 'JOB_CANCELLED' });
  } finally {
    clearTimeout(timer);
  }
  assert.ok(browserSeen, 'the browser was running when the render was cancelled');
  assert.equal(existsSync(path.join(base, 'cancelled', 'master.mp4')), false);
  await assert.rejects(fetch(servers[0]!.urls.audio), (err: Error) => (err.cause as { code?: string }).code === 'ECONNREFUSED');
  // Remotion ends its browser without waiting for it, and gives it two seconds to close by itself.
  const deadline = Date.now() + 10_000;
  while (descendants().some((name) => name.startsWith('chrome')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(descendants().filter((name) => name.startsWith('chrome')), []);
});
