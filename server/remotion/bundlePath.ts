import { existsSync } from 'node:fs';
import path from 'node:path';

export const BUNDLE_MISSING_MESSAGE =
  'The video bundle is missing. Run `npm run build` (or `npx tsx scripts/build-video.ts`) and start the studio again.';

/** Absolute path of the built Remotion bundle. VIDEO_BUNDLE_DIR overrides the location for tests. */
export function bundlePath(): string {
  const dir = path.resolve(process.env.VIDEO_BUNDLE_DIR || path.join(import.meta.dirname, '../../build/video-bundle'));
  if (!existsSync(path.join(dir, 'index.html'))) {
    throw Object.assign(new Error(BUNDLE_MISSING_MESSAGE), { statusCode: 503 });
  }
  return dir;
}
