/**
 * Runs the official OpenArt CLI (https://github.com/OpenArt-AI/cli). OpenArt has no API keys: the service account signs
 * in once with `openart login`. Arguments are passed as a list, never through a shell, and the CLI gets a bare
 * environment so none of the studio's own secrets reach it.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { providerError } from './providerClient';

export interface OpenArtResult { ok: boolean; stdout: string; stderr: string; missing: boolean }
export type OpenArtRunner = (args: string[], opts: { signal?: AbortSignal; timeoutMs?: number }) => Promise<OpenArtResult>;

function binary(): string {
  const configured = process.env.OPENART_CLI_PATH?.trim();
  if (configured) return configured;
  // The installer's fallback folder is not on a systemd service's PATH.
  const local = path.join(os.homedir(), '.local', 'bin', 'openart');
  return existsSync(local) ? local : 'openart';
}

export const runOpenArt: OpenArtRunner = (args, { signal, timeoutMs = 60_000 }) => new Promise((resolve) => {
  const env = { HOME: os.homedir(), PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };
  execFile(binary(), args, { shell: false, cwd: os.tmpdir(), env, signal, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
    resolve({ ok: !error, stdout, stderr, missing: (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' });
  });
});

export const notSignedIn = (stderr: string): boolean => /not logged in|logged in to|openart login/i.test(stderr);

/** Runs a command that never spends credits and returns its JSON. */
export async function openArtJson<T>(run: OpenArtRunner, args: string[], signal?: AbortSignal): Promise<T> {
  const result = await run([...args, '--json', '--no-input'], { signal });
  if (result.missing) throw providerError(503, 'The OpenArt command-line tool is not installed on the studio server. See "OpenArt" in the README.', { category: 'failed', retryable: false });
  if (!result.ok && notSignedIn(result.stderr)) throw providerError(503, 'OpenArt is not signed in on the studio server. Run `openart login` there, then try again.', { category: 'rejected', retryable: false });
  if (result.ok) {
    try {
      return JSON.parse(result.stdout) as T;
    } catch { /* reported below */ }
  }
  throw providerError(502, 'OpenArt did not answer. Try again.', { category: 'unreachable', retryable: true });
}
