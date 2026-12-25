import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { getLogger } from '../logger';
import { resolveConfinedPath } from '../storage';

const LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Makes `<dataDir>/tmp` this process's temporary directory and returns it. A render writes gigabytes of frames, and the
 * service's own /tmp is held in memory (D-21). Entries a crashed render left more than a day ago are removed.
 */
export function ensureRenderTempDir(dataDir: string): string {
  const dir = resolveConfinedPath(dataDir, 'tmp');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The clean-up below must never run in a directory a link points to.
  if (!lstatSync(dir).isDirectory()) throw new Error('The tmp entry in DATA_DIR must be a directory, not a link.');
  chmodSync(dir, 0o700);
  const oldest = Date.now() - LEFTOVER_AGE_MS;
  for (const name of readdirSync(dir)) {
    try {
      const entry = resolveConfinedPath(dir, name);
      if (lstatSync(entry).mtimeMs < oldest) rmSync(entry, { recursive: true, force: true });
    } catch (err) {
      getLogger().warn({ code: (err as NodeJS.ErrnoException).code }, 'could not remove an old temporary entry');
    }
  }
  process.env.TMPDIR = dir;
  return dir;
}
