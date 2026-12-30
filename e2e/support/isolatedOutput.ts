import { expect, test as base } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

async function stop(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'close');
  child.kill('SIGTERM');
  await exited;
}

export const RATE = 48_000;
type Monitor = { size: () => number; samples: (from: number) => Buffer };

/** Private output only. No discovery, physical devices, system mixer or default recording source. */
export const test = base.extend<{ monitor: Monitor }, { sound: NodeJS.ProcessEnv }>({
  sound: [
    async ({}, use) => {
      if (process.platform !== 'linux' || process.env.E2E_BASE_URL || process.env.VERIO_PREVIEW_AUDIO !== '1')
        throw new Error('Use the opt-in desktop audio check with a local disposable studio on Linux.');
      const dir = await mkdtemp('/tmp/verio-output-');
      const socket = join(dir, 'pulse.sock');
      const sound = {
        PULSE_SERVER: 'unix:' + socket,
        PULSE_RUNTIME_PATH: join(dir, 'run'),
        PULSE_STATE_PATH: join(dir, 'state'),
        PULSE_COOKIE: join(dir, 'cookie'),
        PULSE_CLIENTCONFIG: '/dev/null',
      };
      const env = { ...process.env, ...sound };
      let daemon: ChildProcess | undefined, clock: ChildProcess | undefined;
      try {
        await mkdir(sound.PULSE_RUNTIME_PATH);
        await mkdir(sound.PULSE_STATE_PATH);
        await writeFile(sound.PULSE_COOKIE, randomBytes(256), { mode: 0o600 });
        daemon = spawn('pulseaudio', [
          '-n', '--daemonize=no', '--disable-shm=yes', '--use-pid-file=no', '--exit-idle-time=-1',
          '--load=module-null-sink sink_name=isolated rate=' + RATE,
          '--load=module-stream-restore',
          '--load=module-native-protocol-unix socket=' + socket + ' auth-cookie=' + sound.PULSE_COOKIE,
        ], { env: { ...env, DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + join(dir, 'unused') }, stdio: 'ignore' });
        await once(daemon, 'spawn');
        await expect.poll(() => existsSync(socket), { message: 'Private PulseAudio output did not start.' }).toBe(true);
        const sinks = execFileSync('pactl', ['-s', sound.PULSE_SERVER, 'list', 'short', 'sinks'], { env, encoding: 'utf8' });
        expect(sinks.trim().split('\n').map((row) => row.split('\t')[1])).toEqual(['isolated']);

        // Keep time advancing even while all browser streams are paused.
        const zero = openSync('/dev/zero', 'r');
        try {
          clock = spawn('pacat', [
            '-s', sound.PULSE_SERVER, '-d', 'isolated', '--playback', '--raw', '--format=s16le',
            '--channels=2', '--rate=' + RATE, '--latency-msec=20',
          ], { env, stdio: [zero, 'ignore', 'ignore'] });
          await once(clock, 'spawn');
        } finally {
          closeSync(zero);
        }
        await use(sound);
      } finally {
        await stop(clock);
        await stop(daemon);
        await rm(dir, { recursive: true, force: true });
      }
    },
    { scope: 'worker' },
  ],
  launchOptions: [
    async ({ sound, browserName, launchOptions }, use) => {
      // Headless Chromium normally suppresses all sound, including the positive control.
      await use({
        ...launchOptions,
        ignoreDefaultArgs: browserName === 'chromium' ? ['--mute-audio'] : launchOptions.ignoreDefaultArgs,
        env: { ...process.env, ...launchOptions.env, ...sound },
      });
    },
    { scope: 'worker' },
  ],
  monitor: async ({ sound }, use) => {
    const listener = spawn('parec', [
      '-s', sound.PULSE_SERVER!, '-d', 'isolated.monitor', '--raw', '--format=s16le',
      '--channels=1', '--rate=' + RATE, '--latency-msec=28',
    ], { env: { ...process.env, ...sound }, stdio: ['ignore', 'pipe', 'ignore'] });
    const blocks: Buffer[] = [];
    let bytes = 0;
    listener.stdout.on('data', (chunk: Buffer) => {
      blocks.push(chunk);
      bytes += chunk.length;
    });
    try {
      await once(listener, 'spawn');
      await expect.poll(() => bytes).toBeGreaterThan(8000);
      await use({ size: () => bytes / 2, samples: (from) => Buffer.concat(blocks).subarray(from * 2) });
    } finally {
      await stop(listener);
    }
  },
});
