import { finishVideo } from '../campaign/client';
import { FORMATS } from '../campaign/model';

/** This attempt failed before the optimized copy could reach File QA. */
export class InterruptedOptimization extends Error {
  constructor(cause: unknown) {
    super('The optimized copy didn’t arrive. Your file and settings are still selected. Check your connection and try again.', { cause });
  }
}

export function canFinishEdit(file: Pick<File, 'size' | 'name'>) {
  return /\.(mp4|webm)$/i.test(file.name) && file.size > 0 && file.size <= 192 * 1024 * 1024;
}

/** The campaign finishing path keeps the input placement. Only offer it for
 * a finished portrait edit with a single mix, as the upload target is 9:16.
 * The server still verifies the source, encodes and measures the actual file. */
export function editIssue(width: number, height: number, duration: number, videoCount: number, audioCount: number) {
  if (width !== FORMATS.story.w || height !== FORMATS.story.h)
    return 'Optimization needs a 1080 × 1920 edit. Use Normalize to fit another size.';
  if (!Number.isFinite(duration) || duration < 1 || duration > 90)
    return 'Choose an edit up to 90 seconds for optimization.';
  if (videoCount !== 1 || audioCount !== 1)
    return 'Optimize a video with one picture and one mixed audio track. Check your editor’s export settings.';
  return '';
}

export async function finishEdit(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!canFinishEdit(file)) throw new Error('Optimize an MP4 or WebM up to 192 MiB.');
  const { Input, BlobSource, MP4, WEBM } = await import('mediabunny');
  signal.throwIfAborted();
  const source = new Input({ source: new BlobSource(file), formats: [MP4, WEBM] });
  const close = () => source.dispose();
  signal.addEventListener('abort', close, { once: true });
  try {
    const [video, audio, duration] = await Promise.all([
      source.getVideoTracks(),
      source.getAudioTracks(),
      source.computeDuration(),
    ]);
    const [w, h] = video[0] ? await Promise.all([video[0].getDisplayWidth(), video[0].getDisplayHeight()]) : [0, 0];
    const issue = editIssue(w, h, duration, video.length, audio.length);
    if (issue) throw new Error(issue);
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
  signal.throwIfAborted();
  const mime = /\.webm$/i.test(file.name) ? 'video/webm' : 'video/mp4';
  // No campaign binding or approval is inherited by an external edit.
  const mp4 = await finishVideo(file.slice(0, file.size, mime), signal).catch((error: unknown) => {
    // Fetch can fail before the response or while reading its body. Preserve
    // explicit cancellation and the server's own format and size diagnostics.
    signal.throwIfAborted();
    if (error instanceof TypeError || (error instanceof DOMException && ['NetworkError', 'AbortError'].includes(error.name)))
      throw new InterruptedOptimization(error);
    throw error;
  });
  signal.throwIfAborted();
  return new File([mp4], file.name.replace(/\.(mp4|webm)$/i, '').slice(0, 120) + '-optimized.mp4', {
    type: 'video/mp4',
  });
}
