import { mediaUrl, atTime, type Asset, type Campaign } from './model';
import { fetchFile,type Source } from './client';
import { loadFonts, type Layers } from './paint';

export class SceneMedia {
  readonly layers: Layers = new Map();
  private readonly owned = new Set<string>();
  private readonly recordings = new Map<string, Blob>();
  private readonly tracks = new Map<string, HTMLAudioElement>();
  private readonly signal: AbortSignal;
  private controller = new AbortController();
  private unbind?: () => void;
  private constructor() { this.signal = this.controller.signal; }

  static async load(c: Campaign, assets: Asset[], source: Source = mediaUrl, audio = false, signal?: AbortSignal) {
    const media = new SceneMedia();
    if (signal?.aborted) signal.throwIfAborted();
    if (signal) {
      const onAbort = () => media.dispose();
      signal.addEventListener('abort', onAbort, { once:true });
      media.unbind = () => signal.removeEventListener('abort',onAbort);
    }
    const ids = [c.brand.logo, ...c.shots.map(shot => shot.media),
      ...(audio ? [c.voice?.id, c.soundtrack?.id] : [])].filter((s): s is string => !!s);
    try {
      await Promise.all([loadFonts(), ...[...new Set(ids)].map(async id => {
        const url = source(id);
        if (!url) return;
        const asset = assets.find(a => a.id === id);
        if (url.startsWith('/api/') && !asset) throw new Error('An asset is missing. Choose another file.');
        let src = url;
        if (asset && (url.startsWith('/api/') || asset.mime.startsWith('audio/'))) {
          const blob = await fetchFile(asset,url,media.signal);
          media.signal.throwIfAborted();
          if (asset.mime.startsWith('audio/')) media.recordings.set(id,blob);
          if (url.startsWith('/api/')) {
            src = URL.createObjectURL(blob);
            media.owned.add(src);
          }
        }
        if (asset?.mime.startsWith('video/') || asset?.mime.startsWith('audio/')) {
          const isVideo = asset.mime.startsWith('video/');
          const item = document.createElement(isVideo ? 'video' : 'audio');
          if (item instanceof HTMLVideoElement) {
            item.muted = true;
            item.playsInline = true;
            media.layers.set(id, item);
          } else media.tracks.set(id, item);
          item.preload = 'auto';
          const ready = media.wait(item, 'loadeddata');
          item.src = src;
          await ready;
          if (!Number.isFinite(item.duration) || item.duration <= 0) throw new Error('Use a file with a known duration.');
        } else {
          const img = new Image();
          img.src = src;
          await img.decode().catch(() => { throw new Error('This image cannot be decoded. Choose a different file.'); });
          media.signal.throwIfAborted();
          media.layers.set(id, img);
        }
      })]);
      return media;
    } catch (e) {
      media.dispose();
      throw e;
    }
  }

  private wait(el: HTMLMediaElement, event: string) {
    return new Promise<void>((resolve, reject) => {
      const end = (error?: Error) => {
        clearTimeout(timeout);
        el.removeEventListener('error', fail);
        el.removeEventListener(event, ok);
        this.signal.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve();
      };
      const ok = () => end();
      const fail = () => end(new Error('This clip cannot be decoded. Try an H.264 MP4, a WebM, or a WAV recording.'));
      const cancel = () => end(new DOMException('Cancelled', 'AbortError'));
      const timeout = setTimeout(fail, 22000);
      this.signal.addEventListener('abort', cancel, { once:true });
      el.addEventListener(event, ok);
      el.addEventListener('error', fail);
    });
  }

  async seek(c: Campaign, time: number) {
    this.signal.throwIfAborted();
    const { shot, start } = atTime(c, time);
    const el = this.layers.get(shot.media);
    if (!(el instanceof HTMLVideoElement)) return;
    const target = (shot.start + time - start) % el.duration;
    if (Math.abs(el.currentTime - target) < .001 && !el.seeking) return;
    const wait = this.wait(el, 'seeked');
    el.currentTime = Math.min(target, Math.max(0, el.duration - .001));
    await wait;
  }

  sync(c: Campaign, time: number, playing: boolean) {
    const { shot, start } = atTime(c, time);
    for (const [id, element] of this.layers) {
      if (!(element instanceof HTMLVideoElement)) continue;
      if (id !== shot.media) { element.pause(); continue; }
      const target = (shot.start + time - start) % element.duration;
      if (Math.abs(element.currentTime - target) > (playing ? .13 : .003)) element.currentTime = target;
      if (playing && element.paused) void element.play().catch(() => {});
      if (!playing) element.pause();
    }
    for (const [id, el] of this.tracks) {
      const track = c.voice?.id === id ? c.voice : c.soundtrack;
      if (!track || !playing) { el.pause(); continue; }
      el.volume = track.volume;
      const rate = track.rate ?? 1;
      if (el.playbackRate !== rate) { el.preservesPitch = false; el.playbackRate = rate; }
      const seconds = time * rate + track.start;
      const target = track.loop ? seconds % el.duration : seconds;
      if (target >= el.duration) { el.pause(); continue; }
      if (Math.abs(el.currentTime - target) > .13) el.currentTime = target;
      if (el.paused) void el.play().catch(() => {});
    }
  }

  async mix(c: Campaign) {
    if (!this.tracks.size) return undefined;
    if (c.voice && c.soundtrack?.id === c.voice.id) throw new Error('Use separate files for voice and soundtrack.');
    const ctx = new OfflineAudioContext(2, 48000 * c.duration, 48000);
    for (const track of [c.voice, c.soundtrack]) {
      if (!track) continue;
      const node = this.recordings.get(track.id);
      if (!node) throw new Error('An audio track is missing.');
      this.signal.throwIfAborted();
      const bytes = await node.arrayBuffer();
      const buffer = await ctx.decodeAudioData(bytes);
      if (track.start >= buffer.duration) throw new Error('The audio start is beyond the end of the recording.');
      const player = ctx.createBufferSource();
      player.buffer = buffer;
      player.playbackRate.value = track.rate ?? 1;
      player.loop = track.loop;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(track.volume, 0);
      gain.gain.setValueAtTime(track.volume, c.duration - (track.loop ? .4 : .05));
      gain.gain.linearRampToValueAtTime(0, c.duration);
      player.connect(gain).connect(ctx.destination);
      player.start(0, track.start);
    }
    return ctx.startRendering();
  }

  dispose() {
    this.unbind?.();
    this.controller.abort();
    for (const item of [...this.layers.values(), ...this.tracks.values()]) {
      if (item instanceof HTMLMediaElement) {
        item.pause();
        item.removeAttribute('src');
        item.load();
      }
    }
    this.owned.forEach(url => URL.revokeObjectURL(url));
    this.owned.clear();
    this.layers.clear();
    this.tracks.clear();
    this.recordings.clear();
  }
}
