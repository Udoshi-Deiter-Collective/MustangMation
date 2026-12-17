import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Playwright requires a default export for globalTeardown.
export default async function globalTeardown(): Promise<void> {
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
