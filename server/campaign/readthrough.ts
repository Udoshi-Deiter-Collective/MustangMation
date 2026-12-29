import { z } from 'zod';
import { synthesizeLocalSpeech } from '../headlessAudio';
import { issue, read } from './repository';

const input = z.object({ text: z.string().trim().min(1).max(2200) }).strict();
const busy = new Set<string>();

/** A rehearsal is never routed to a provider, saved as a take or counted against the asset library. */
export async function localReadthrough(
  user: string,
  body: unknown,
  signal: AbortSignal,
  synthesize = synthesizeLocalSpeech,
) {
  const { text } = read(input, body);
  if (busy.has(user) || busy.size >= 3) issue(429, 'Another preview is running. Try again shortly.');
  signal.throwIfAborted();
  busy.add(user);
  try {
    return await synthesize(text, { signal });
  } catch {
    issue(422, 'The local voice cannot read this script right now. You can still make a storyboard.');
  } finally {
    busy.delete(user);
  }
}
