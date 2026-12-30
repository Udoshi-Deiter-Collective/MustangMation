import type { Stem } from '../utils/openreelBundle';
import { applyEnvelope, levelAt, voiceEnvelope, voiceLevels, type GainPoint, type VoiceLevels } from './mix';
import { clipAudio, clipRange, clipTime } from './clip';
import { mediaUrl, timeline, atTime, type Asset, type Campaign } from './model';
import { fetchFile,type Source } from './client';
import { loadFonts, type Layers } from './paint';
import { sameSound, soundClock, type SoundClock } from './playback';

export class SceneMedia {
  readonly layers: Layers = new Map();
  private readonly owned = new Set<string>();
  private readonly recordings = new Map<string, Blob>();
  private readonly tracks = new Map<string, HTMLAudioElement>();
  private voiceBuffer?: AudioBuffer;
  private levels?: VoiceLevels;
  private ducking?: { key:string; points:GainPoint[] };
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
    const ids = [c.brand.logo, ...c.shots.flatMap(shot => [shot.media,shot.productLayer?.asset]),
      ...(audio ? [c.voice?.id, c.soundtrack?.id] : [])].filter((s): s is string => !!s);
    try {
      await Promise.all([loadFonts(), ...[...new Set(ids)].map(async id => {
        const url = source(id);
        if (!url) return;
        const asset = assets.find(a => a.id === id);
        if (url.startsWith('/api/') && !asset) throw new Error('An asset is missing. Choose another file.');
        let src = url;
        const storeAudio=asset?.mime.startsWith('audio/') || (audio && asset?.mime.startsWith('video/') && c.shots.some(s=>s.media===id && s.clipVolume));
        if (asset && (url.startsWith('/api/') || storeAudio)) {
          const blob = await fetchFile(asset,url,media.signal);
          media.signal.throwIfAborted();
          if (storeAudio) media.recordings.set(id,blob);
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
      if (audio && c.voice && c.duckingDb) {
        const voice=media.recordings.get(c.voice.id);
        if (!voice) throw new Error('Choose a voiceover before lowering background audio.');
        const bytes=await voice.arrayBuffer();
        media.signal.throwIfAborted();
        const buffer=await new OfflineAudioContext(2,1,48000).decodeAudioData(bytes);
        media.signal.throwIfAborted();
        media.voiceBuffer=buffer;
        media.levels=voiceLevels(buffer);
      }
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
    const target = clipTime(shot,el.duration,time-start);
    if (Math.abs(el.currentTime - target) < .001 && !el.seeking) return;
    const wait = this.wait(el, 'seeked');
    el.currentTime = Math.min(target, Math.max(0, el.duration - .001));
    await wait;
  }

  // Optional editor visualization. Reuse the voice already loaded for
  // ducking, otherwise decode locally only on demand. Long source files
  // retain normal playback without allocating another full-length buffer.
  async voiceWaveform(id:string): Promise<VoiceLevels | undefined> {
    if(this.levels) return this.levels;
    const source=this.recordings.get(id);
    if(!source || (this.tracks.get(id)?.duration ?? Infinity)>300) return;
    const bytes=await source.arrayBuffer();
    this.signal.throwIfAborted();
    const buffer=await new OfflineAudioContext(2,1,24000).decodeAudioData(bytes);
    this.signal.throwIfAborted();
    return voiceLevels(buffer);
  }

  private gainLane(c:Campaign) {
    const key = JSON.stringify([c.voice,c.duration,c.duckingDb]);
    if(this.ducking?.key !== key) {
      this.ducking={ key, points:voiceEnvelope(this.levels,c.voice,c.duration,c.duckingDb) };
    }
    return this.ducking.points;
  }

  sync(c: Campaign, time: number, playing: boolean, previous: SoundClock | null) {
    const background = levelAt(this.gainLane(c), time);
    const clockFor = (track: Campaign['voice']) =>
      track && track.volume > 0 ? soundClock(track, this.tracks.get(track.id), time) : null;
    const clock = playing ? clockFor(c.voice) ?? clockFor(c.soundtrack) : null;
    const { shot, start } = atTime(c, time);
    for (const [id, element] of this.layers) {
      if (!(element instanceof HTMLVideoElement)) continue;
      if (id !== shot.media) { element.pause(); continue; }
      element.muted=!shot.clipVolume;
      element.volume=(shot.clipVolume ?? 0) * background;
      const target = clipTime(shot,element.duration,time-start);
      if (Math.abs(element.currentTime - target) > (playing ? .13 : .003)) element.currentTime = target;
      if (playing && element.paused) void element.play().catch(() => {});
      if (!playing) element.pause();
    }
    for (const [id, el] of this.tracks) {
      const track = c.voice?.id === id ? c.voice : c.soundtrack;
      if (!track) { el.pause(); continue; }
      const fade = track.loop ? .4 : .05;
      const endGain = Math.min(1,Math.max(0,(c.duration-time)/fade));
      el.volume = track.volume * endGain * (track===c.voice ? 1 : background);
      const rate = track.rate ?? 1;
      if (el.playbackRate !== rate) { el.preservesPitch = false; el.playbackRate = rate; }
      const seconds = time * rate + track.start;
      const target = track.loop ? seconds % el.duration : seconds;
      if (target >= el.duration) { el.pause(); continue; }
      // Repaint at the lead recording's own time. Repeated seeks here can
      // otherwise interrupt speech while resizing or switching placements.
      if (clock?.player === el && sameSound(previous, clock) && (!el.paused || el.ended)) continue;
      if (!playing) el.pause();
      const tolerance = playing && !el.paused && clock?.player !== el ? .13 : .001;
      if (Math.abs(el.currentTime - target) > tolerance) el.currentTime = target;
      if (playing && el.paused) void el.play().catch(() => {});
    }
    return clock;
  }

  /** A stem runs through the same trim, gain, ducking and fade path as the final mix.
   * Background stems keep the speech envelope even when voice is routed separately. */
  async mix(c: Campaign, stem?: Stem) {
    const clips =!stem || stem==='clip-audio' ? timeline(c).filter(item=>item.shot.clipVolume) : [];
    const tracks = [!stem || stem==='narration' ? c.voice : null, !stem || stem==='soundtrack' ? c.soundtrack : null];
    if (!tracks.some(Boolean) && !clips.length) return undefined;
    if (c.voice && c.soundtrack?.id === c.voice.id) throw new Error('Use separate files for voice and soundtrack.');
    const ctx = new OfflineAudioContext(2, 48000 * c.duration, 48000);
    const bed=ctx.createGain();
    applyEnvelope(bed.gain,this.gainLane(c));
    bed.connect(ctx.destination);
    for (const {shot,index,start,end,length} of clips) {
      const source=this.recordings.get(shot.media);
      const layer=this.layers.get(shot.media);
      if (!source || !(layer instanceof HTMLVideoElement)) throw new Error('Scene '+(index+1)+' needs a clip with audio.');
      this.signal.throwIfAborted();
      const player=ctx.createBufferSource();
      const range=clipRange(shot,layer.duration);
      player.buffer=await clipAudio(source,ctx,range,length,this.signal);
      player.loop=length>range.length;
      const gain=ctx.createGain();
      const fade=Math.min(.012,length/4);
      gain.gain.setValueAtTime(0,start);
      gain.gain.linearRampToValueAtTime(shot.clipVolume!,start+fade);
      gain.gain.setValueAtTime(shot.clipVolume!,end-fade);
      gain.gain.linearRampToValueAtTime(0,end);
      player.connect(gain).connect(bed);
      player.start(start);
      player.stop(end);
    }
    for (const track of tracks) {
      if (!track) continue;
      const node = this.recordings.get(track.id);
      if (!node) throw new Error('An audio track is missing.');
      this.signal.throwIfAborted();
      const buffer = track===c.voice && this.voiceBuffer
        ? this.voiceBuffer : await ctx.decodeAudioData(await node.arrayBuffer());
      this.signal.throwIfAborted();
      if (track.start >= buffer.duration) throw new Error('The audio start is beyond the end of the recording.');
      const player = ctx.createBufferSource();
      player.buffer = buffer;
      player.playbackRate.value = track.rate ?? 1;
      player.loop = track.loop;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(track.volume, 0);
      gain.gain.setValueAtTime(track.volume, c.duration - (track.loop ? .4 : .05));
      gain.gain.linearRampToValueAtTime(0, c.duration);
      player.connect(gain).connect(track===c.voice ? ctx.destination : bed);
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
    this.voiceBuffer=undefined;
    this.levels=undefined;
    this.ducking=undefined;
  }
}
