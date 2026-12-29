import { FPS } from './narrationTimeline';
import { BRAND_FONT_FILES, BRAND_LOGO_FILE } from '../video/brand';
import type { FrameMedia, Picture } from '../video/compositor';
import type { MasterInput } from '../video/props';

export type PreviewTiming = {
  narrationLeadSec: number;
  narrationSpeed: number;
  durationSec: number;
  filmSpeed: number;
};
export const frameCount = (durationSec: number) => Math.max(1, Math.round(durationSec * FPS));
export const frameAt = (seconds: number, durationSec: number) =>
  Math.min(frameCount(durationSec) - 1, Math.max(0, Math.floor(seconds * FPS + 1e-7)));
export const soundAt = (seconds: number, timing: PreviewTiming) =>
  timing.narrationLeadSec + seconds * timing.narrationSpeed;
export const pictureAt = (seconds: number, timing: PreviewTiming, filmDuration: number) =>
  Math.min(Math.max(0, filmDuration - 0.001), seconds * timing.filmSpeed);

/** The playhead follows the take, including pauses for buffering. A planned board and
 * any tail beyond the spoken take advance from the monotonic clock instead. */
export function playhead(
  previous: number,
  elapsed: number,
  timing: PreviewTiming,
  audio: Pick<HTMLMediaElement, 'currentTime' | 'duration' | 'ended' | 'seeking'> | null,
) {
  if (audio?.seeking) return previous;
  if (audio && !audio.ended && soundAt(previous, timing) < audio.duration) {
    return Math.max(0, (audio.currentTime - timing.narrationLeadSec) / timing.narrationSpeed);
  }
  return previous + Math.max(0, elapsed);
}

