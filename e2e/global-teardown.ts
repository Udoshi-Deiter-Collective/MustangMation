import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dropTestDatabase } from '../server/db/testDb';

// Playwright requires a default export for globalTeardown.
export default async function globalTeardown(): Promise<void> {
  if (process.env.E2E_BASE_URL?.trim()) return; // external studio: nothing of ours to remove
  await dropDatabase();
  const dir = process.env.E2E_DATA_DIR;
  if (!dir) return;
  const resolved = path.resolve(dir);
  // Only ever delete our own temp directory.
  if (
    resolved.startsWith(path.resolve(tmpdir()) + path.sep) &&
    path.basename(resolved).startsWith('mustangmation-e2e-')
  ) {
    rmSync(resolved, { recursive: true, force: true });
  }
}

// Must not mask test results; the next run's stale sweep removes anything left behind.
async function dropDatabase(): Promise<void> {
  const name = process.env.E2E_DATABASE_NAME;
  if (!name) return;
  try {
    await dropTestDatabase(name);
  } catch (err) {
    process.stderr.write(`e2e teardown: could not drop ${name}: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  }
}
