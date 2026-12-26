import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import type { ResolvedLayout } from '../../src/video/props';
import type { PictureEncodeInput } from '../masterEncoder';
import { startAssetServer, type AssetServer } from './assetServer';
import { FIXTURE_TITLE, fixtureScenes, fixtureTimeline } from './compositionFixture';
import { isBrowserNetworkChange, remotionEncoder, type RemotionEncoderDeps } from './renderer';

type Select = NonNullable<RemotionEncoderDeps['selectCompositionImpl']>;
type Render = NonNullable<RemotionEncoderDeps['renderMediaImpl']>;
type RenderOptions = Parameters<Render>[0];

const previousBundle = process.env.VIDEO_BUNDLE_DIR;
const previousTabs = process.env.RENDER_BROWSER_TABS;
const timeline = fixtureTimeline();
const layout: ResolvedLayout = {
  captions: [{ startSec: 0, endSec: 1, lines: [{ text: 'One bee', fontSize: 60, box: { x: 200, y: 1100, w: 300, h: 72 } }] }],
  stats: [], texts: [], panels: [], brandMark: null, fonts: { 'DM Sans': true },
};
let workDir: string;
let input: PictureEncodeInput;

before(() => {
  workDir = mkdtempSync(path.join(os.tmpdir(), 'mm-remotion-'));
  writeFileSync(path.join(workDir, 'index.html'), '<!doctype html>');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-ac', '1', path.join(workDir, 'mix.wav')]);
  // Smaller than a real film; only its length matters here.
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=26', '-c:v', 'libx264', '-preset', 'ultrafast', path.join(workDir, 'film-26.mp4')]);
  process.env.VIDEO_BUNDLE_DIR = workDir;
  process.env.RENDER_BROWSER_TABS = '3';
  input = {
    scenes: fixtureScenes, timeline, title: FIXTURE_TITLE, format: 'rapid-30s', frameCount: 840, captionWords: undefined, includeBrandMark: true,
    audioPath: path.join(workDir, 'mix.wav'), videoPath: null, workDir, timeoutMs: 20_000,
  };
});
after(() => {
  for (const [key, value] of [['VIDEO_BUNDLE_DIR', previousBundle], ['RENDER_BROWSER_TABS', previousTabs]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(workDir, { recursive: true, force: true });
});

/** Stand-ins for Remotion around a real asset server; `render` gets the call number, starting at 1. */
function harness(render: (call: number, options: RenderOptions) => Promise<void>, durationInFrames = 840) {
  const calls: { select: Parameters<Select>[0][]; render: RenderOptions[]; lines: string[]; servers: AssetServer[] } = { select: [], render: [], lines: [], servers: [] };
  const deps: RemotionEncoderDeps = {
    selectCompositionImpl: (async (options: Parameters<Select>[0]) => {
      calls.select.push(options);
      return { id: 'Master', durationInFrames, fps: 30, width: 1080, height: 1920, props: { ...options.inputProps, layout } };
    }) as unknown as Select,
    renderMediaImpl: (async (options: RenderOptions) => {
      calls.render.push(options);
      await render(calls.render.length, options);
    }) as unknown as Render,
    startAssetServerImpl: async (files) => {
      const server = await startAssetServer(files);
      calls.servers.push(server);
      return server;
    },
    onBrowserLine: (type, line) => { calls.lines.push(`${type}: ${line}`); },
  };
  return { calls, deps };
}
const writeMaster = async (options: RenderOptions) => { writeFileSync(options.outputLocation!, 'mp4'); };
/** Never finishes on its own, like a long render: only the cancel signal ends it. */
const untilCancelled = (options: RenderOptions) => new Promise<void>((_, reject) => {
  writeFileSync(options.outputLocation!, 'partial');
  options.cancelSignal!(() => reject(new Error('renderMedia() got cancelled')));
});
async function assertNothingLeft({ servers }: { servers: AssetServer[] }) {
  assert.equal(existsSync(path.join(workDir, 'master.mp4')), false);
  assert.equal(servers.length, 1);
  await assert.rejects(fetch(servers[0]!.urls.audio), (err: Error) => (err.cause as { code?: string }).code === 'ECONNREFUSED');
}
const networkChanged = () => new Error('Browser failed: net::ERR_NETWORK_CHANGED');

test('renders with fixed options, media from the listener and nothing taken from the caller', async () => {
  const progress: number[] = [];
  const { calls, deps } = harness(async (_, options) => {
    assert.equal((await fetch((options.inputProps as { assets: { audio: string } }).assets.audio)).status, 200);
    for (const value of [0, 0.104, 0.109, 0.5, 1]) options.onProgress!({ progress: value } as never);
    await writeMaster(options);
  });
  const result = await remotionEncoder({ ...input, onProgress: (pct) => progress.push(pct) }, deps);
  assert.equal(readFileSync(result.masterPath, 'utf8'), 'mp4');
  assert.equal(path.dirname(result.masterPath), workDir);
  assert.deepEqual(result.captionLayout, layout);
  assert.deepEqual(result.fonts, { loaded: ['DM Sans'], missing: [] });
  assert.equal(result.layout.length, 280);
  assert.equal(result.layout[0]!.boxes[0]!.role, 'caption');
  assert.deepEqual(progress, [0, 10, 50, 100]);

  const options = calls.render[0]!;
  assert.deepEqual(Object.keys(options).sort(), [
    'audioBitrate', 'audioCodec', 'cancelSignal', 'chromiumOptions', 'codec', 'composition', 'concurrency', 'encodingBufferSize', 'encodingMaxRate',
    'enforceAudioTrack', 'ffmpegOverride', 'inputProps', 'licenseKey', 'logLevel', 'mediaCacheSizeInBytes', 'offthreadVideoCacheSizeInBytes',
    'onBrowserLog', 'onProgress', 'outputLocation', 'overwrite', 'pixelFormat', 'sampleRate', 'serveUrl', 'videoBitrate', 'x264Preset',
  ]);
  assert.deepEqual(options.chromiumOptions, { gl: 'swangle' });
  assert.equal(options.concurrency, 3);
  assert.equal(options.offthreadVideoCacheSizeInBytes, 512 * 1024 * 1024);
  assert.equal(options.mediaCacheSizeInBytes, 512 * 1024 * 1024);
  assert.deepEqual(options.ffmpegOverride!({ type: 'pre-stitcher', args: ['-i', 'in', 'out.mp4'] }), ['-i', 'in', '-minrate', '6M', '-x264-params', 'nal-hrd=cbr:filler=1', 'out.mp4']);
  assert.deepEqual(options.ffmpegOverride!({ type: 'stitcher', args: ['-c:a', 'copy', 'out.mp4'] }), ['-c:a', 'copy', '-t', '27.978667', 'out.mp4']);
  assert.deepEqual(calls.select[0]!.chromiumOptions, { gl: 'swangle' });
  assert.equal((calls.select[0]!.inputProps as { picture: unknown }).picture, null);
  await assert.rejects(fetch(calls.servers[0]!.urls.audio));
});

test('draws the words the editor corrected, not the script\'s', async () => {
  const { calls, deps } = harness((_, options) => writeMaster(options));
  await remotionEncoder({ ...input, captionWords: [{ text: 'Corrected', start: 0, end: 1 }] }, deps);
  assert.deepEqual((calls.render[0]!.inputProps as { timeline: { words: unknown } }).timeline.words, [{ text: 'Corrected', start: 0, end: 1 }]);
});

test('a render that loses the network is rendered again once', async () => {
  const once = harness(async (call, options) => {
    if (call === 1) throw networkChanged();
    await writeMaster(options);
  });
  await remotionEncoder(input, once.deps);
  assert.equal(once.calls.render.length, 2);

  // The media process reports only its broken pipe; the page's console named the cause.
  const pipe = harness(async (call, options) => {
    if (call > 1) return writeMaster(options);
    options.onBrowserLog!({ text: 'Failed to load resource: net::ERR_NETWORK_CHANGED', type: 'error', stackTrace: [] });
    throw new Error('Could not extract frame from compositor Error: write ECANCELED');
  });
  await remotionEncoder(input, pipe.deps);
  assert.equal(pipe.calls.render.length, 2);

  const twice = harness(async () => { throw networkChanged(); });
  await assert.rejects(remotionEncoder(input, twice.deps), {
    code: 'RENDER_NETWORK_LOST', statusCode: 503, safeMessage: true,
    message: 'The render browser lost its network connection twice. Render again; rendering is free.',
  });
  assert.equal(twice.calls.render.length, 2);
  await assertNothingLeft(twice.calls);
});

test('any other failure is not repeated, and no token leaves with it', async () => {
  const { calls, deps } = harness(async (_, options) => {
    const { audio } = (options.inputProps as { assets: { audio: string } }).assets;
    options.onBrowserLog!({ text: `Failed to load ${audio} and http://localhost:3000/proxy?src=${encodeURIComponent(audio)}`, type: 'error', stackTrace: [] });
    throw new Error(`write ECANCELED while reading ${audio}`);
  });
  await assert.rejects(remotionEncoder(input, deps), (err: Error & { safeMessage?: boolean }) => {
    assert.match(err.message, /write ECANCELED.*\/a\/<token>\/audio\.wav/);
    assert.doesNotMatch(`${err.message}${err.stack}`, /[0-9a-f]{48}/);
    assert.equal(err.safeMessage, undefined);
    return true;
  });
  assert.equal(calls.render.length, 1);
  assert.equal(calls.lines.length, 1);
  assert.doesNotMatch(calls.lines[0]!, /[0-9a-f]{48}/);
  await assertNothingLeft(calls);

  const short = harness((_, options) => writeMaster(options), 839);
  await assert.rejects(remotionEncoder(input, short.deps), /839 frames and the master needs 840/);
  assert.equal(short.calls.render.length, 0);
});

test('a cancelled render ends at once, is not repeated and leaves nothing', async () => {
  const controller = new AbortController();
  const { calls, deps } = harness((_, options) => {
    setTimeout(() => controller.abort(), 20);
    return untilCancelled(options);
  });
  await assert.rejects(remotionEncoder({ ...input, signal: controller.signal }, deps), { name: 'AbortError', code: 'JOB_CANCELLED' });
  assert.equal(calls.render.length, 1);
  await assertNothingLeft(calls);

  const none = harness((_, options) => writeMaster(options));
  await assert.rejects(remotionEncoder({ ...input, signal: AbortSignal.abort() }, none.deps), { name: 'AbortError', code: 'JOB_CANCELLED' });
  assert.deepEqual([none.calls.select.length, none.calls.servers.length], [0, 0]);
});

test('a render over the time limit is stopped, even while it is being repeated', async () => {
  const { calls, deps } = harness(async (call, options) => {
    if (call === 1) throw networkChanged();
    await untilCancelled(options);
  });
  await assert.rejects(remotionEncoder({ ...input, timeoutMs: 1000 }, deps), {
    code: 'TIMED_OUT', statusCode: 504, safeMessage: true, message: /^The render took longer than 1 seconds and was stopped\./,
  });
  assert.equal(calls.render.length, 2);
  await assertNothingLeft(calls);
});

test('a film is stretched or shortened to the narration, by at most 15%', async () => {
  const film = path.join(workDir, 'film-26.mp4');
  const { calls, deps } = harness((_, options) => writeMaster(options));
  await remotionEncoder({ ...input, videoPath: film }, deps);
  const props = calls.render[0]!.inputProps as { picture: { durationSec: number; playbackRate: number }; assets: { picture: string } };
  assert.ok(Math.abs(props.picture.durationSec - 26) < 0.01);
  assert.ok(Math.abs(props.picture.playbackRate - 26 / 28) < 0.001, `${props.picture.playbackRate}`);
  assert.match(props.assets.picture, /\/picture\.mp4$/);

  const refused = harness((_, options) => writeMaster(options));
  const long = { ...input, videoPath: film, frameCount: 930, timeline: { ...timeline, durationSec: 31 } };
  await assert.rejects(remotionEncoder(long, refused.deps), { statusCode: 409, safeMessage: true, message: /runs 26\.0 s and the narration 31\.0 s\..*at most 15%/ });
  await assert.rejects(remotionEncoder({ ...input, videoPath: path.join(workDir, 'mix.wav') }, refused.deps), { statusCode: 422, safeMessage: true });
  assert.equal(refused.calls.select.length, 0);
});

test('storyboard text the page may not be given is refused in words the editor can use', async () => {
  const { calls, deps } = harness((_, options) => writeMaster(options));
  await assert.rejects(remotionEncoder({ ...input, title: 'http://169.254.169.254/latest' }, deps), {
    statusCode: 422, safeMessage: true, message: 'On-screen text cannot be a web address. Edit the text and try again.',
  });
  assert.equal(calls.select.length, 0);
  await assert.rejects(remotionEncoder({ ...input, timeline: null }, deps), { statusCode: 400 });
});

test('a network change is recognised in the error or its cause', () => {
  assert.ok(isBrowserNetworkChange(networkChanged()));
  assert.ok(isBrowserNetworkChange(new Error('render failed', { cause: networkChanged() })));
  for (const other of [new Error('write ECANCELED'), new Error('net::ERR_CONNECTION_REFUSED'), undefined, 'x']) assert.equal(isBrowserNetworkChange(other), false);
});
