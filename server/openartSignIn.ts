import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** `openart login` leaves its credential here. OpenArt has no API keys, so this is what "connected" means. */
export function openArtSignedIn(): boolean {
  return existsSync(path.join(os.homedir(), '.openart', 'cli-credentials.json'));
}
