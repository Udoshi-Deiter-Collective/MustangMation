import { encodeMovie } from '../campaign/encodeMovie';
import { FRAME_SIZE, renderFrame, type FrameMedia, type Picture } from '../video/compositor';
import type { MasterInput, ResolvedLayout } from '../video/props';
import { FPS } from './narrationTimeline';
import { fitRecordedSpeech } from './narrationStretch';
import { frameCount, pictureAt } from './previewPlayback';
import { studioUserHeaders } from './studioRequest';

export interface DraftSource {
  input: MasterInput;
  layout: ResolvedLayout;
  media: FrameMedia;
  captionTiming?: string;
  requiredWording?: string;
  narrationSpeed: number;
  narrationLeadSec: number;
}

function mediaRequest(path: string) {
  // Only request versioned files from the active studio. A login redirect,
  // external URL or account change must not be mistaken for usable media.
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/media/download/'))
    throw new Error('Reload the current production to obtain its saved media.');
  return {
    mode: 'same-origin',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { ...studioUserHeaders(path), 'X-Studio-Request': '1' },
  } as const;
}

export async function narration(source: DraftSource, duration: number, signal: AbortSignal) {
  const path = source.input.assets.audio;
  if (!path) return;
  const response = await fetch(path, { ...mediaRequest(path), signal });
  if (!response.ok) throw new Error('Could not load the current voice take. Check the preview and retry.');
  const rate = 48000;
  const context = new OfflineAudioContext(2, 1, rate);
  const recording = await context.decodeAudioData(await response.arrayBuffer());
  signal.throwIfAborted();
  const channels = Array.from({ length: Math.min(2, recording.numberOfChannels) }, (_, i) =>
    recording.getChannelData(i),
  );
  const fitted = await fitRecordedSpeech(
    channels,
    rate,
    source.narrationLeadSec,
    source.narrationSpeed,
    duration,
    signal,
  );
  const buffer = context.createBuffer(fitted.length, fitted[0].length, rate);
  fitted.forEach((channel, i) => buffer.getChannelData(i).set(channel));
  return buffer;
}

/** Same workspace-bound, abortable range reads for draft film and finished-file inspection. */
export async function studioVideo(path: string, signal: AbortSignal) {
  const { Input, UrlSource, WEBM, MP4, MATROSKA, QTFF } = await import('mediabunny');
  signal.throwIfAborted();
  const stream = new Input({
    formats: [MP4, WEBM, MATROSKA, QTFF],
    source: new UrlSource(new URL(path, location.origin), {
      requestInit: mediaRequest(path),
      maxCacheSize: 16 * 1024 * 1024,
      getRetryDelay: (count) => (count < 1 ? 0.2 : null),
    }),
  });
  const dispose = () => stream.dispose();
  signal.addEventListener('abort', dispose, { once: true });
  const close = () => {
    signal.removeEventListener('abort', dispose);
    dispose();
  };
  return { stream, close };
}

export async function filmFrames(
  source: DraftSource,
  frames: number,
  width: number,
  height: number,
  signal: AbortSignal,
) {
  const { input } = source;
  const path = input.assets.picture,
    picture = input.picture;
  if (!path || !picture) return;
  const { CanvasSink } = await import('mediabunny');
  const { stream, close } = await studioVideo(path, signal);
  try {
    const track = await stream.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw new Error('This browser cannot decode the selected film. Use the server render for this video.');
    const start = Math.max(0, await track.getFirstTimestamp());
    const sink = new CanvasSink(track, { width, height, fit: 'cover', poolSize: 2 });
    const times = Array.from(
      { length: frames },
      (_, frame) =>
        start +
        pictureAt(
          frame / FPS,
          {
            durationSec: input.timeline.durationSec,
            narrationLeadSec: source.narrationLeadSec,
            narrationSpeed: source.narrationSpeed,
            filmSpeed: picture.playbackRate,
          },
          picture.durationSec,
        ),
    );
    const pictures = sink.canvasesAtTimestamps(times);
    return {
      async next(): Promise<Picture> {
        const current = await pictures.next();
        signal.throwIfAborted();
        if (current.done || !current.value)
          throw new Error('A frame of the selected film could not be read. Try the server render.');
        return { source: current.value.canvas, width, height };
      },
      async dispose() {
        try {
          await pictures.return(undefined);
        } finally {
          close();
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** A local 540 × 960 review copy. It has no job, approval, provenance record
 * or file QA and never changes the master. Guides belong to the monitor. */
export async function previewDraft(source: DraftSource, signal: AbortSignal, progress: (percent: number) => void) {
  signal.throwIfAborted();
  const input = { ...source.input, guides: false };
  const frames = frameCount(input.timeline.durationSec);
  const audio = await narration(source, frames / FPS, signal);
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_SIZE.width / 2;
  canvas.height = FRAME_SIZE.height / 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw draft video frames.');
  ctx.scale(0.5, 0.5);
  const film = await filmFrames(source, frames, canvas.width, canvas.height, signal);
  const media: FrameMedia = { ...source.media, film: null };
  try {
    return await encodeMovie({
      canvas,
      audio,
      frames,
      signal,
      progress: (f) => progress(Math.round(f * 99)),
      draw: async (frame) => {
        if (film) media.film = await film.next();
        renderFrame(ctx, { input, layout: source.layout, media, frame, background: 'scene' });
      },
    });
  } finally {
    canvas.width = canvas.height = 1;
    await film?.dispose();
  }
}