async function fonts() {
  const loaded: Record<string, boolean> = {};
  await Promise.all(
    BRAND_FONT_FILES.map(async ({ family, weight }) => {
      const matches = await document.fonts.load(`${weight} 48px "${family}"`).catch(() => []);
      // fonts.check alone also reports success when a family isn't registered.
      loaded[family] =
        (loaded[family] ?? true) &&
        matches.some((face) => face.status === 'loaded' && face.family.replace(/^["']|["']$/g, '') === family);
    }),
  );
  await document.fonts.ready;
  return loaded;
}

function image(url: string, name: string, signal: AbortSignal): Promise<Picture> {
  const img = new Image();
  const abort = () => img.removeAttribute('src');
  signal.addEventListener('abort', abort, { once: true });
  img.src = url;
  return img
    .decode()
    .then(() => {
      signal.throwIfAborted();
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('No image data');
      return { source: img, width: img.naturalWidth, height: img.naturalHeight };
    })
    .catch(() => {
      signal.throwIfAborted();
      throw new Error(`Could not load ${name}. Check the image and try again.`);
    })
    .finally(() => signal.removeEventListener('abort', abort));
}

function decode(el: HTMLMediaElement, url: string, name: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = (problem?: Error) => {
      clearTimeout(timer);
      el.removeEventListener('loadeddata', ready);
      el.removeEventListener('error', failure);
      signal.removeEventListener('abort', abort);
      if (problem) reject(problem);
      else resolve();
    };
    const failure = () => done(new Error(`The ${name} could not be played. Check the file or try again.`));
    const ready = () => (Number.isFinite(el.duration) && el.duration > 0 ? done() : failure());
    const abort = () => done(new DOMException('Cancelled', 'AbortError'));
    const timer = window.setTimeout(failure, 30000);
    signal.addEventListener('abort', abort, { once: true });
    el.addEventListener('loadeddata', ready);
    el.addEventListener('error', failure);
    el.preload = 'auto';
    el.src = url;
  });
}

export async function preparePreview(
  input: MasterInput,
  audio: HTMLAudioElement | null,
  film: HTMLVideoElement | null,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const panels = new Map<number, Picture>();
  const images = new Map<string, Promise<Picture>>();
  const illustrated = input.scenes.map(async ({ panelUrl, sceneNumber }) => {
    if (!panelUrl || input.picture) return;
    const pending = images.get(panelUrl) ?? image(panelUrl, 'the illustration for scene ' + sceneNumber, signal);
    images.set(panelUrl, pending);
    panels.set(sceneNumber, await pending);
  });
  const [loaded, logo] = await Promise.all([
    fonts(),
    input.includeBrandMark ? image('/' + BRAND_LOGO_FILE, 'the Verio emblem', signal) : null,
    Promise.all(illustrated),
    audio && input.assets.audio && decode(audio, input.assets.audio, 'narration', signal),
    film && input.assets.picture && decode(film, input.assets.picture, 'film', signal),
  ]);
  signal.throwIfAborted();
  if (film && (!film.videoWidth || !film.videoHeight)) throw new Error('This file has no film picture.');
  const media: FrameMedia = {
    panels,
    logo,
    film: film ? { source: film, width: film.videoWidth, height: film.videoHeight } : null,
  };
  return { media, fonts: loaded };
}

/** One transport for sound, picture and canvas. A seek repositions both media
 * elements immediately. A film redraws only when its requested picture is ready. */
export class PreviewPlayback {
  private playing = false;
  private raf = 0;
  private lastTick = 0;
  private seconds = 0;
  private drawn = -1;
  private generation = 0;
  private disposed = false;
  private seekTimer = 0;

  constructor(
    readonly timing: PreviewTiming,
    private readonly audio: HTMLAudioElement | null,
    private readonly film: HTMLVideoElement | null,
    private readonly draw: (frame: number) => void,
    private readonly update: (playing: boolean, frame: number, seeking: boolean) => void,
    private readonly failed: (problem: string) => void,
  ) {
    if (audio) {
      if (timing.narrationLeadSec >= audio.duration)
        throw new Error('The voiceover starts beyond the end of the take. Check its timings.');
      audio.playbackRate = timing.narrationSpeed;
      audio.preservesPitch = true;
    }
    if (film) {
      film.muted = true;
      film.playbackRate = timing.filmSpeed;
      film.addEventListener('seeked', this.onSeeked);
    }
    audio?.addEventListener('error', this.onError);
    film?.addEventListener('error', this.onError);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (document.hidden) this.pause();
  };
  private onError = () => this.stopWithError('Playback stopped. Check the media and try again.');
  private stopWithError(reason: string) {
    if (this.disposed) return;
    this.pause();
    this.failed(reason);
  }
  private onSeeked = () => {
    if (this.film?.seeking) return;
    clearTimeout(this.seekTimer);
    this.repaint(true);
  };
  private alignFilm(force: boolean) {
    const film = this.film;
    if (!film) return;
    const target = pictureAt(this.seconds, this.timing, film.duration);
    if (!force && film.seeking) return;
    const delta = Math.abs(film.currentTime - target);
    if (delta > (force ? 0.001 : Math.max(0.065, (this.timing.filmSpeed * 2) / FPS))) {
      clearTimeout(this.seekTimer);
      this.seekTimer = window.setTimeout(
        () => this.stopWithError('The selected film frame did not load. Try again.'),
        15000,
      );
      film.currentTime = target;
    }
  }
  repaint(force = true) {
    if (this.disposed) return;
    const frame = frameAt(this.seconds, this.timing.durationSec);
    if (this.film?.seeking) {
      this.update(this.playing, frame, true);
      return;
    }
    if (!force && frame === this.drawn) return;
    try {
      this.draw(frame);
      this.drawn = frame;
      this.update(this.playing, frame, false);
    } catch (error) {
      this.stopWithError(error instanceof Error ? error.message : 'Could not draw this frame.');
    }
  }
  private tick = (now: number) => {
    if (!this.playing || this.disposed) return;
    this.seconds = playhead(this.seconds, (now - this.lastTick) / 1000, this.timing, this.audio);
    this.lastTick = now;
    if (this.seconds >= this.timing.durationSec) {
      this.pause();
      this.seek(frameCount(this.timing.durationSec) - 1);
      return;
    }
    this.alignFilm(false);
    this.repaint(false);
    if (this.playing) this.raf = requestAnimationFrame(this.tick);
  };
  private startMedia() {
    const generation = ++this.generation;
    const reject = () => {
      if (this.playing && this.generation === generation)
        this.stopWithError('The browser could not start playback. Check your sound settings and try again.');
    };
    if (this.audio) {
      if (soundAt(this.seconds, this.timing) >= this.audio.duration) this.audio.pause();
      else if (this.audio.paused) void this.audio.play().catch(reject);
    }
    if (this.film && this.film.paused) void this.film.play().catch(reject);
  }
  seek(frame: number) {
    this.seconds = Math.max(0, Math.min(frameCount(this.timing.durationSec) - 1, Math.round(frame))) / FPS;
    this.lastTick = performance.now();
    if (this.audio) this.audio.currentTime = Math.min(this.audio.duration, soundAt(this.seconds, this.timing));
    this.alignFilm(true);
    if (this.playing) this.startMedia();
    this.repaint();
  }
  pause() {
    this.playing = false;
    this.generation++;
    cancelAnimationFrame(this.raf);
    this.audio?.pause();
    this.film?.pause();
    if (!this.disposed) this.update(false, frameAt(this.seconds, this.timing.durationSec), Boolean(this.film?.seeking));
  }
  toggle() {
    if (this.playing) {
      this.pause();
      // Settle on a whole frame for inspection.
      this.seek(frameAt(this.seconds, this.timing.durationSec));
      return;
    }
    if (frameAt(this.seconds, this.timing.durationSec) === frameCount(this.timing.durationSec) - 1) this.seek(0);
    this.playing = true;
    this.lastTick = performance.now();
    this.startMedia();
    this.update(true, frameAt(this.seconds, this.timing.durationSec), Boolean(this.film?.seeking));
    this.raf = requestAnimationFrame(this.tick);
  }
  dispose() {
    this.disposed = true;
    this.pause();
    clearTimeout(this.seekTimer);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.film?.removeEventListener('seeked', this.onSeeked);
    this.audio?.removeEventListener('error', this.onError);
    this.film?.removeEventListener('error', this.onError);
  }
}
