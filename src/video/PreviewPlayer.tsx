/** Desktop monitor for the same measured frames the server encodes. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Download, StepBack, StepForward } from 'lucide-react';
import { PreviewDownload } from '../components/PreviewDownload';
import { FPS } from '../utils/narrationTimeline';
import { frameCount, preparePreview, PreviewPlayback } from '../utils/previewPlayback';
import { FRAME_SIZE, measureLayout, renderFrame } from './compositor';
import type { MasterInput, ResolvedLayout } from './props';

type Props = { captionTiming?:string; requiredWording?:string; input: MasterInput; narrationSpeed: number; narrationLeadSec: number; label: string };
type Prepared = Awaited<ReturnType<typeof preparePreview>>;
const FRAME: CSSProperties = {
  // Keep the controls full width as the picture shrinks for short desktops.
  justifySelf: 'center',
  width: 'min(100%, clamp(154px, calc((100dvh - 496px) * 9 / 16), 300px))',
  aspectRatio: '9 / 16',
  overflow: 'hidden',
  borderRadius: 'var(--radius-xl)',
  backgroundColor: '#0E1117',
  display: 'grid',
  placeItems: 'center',
  position: 'relative',
};
const NOTE: CSSProperties = { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--color-on-surface-variant)' };
const BUTTON: CSSProperties = {
  minWidth: 64,
  minHeight: 36,
  padding: '4px 10px',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--color-outline)',
  backgroundColor: 'transparent',
  color: 'var(--color-on-surface)',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
};
const icon = { ...BUTTON, minWidth: 36, padding: '4px 8px', display: 'inline-grid', placeItems: 'center' };

function releaseMedia(el: HTMLMediaElement | null) {
  if (!el) return;
  el.pause();
  el.removeAttribute('src');
  el.load();
}

// WebKit can clear mute when opening its output device. Silence the track
// before play(), then restore its level on pause. Some desktop audio systems
// use that last level as the starting volume of the next video.
function useMuteGuard(ref: RefObject<HTMLMediaElement | null>, muted: boolean, playing: boolean) {
  const level = useRef<number | null>(null);
  const silence = useCallback(() => {
    const media = ref.current;
    if (!media || !muted) return;
    level.current ??= media.volume;
    if (media.volume !== 0) media.volume = 0;
    if (!media.muted) media.muted = true;
  }, [ref, muted]);
  useLayoutEffect(() => {
    const media = ref.current;
    if (!media || !muted || !playing) return;
    silence();
    media.addEventListener('volumechange', silence);
    return () => {
      media.removeEventListener('volumechange', silence);
      if (level.current !== null) media.volume = level.current;
      level.current = null;
    };
  }, [ref, muted, playing, silence]);
  return silence;
}

/** A guide, text or camera edit keeps the current frame. A new source or timebase
 * gets a fresh transport, so a pending decode cannot revive the previous take. */
export function PreviewPlayer(props: Props) {
  const { input, narrationSpeed, narrationLeadSec } = props;
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([
    attempt,
    input.assets,
    input.picture,
    input.includeBrandMark,
    input.scenes.map((s) => [s.sceneNumber, s.panelUrl]),
    input.timeline.durationSec,
    narrationSpeed,
    narrationLeadSec,
  ]);
  return <CanvasPreview key={key} {...props} retry={() => setAttempt((n) => n + 1)} />;
}

