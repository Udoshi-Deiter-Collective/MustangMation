import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { promisify } from 'node:util';
import { renderMedia, selectComposition, type ChromiumOptions } from '@remotion/renderer';
import { bundlePath } from './bundlePath';

const run = promisify(execFile);
let workDir: string | null = null;

/** chmod -R, applied to a directory before its children when unlocking and after them when locking. */
async function setWritable(target: string, writable: boolean): Promise<void> {
  if (writable) await chmod(target, 0o755);
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) await setWritable(full, writable);
    else await chmod(full, writable ? 0o644 : 0o444);
  }
  if (!writable) await chmod(target, 0o555);
}

after(async () => {
  delete process.env.VIDEO_BUNDLE_DIR;
  if (!workDir) return;
  await setWritable(workDir, true);
  await rm(workDir, { recursive: true, force: true });
});

test('renders the 60-frame composition from a read-only bundle', { timeout: 180_000 }, async () => {
  const built = bundlePath(); // throws, and so fails the test, when the bundle has not been built
  workDir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-toolchain-test-'));
  const readOnly = path.join(workDir, 'bundle');
  await cp(built, readOnly, { recursive: true });
  await setWritable(readOnly, false);
  process.env.VIDEO_BUNDLE_DIR = readOnly;

  const serveUrl = bundlePath();
  assert.equal(serveUrl, readOnly);
  const inputProps = { title: 'MustangMation', caption: 'Toolchain check' };
  const chromiumOptions: ChromiumOptions = { gl: 'swangle' };
  assert.equal('disableWebSecurity' in chromiumOptions, false);
  const composition = await selectComposition({ serveUrl, id: 'Master', inputProps, chromiumOptions, logLevel: 'error' });
  const outputLocation = path.join(workDir, 'master.mp4');
  await renderMedia({
    composition, serveUrl, inputProps, codec: 'h264', pixelFormat: 'yuv420p', outputLocation, overwrite: true,
    concurrency: 2, chromiumOptions, licenseKey: 'free-license', logLevel: 'warn',
  });

  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames', '-of', 'json', outputLocation,
  ]);
  const [video] = (JSON.parse(stdout) as { streams: Array<Record<string, unknown>> }).streams;
  assert.deepEqual(
    {
      codec: video?.codec_name, pixelFormat: video?.pix_fmt, width: video?.width, height: video?.height,
      fps: video?.r_frame_rate, frames: video?.nb_read_frames,
    },
    { codec: 'h264', pixelFormat: 'yuv420p', width: 1080, height: 1920, fps: '30/1', frames: '60' },
  );
});
