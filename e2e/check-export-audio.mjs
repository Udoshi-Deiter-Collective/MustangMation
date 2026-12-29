// Optional desktop codec check. Uses the actual browser exporter with local
// timing markers, no studio server, accounts, provider calls or user files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'vite';

const engines = new Map([
  ['chromium', chromium],
  ['chrome', chromium],
  ['firefox', firefox],
  ['webkit', webkit],
]);
const requested = process.argv.length > 2 ? process.argv.slice(2) : ['chromium'];
for (const name of requested) assert.ok(engines.has(name), 'Choose chromium, chrome, firefox or webkit.');

const bundle = await build({
  configFile: false,
  envFile: false,
  publicDir: false,
  logLevel: 'error',
  build: {
    write: false,
    lib: {
      entry: fileURLToPath(new URL('../src/campaign/encodeMovie.ts', import.meta.url)),
      formats: ['iife'],
      name: 'VerioExport',
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const scripts = [bundle].flat().flatMap((b) => b.output.filter((out) => out.type === 'chunk'));
assert.equal(scripts.length, 1);

async function encode({ seconds, channels, rate, markers }) {
  const audio = new AudioBuffer({ sampleRate: rate, numberOfChannels: channels, length: rate * seconds });
  for (let channel = 0; channel < channels; channel++) {
    const data = audio.getChannelData(channel);
    for (const position of markers) data[position] = 0.8;
  }
  // A small canvas keeps this a timing check even for a 90-second mix.
  const canvas = document.createElement('canvas');
  canvas.width = 144;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#242426';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ff794a';
  const movie = await window.VerioExport.encodeMovie({
    canvas,
    audio,
    frames: seconds * 30,
    draw(frame) {
      if (frame % 30 === 0) ctx.fillRect(frame / 30, 0, 1, canvas.height);
    },
    progress() {},
    signal: AbortSignal.timeout(180000),
  });
  const reader = new FileReader();
  const value = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(movie);
  });
  return value.split(',')[1];
}

function measure(path, { rate, seconds, channels, markers }) {
  const opts = { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, timeout: 30000 };
  const { packets, streams } = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'packet=pts_time:stream=codec_name,channels,sample_rate',
        '-of',
        'json',
        path,
      ],
      opts,
    ),
  );
  assert.equal(streams.length, 1);
  const stream = streams[0];
  assert.equal(Number(stream.sample_rate), rate);
  assert.equal(stream.channels, channels);
  const times = packets.map((p) => Number(p.pts_time));
  assert.ok(times[0] <= 0 && times.at(-1) >= seconds - 1 / 30, 'Audio misses the first or last video frame');
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    assert.ok(gap > 0 && gap < 1 / 30, 'Audio timeline jumps at packet ' + i);
  }
  const raw = execFileSync(
    'ffmpeg',
    ['-nostdin', '-xerror', '-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'],
    opts,
  );
  const pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  assert.ok(Math.abs(pcm.length / rate - seconds) < 1 / 30, 'Audio length differs by a frame or more');
  const offsets = markers.map((position) => {
    let peak = position;
    for (let i = position - rate / 20; i < Math.min(pcm.length, position + rate / 20); i++) {
      if (Math.abs(pcm[i]) > Math.abs(pcm[peak])) peak = i;
    }
    assert.ok(Math.abs(pcm[peak]) > 0.15, 'Missing marker at sample ' + position);
    return Math.abs(peak - position);
  });
  const error = Math.max(...offsets);
  assert.ok(error <= rate / 1000, 'A marker shifted by ' + error + ' samples (more than 1 ms)');
  return { codec: stream.codec_name, packets: packets.length, markers: markers.length, maxErrorSamples: error };
}

const dir = await mkdtemp(join(tmpdir(), 'verio-audio-'));
try {
  const file = join(dir, 'test.html');
  await writeFile(file, '<!doctype html><title>Verio export timing</title>');
  for (const name of requested) {
    const browser = await engines.get(name).launch(name === 'chrome' ? { channel: 'chrome' } : {});
    try {
      const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
      await page.goto(pathToFileURL(file).href);
      await page.addScriptTag({ content: scripts[0].code });
      for (const [seconds, channels] of [
        [65, 1],
        [90, 2],
      ]) {
        const rate = 48000;
        const markers = [0.125, 1.9, 2.51, 5.01, 15.09, 29.99, 40.005, 59.99, 64.8, seconds - 0.01].map((t) =>
          Math.round(t * rate),
        );
        const input = { seconds, channels, rate, markers };
        const result = await page.evaluate(encode, input);
        const path = join(dir, name + '-' + seconds + '.video');
        await writeFile(path, Buffer.from(result, 'base64'));
        console.log(name, browser.version(), { seconds, channels, ...measure(path, input) });
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