function CanvasPreview({ input, narrationSpeed, narrationLeadSec, label, retry, captionTiming, requiredWording }: Props & { retry: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const film = useRef<HTMLVideoElement>(null);
  const session = useRef<PreviewPlayback | null>(null);
  const [initial] = useState(input);
  const model = useRef<{ input: MasterInput; layout: ResolvedLayout } | null>(null);
  const [ready, setReady] = useState<Prepared>();
  const [problem, setProblem] = useState('');
  const [muted, setMuted] = useState(false);
  const unmuteOnResume = useRef(false);
  const [{ frame, playing, seeking }, setPosition] = useState({ frame: 0, playing: false, seeking: false });
  const total = initial.timeline.durationSec;
  const frames = frameCount(total);
  const seconds = frame / FPS;

  const silenceFilm = useMuteGuard(film, true, playing);
  const silenceNarration = useMuteGuard(audio, muted, playing);

  useEffect(() => {
    const control = new AbortController();
    const sound = audio.current,
      movie = film.current;
    void preparePreview(initial, sound, movie, control.signal)
      .then((loaded) => {
        if (!control.signal.aborted) setReady(loaded);
      })
      .catch((error: unknown) => {
        if (!control.signal.aborted)
          setProblem(error instanceof Error ? error.message : 'The preview could not be prepared.');
      });
    return () => {
      control.abort();
      releaseMedia(sound);
      releaseMedia(movie);
    };
  }, [initial]);

  const [layout, setLayout] = useState<ResolvedLayout>();
  useLayoutEffect(() => {
    if (!ready) return;
    const context = canvas.current?.getContext('2d');
    if (!context) {
      setProblem('This browser could not open the preview canvas.');
      return;
    }
    try {
      const measured = measureLayout(context, input, ready.fonts);
      model.current = { input, layout: measured };
      setLayout(measured);
      session.current?.repaint();
    } catch (error) {
      session.current?.pause();
      setProblem(error instanceof Error ? error.message : 'The storyboard could not be measured.');
    }
  }, [input, ready]);

  useLayoutEffect(() => {
    if (!ready || !model.current || problem) return;
    const surface = canvas.current!;
    const context = surface.getContext('2d')!;
    const draw = (next: number) => {
      const current = model.current!;
      renderFrame(context, { ...current, media: ready.media, frame: next, background: 'scene' });
      surface.dataset.frame = String(next);
    };
    try {
      const playback = new PreviewPlayback(
        { durationSec: total, narrationSpeed, narrationLeadSec, filmSpeed: initial.picture?.playbackRate ?? 1 },
        audio.current,
        film.current,
        draw,
        (p, f, s) =>
          setPosition((prev) =>
            prev.frame === f && prev.playing === p && prev.seeking === s ? prev : { frame: f, playing: p, seeking: s },
          ),
        setProblem,
      );
      session.current = playback;
      playback.seek(0);
      return () => {
        playback.dispose();
        session.current = null;
      };
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The preview player could not start.');
    }
  }, [ready, initial, narrationLeadSec, narrationSpeed, total, problem]);

  const caption = layout?.captions
    .find((c) => seconds >= c.startSec && seconds < c.endSec)
    ?.lines.map((l) => l.text)
    .join(' ');
  const window = input.timeline.scenes.find((s) => seconds >= s.startSec && seconds < s.endSec);
  const overlays = layout
    ? [...layout.texts, ...layout.stats].filter((t) => seconds >= t.showFromSec && seconds < t.hideAtSec)
    : [];
  const step = (by: number) => {
    session.current?.pause();
    session.current?.seek(frame + by);
  };
  const togglePlayback = () => {
    if (!playing) {
      silenceFilm();
      silenceNarration();
    }
    session.current?.toggle();
  };
  const toggleMute = () => {
    // WebKit can keep a paused media element muted after an explicit unmute.
    // Retry that choice once on playback. A later Mute cancels the retry.
    unmuteOnResume.current = muted && !!audio.current?.paused;
    setMuted(!muted);
  };
  const resumeAudio = () => {
    if (!unmuteOnResume.current) return;
    unmuteOnResume.current = false;
    if (!muted && audio.current?.muted) audio.current.muted = false;
  };
  const downloadFrame = () => {
    if (!canvas.current || seeking) return;
    session.current?.pause();
    canvas.current.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `verio-preview-frame-${String(frame).padStart(4, '0')}.png`;
      a.click();
      globalThis.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, 'image/png');
  };
  const fontWarning = ready && Object.values(ready.fonts).some((loaded) => !loaded);
  return (
    <div role="group" aria-label={label} style={{ display: 'grid', gap: 10 }}>
      {input.assets.audio && <audio hidden ref={audio} muted={muted} onPlaying={resumeAudio} />}
      {fontWarning && (
        <p role="status" style={NOTE}>
          Some brand fonts did not load, so the preview may not match the rendered video. Reload the page.
        </p>
      )}
      {problem && (
        <div
          role="alert"
          style={{
            ...NOTE,
            color: 'var(--color-error)',
            padding: 12,
            border: '1px solid currentColor',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div>
            <p>{problem}</p>
            <button type="button" style={{ ...BUTTON, marginTop: 8 }} onClick={retry}>
              Try again
            </button>
          </div>
        </div>
      )}
      <div style={{ ...FRAME, display: problem ? 'none' : 'grid' }} aria-busy={!ready || seeking}>
        {/* WebKit needs a video in the layout to copy its decoded pixels into a canvas. */}
        {input.assets.picture && (
          <video
            ref={film}
            muted
            playsInline
            disablePictureInPicture
            aria-hidden="true"
            tabIndex={-1}
            style={{ position: 'absolute', inset: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
          />
        )}
        <canvas
          ref={canvas}
          width={FRAME_SIZE.width}
          height={FRAME_SIZE.height}
          role="img"
          aria-label={input.title + ' · video frame'}
          data-testid="preview-canvas"
          style={{ display: 'block', width: '100%', height: '100%' }}
        />
        {ready ? (
          <button
            type="button"
            aria-label="Toggle video"
            aria-pressed={playing}
            style={{ position: 'absolute', inset: 0, width: '100%', cursor: 'pointer', background: 'transparent' }}
            onClick={togglePlayback}
          />
        ) : (
          <span role="status" style={{ ...NOTE, position: 'absolute', color: '#CBD5E1' }}>
            Preparing preview…
          </span>
        )}
      </div>
      {ready && !problem && (
        <>
          <input
            type="range"
            min={0}
            max={total}
            step={0.1}
            value={seconds}
            aria-label="Preview position"
            aria-valuetext={`${seconds.toFixed(1)} of ${total.toFixed(1)} seconds`}
            style={{ width: '100%', cursor: 'pointer' }}
            onChange={(event) => session.current?.seek(Number(event.target.value) * FPS)}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={BUTTON} onClick={togglePlayback}>
              {playing ? 'Pause' : 'Play'}
            </button>
            {input.audio && (
              <button type="button" style={BUTTON} onClick={toggleMute}>
                {muted ? 'Unmute' : 'Mute'}
              </button>
            )}
            <span
              data-testid="preview-time"
              style={{ ...NOTE, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}
            >
              {seconds.toFixed(1)} / {total.toFixed(1)} s
            </span>
          </div>
          {input.guides && (
            <div style={{ ...NOTE, display: 'flex', justifyContent: 'space-between' }}>
              <span>Safe zone</span>
              <span>Caption band</span>
            </div>
          )}
          <p
            dir="auto"
            data-testid="preview-caption"
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              overflow: 'hidden',
              clipPath: 'inset(50%)',
              whiteSpace: 'nowrap',
            }}
          >
            {caption}
          </p>
          <details>
            <summary style={{ fontSize: 14, fontWeight: 500, cursor: 'pointer' }}>
              Inspect frame {frame}
              {window && ' · Scene ' + window.sceneNumber}
            </summary>
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                style={icon}
                aria-label="Previous frame"
                disabled={frame === 0}
                onClick={() => step(-1)}
              >
                <StepBack size={16} />
              </button>
              <button
                type="button"
                style={icon}
                aria-label="Next frame"
                disabled={frame === frames - 1}
                onClick={() => step(1)}
              >
                <StepForward size={16} />
              </button>
              <button
                type="button"
                style={{ ...BUTTON, display: 'inline-flex', gap: 6, alignItems: 'center' }}
                disabled={seeking}
                onClick={downloadFrame}
              >
                <Download size={15} />
                Save frame
              </button>
            </div>
            <p style={{ marginTop: 8, fontSize: 12 }}>
              1080 × 1920 · {FPS} fps ·{' '}
              {input.picture ? 'Film' : ready.media.panels.size ? 'Illustrations' : 'Graphics'}
            </p>
            <ul style={{ marginTop: 8, fontSize: 12, display: 'grid', gap: 4 }}>
              {caption && (
                <li>
                  <b>Caption</b> · <bdi>{caption}</bdi>
                </li>
              )}
              {overlays.map((o, i) => (
                <li key={i}>
                  <b>{'kind' in o ? String(o.kind) : 'figure'}</b> · <bdi>{o.text}</bdi>
                </li>
              ))}
              {input.includeBrandMark && <li>Verio emblem enabled</li>}
              {input.guides && <li>Guides appear in this snapshot only.</li>}
            </ul>
          </details>
          {layout && !fontWarning && (
            <PreviewDownload
              source={{
                input,
                layout,
                media: ready.media,
                captionTiming, requiredWording,
                narrationSpeed,
                narrationLeadSec,
              }}
              pause={() => session.current?.pause()}
            />
          )}
        </>
      )}
    </div>
  );
}
