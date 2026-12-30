import type { VoiceLevels } from './mix';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, Pause, Play, RotateCcw } from 'lucide-react';
import { type Asset, type Campaign, type Format, FORMATS, atTime } from './model';
import { ErrorLine, IconButton, Spinner, timeLabel, useInView } from './common';
import { useCreative } from './studio';
import { paint } from './paint';
import { SceneMedia } from './media';
import { advancePlayback, type SoundClock } from './playback';
import { messageOf, type Source } from './client';

export function usePlayback(c: Campaign) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const current = useRef(time);
  const sound = useRef<SoundClock | null>(null);
  current.current = time;
  const seek = (t: number) => {
    setPlaying(false);
    setTime(Math.max(0, Math.min(c.duration, t)));
  };
  const toggle = () => {
    if (time >= c.duration) setTime(0);
    setPlaying(p => !p);
  };
  useEffect(() => {
    if (c.kind === 'still') { setTime(0); setPlaying(false); return; }
    if (current.current > c.duration) setTime(c.duration);
    if (!playing) return;
    let last = performance.now();
    let position = current.current;
    let frame = 0;
    const tick = () => {
      const now = performance.now();
      position = advancePlayback(position, (now - last) / 1000, sound.current);
      last = now;
      setTime(Math.min(position, c.duration));
      if (position >= c.duration) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    };
    const pause = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener('visibilitychange', pause);
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', pause); };
  }, [c.duration, c.kind, playing]);
  return { time, playing, seek, toggle, pause: () => setPlaying(false), sound };
}
export type Playback = ReturnType<typeof usePlayback>;

export function PlayerBar({ clock, duration, scrubber }: { clock: Playback; duration: number; scrubber?: ReactNode }) {
  const { time, playing, seek, toggle } = clock;
  return <div className="vc-playback">
    <IconButton icon={playing ? Pause : time >= duration ? RotateCcw : Play} label={playing ? 'Pause preview' : 'Play preview'} onClick={toggle}/>
    {!scrubber && <span>{timeLabel(time)}</span>}
    {scrubber ?? <input type="range" min="0" step=".01" max={duration} aria-label="Preview position" value={time} onChange={e => seek(Number(e.target.value))}/>}
    <span>{timeLabel(duration)}</span>
  </div>;
}

interface PreviewProps {
  campaign: Campaign; guide?: boolean; clock?: Playback; source?: Source; assets?: Asset[];
  onVoiceLevels?: (levels?: VoiceLevels) => void;
  onClipDurations?: (durations:Record<string,number>)=>void;
  frame?:number;clean?:boolean;resolution?: number; quiet?: boolean; thumbnail?: boolean; onIssues?: (issues: string[]) => void;
}

export function Preview(props: PreviewProps) {
  return usePreviewCanvases(props).primary;
}

/** Keep one set of decoded media and one audio mix when the editor expands
 * or shows a second placement. Only the layout is specific to each canvas. */
