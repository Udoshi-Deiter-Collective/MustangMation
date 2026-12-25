/**
 * Builds the Remotion bundle at build/video-bundle and makes Chrome Headless Shell available.
 * Runs once per image or release, never per render. --skip-browser is for sandboxes without network.
 */
import { readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { ensureBrowser } from '@remotion/renderer';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'build/video-bundle');

function sizeOf(dir: string): number {
  return readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    const full = path.join(dir, entry.name);
    return total + (entry.isDirectory() ? sizeOf(full) : statSync(full).size);
  }, 0);
}

try {
  if (!process.argv.includes('--skip-browser')) {
    const browser = await ensureBrowser();
    if (!('path' in browser)) throw new Error(`Chrome Headless Shell is not available (${browser.type})`);
    process.stdout.write(`Chrome Headless Shell: ${browser.path}\n`);
  }
  // bundle() writes over an existing directory without emptying it, so drop files from earlier builds first.
  rmSync(outDir, { recursive: true, force: true });
  await bundle({
    entryPoint: path.join(root, 'src/video/entry.ts'),
    rootDir: root,
    outDir,
    publicDir: path.join(root, 'public'),
  });
  process.stdout.write(`Video bundle: ${outDir} (${(sizeOf(outDir) / 1e6).toFixed(1)} MB)\n`);
} catch (error) {
  process.stderr.write(`Video bundle build failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