export function usePreviewCanvases({
  campaign: c, guide, clock, source, assets, frame, clean, resolution = 1080, quiet, thumbnail,
  onIssues, onClipDurations, onVoiceLevels,
}: PreviewProps, compare?: Format) {
  const { library, client } = useCreative();
  const ref = useRef<HTMLCanvasElement>(null);
  const other = useRef<HTMLCanvasElement>(null);
  const [media, setMedia] = useState<SceneMedia>();
  const [error, setError] = useState('');
  const [issue, setIssue] = useState('');
  const [comparisonIssue, setComparisonIssue] = useState('');
  const playing = !!clock?.playing;
  const sound = clock?.sound;
  const time = frame??clock?.time??0;
  const audio = !!clock && c.kind !== 'still';
  const src = source ?? client.source;
  const pool = assets ?? library.assets;
  const ids = [c.brand.logo, ...c.shots.flatMap(s => [s.media,s.productLayer?.asset]), audio && c.voice?.id, audio && c.soundtrack?.id];
  const key = (audio && c.voice && c.duckingDb ? 'duck:' : '') + ids.map(id => id + ':' + (pool.find(a => a.id === id)?.mime || '')).join(',');
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setMedia(undefined);
    void SceneMedia.load(c, pool, src, audio, controller.signal).then(layers => {
      if (!controller.signal.aborted) setMedia(layers);
    }).catch(e => { if (!controller.signal.aborted) setError(messageOf(e)); });
    return () => controller.abort();
    // Assets are immutable. Reload only when the referenced IDs, source or types change.
  }, [key, src, audio]);
  useEffect(()=>{
    if (!onClipDurations || !media) return;
    const durations:Record<string,number>={};
    for (const [id,layer] of media.layers) if(layer instanceof HTMLVideoElement) durations[id]=layer.duration;
    onClipDurations(durations);
  },[media,onClipDurations]);
  useEffect(()=>{
    if (!onVoiceLevels) return;
    onVoiceLevels(undefined);
    if (!media || !c.voice) return;
    let alive = true;
    void media.voiceWaveform(c.voice.id).then(levels => {
      if (alive) onVoiceLevels(levels);
    }).catch(()=>{ /* The timing strip and audio preview still work without a waveform. */ });
    return () => { alive = false; };
  },[media,c.voice?.id,onVoiceLevels]);
  useLayoutEffect(() => () => { if (sound) sound.current = null; }, [media, sound]);
  useLayoutEffect(() => {
    if (!media || !ref.current) return;
    const ctx = ref.current.getContext('2d');
    const second = compare && other.current?.getContext('2d');
    if (!ctx || (compare && !second)) { setError('Canvas is unavailable in this browser.'); return; }
    const { shot, start } = atTime(c, time);
    const options = { guide, clean, hold: !playing && (!clock || time - start < .015) };
    const render = () => {
      setIssue(paint(ctx, c, media.layers, time, options).join(' '));
      if (second && compare) {
        setComparisonIssue(paint(second, { ...c, format: compare }, media.layers, time, options).join(' '));
      }
    };
    const video = media.layers.get(shot.media);
    if (!playing && video instanceof HTMLVideoElement) video.addEventListener('seeked', render);
    const driver = media.sync(c, time, playing, sound?.current ?? null);
    if (sound) sound.current = driver;
    render();
    return () => { if (video instanceof HTMLVideoElement) video.removeEventListener('seeked', render); };
  }, [media, c, guide, clean, time, playing, resolution, compare, sound]);
  const combined = error || issue;
  useEffect(() => { onIssues?.(combined ? [combined] : []); }, [combined, onIssues]);
  function surface(format: Format, target: typeof ref, warning: string) {
    const { name, w, h } = FORMATS[format];
    const scale = Math.min(1, resolution / Math.max(w, h));
    const label = c.alt || c.title;
    return <div className={'vc-preview' + (thumbnail ? ' vc-thumbnail' : '')} style={{ aspectRatio: w / h }}>
      <canvas aria-label={compare ? name + ' · ' + label : label} role="img"
        width={Math.round(w * scale)} height={Math.round(h * scale)} ref={target}/>
      {!media && <div className="vc-loading">{error ? <CircleAlert size={22}/> : <Spinner/>}</div>}
      {!quiet && <ErrorLine text={warning}/>}
    </div>;
  }
  return {
    primary: surface(c.format, ref, combined),
    secondary: compare && surface(compare, other, error || comparisonIssue),
  };
}

export function Thumbnail({ campaign,frame,clean,onIssues }: { campaign: Campaign;frame?:number;clean?:boolean;onIssues?:(issues:string[])=>void }) {
  const { ref, visible } = useInView<HTMLDivElement>();
  return <div className="vc-proof" ref={ref} aria-hidden="true">
    {visible && <Preview campaign={campaign} frame={frame} clean={clean} onIssues={onIssues} thumbnail quiet resolution={500}/>}
  </div>;
}
