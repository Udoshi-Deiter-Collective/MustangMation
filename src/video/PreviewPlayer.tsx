/** Desktop monitor for the same measured frames the server encodes. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Download, Maximize2, Pause, Play, StepBack, StepForward, Volume2, VolumeX } from 'lucide-react';
import { Modal } from '../campaign/common';
import { saveFile } from '../campaign/export';
import { PreviewDownload } from '../components/PreviewDownload';
import { FPS } from '../utils/narrationTimeline';
import { frameCount, preparePreview, PreviewPlayback } from '../utils/previewPlayback';
import { FRAME_SIZE, measureLayout, renderFrame } from './compositor';
import type { MasterInput, ResolvedLayout } from './props';

type Props = {
  captionTiming?: string;
  requiredWording?: string;
  input: MasterInput;
  narrationSpeed: number;
  narrationLeadSec: number;
  label: string;
  onGuidesChange: (enabled: boolean) => void;
};
type Prepared = Awaited<ReturnType<typeof preparePreview>>;
const FRAME: CSSProperties = {
  // Keep the controls full width as the picture shrinks for short desktops.
  justifySelf: 'center',
  width: 'min(100%, var(--vm-inline-width, clamp(154px, calc((100dvh - 496px) * 9 / 16), 300px)))',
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

function CanvasPreview({
  input, narrationSpeed, narrationLeadSec, label, retry, captionTiming, requiredWording, onGuidesChange,
}: Props & { retry: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const largeCanvas = useRef<HTMLCanvasElement>(null);
  const [expanded, setExpanded] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const film = useRef<HTMLVideoElement>(null);
  const session = useRef<PreviewPlayback | null>(null);
  const [initial] = useState(input);
  const model = useRef<{ input: MasterInput; layout: ResolvedLayout } | null>(null);
  const [ready, setReady] = useState<Prepared>();
  const [problem, setProblem] = useState('');
  const [snapshotError, setSnapshotError] = useState('');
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
    const draw = (next: number) => {
      // The two views share a decoder and an audio clock. Paint just the visible surface.
      const target = largeCanvas.current ?? surface;
      const context = target.getContext('2d');
      if (!context) throw new Error('This browser could not open the preview canvas.');
      const current = model.current!;
      renderFrame(context, { ...current, media: ready.media, frame: next, background: 'scene' });
      target.dataset.frame = String(next);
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

  // Repaint even if the user changed views on a paused frame. Do not seek or restart the take.
  useLayoutEffect(() => {
    session.current?.repaint();
  }, [expanded]);

  const caption = layout?.captions
    .find((c) => seconds >= c.startSec && seconds < c.endSec)
    ?.lines.map((l) => l.text)
    .join(' ');
  const scene = input.timeline.scenes.find((s) => seconds >= s.startSec && seconds < s.endSec);
  const visible = (t: { showFromSec: number; hideAtSec: number }) => seconds >= t.showFromSec && seconds < t.hideAtSec;
  const text = layout?.texts.filter(visible) ?? [];
  const lines = (kind: (typeof text)[number]['kind']) => text.filter((t) => t.kind === kind).map((t) => t.text);
  const goToFrame = (index: number) => {
    session.current?.pause();
    session.current?.seek(index);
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
  const downloadFrame = (withGuides: boolean) => {
    const target = largeCanvas.current ?? canvas.current;
    const current = model.current;
    const number = target?.dataset.frame;
    if (!target || !number || seeking || film.current?.seeking || !current || !ready) return;
    session.current?.pause();
    // A playing film can advance between animation ticks. Freeze it before drawing
    // the marked and clean versions so both show the same decoded picture.
    if (playing && film.current && current.input.guides) session.current?.repaint();
    setSnapshotError('');
    const failed = () => setSnapshotError('The frame could not be saved. Try again.');
    try {
      // Keep the guides on the monitor while the plain copy is drawn offscreen.
      let source = target;
      if (current.input.guides && !withGuides) {
        source = document.createElement('canvas');
        source.width = target.width;
        source.height = target.height;
        const ctx = source.getContext('2d');
        if (!ctx) return failed();
        renderFrame(ctx, {
          input: { ...current.input, guides: false },
          layout: current.layout,
          media: ready.media,
          frame: Number(number),
          background: 'scene',
        });
      }
      const file = `verio-preview-frame-${number.padStart(4, '0')}${withGuides ? '-guides' : ''}.png`;
      source.toBlob((blob) => blob ? saveFile(blob, file) : failed(), 'image/png');
    } catch {
      failed();
    }
  };
  const saveButtons = (style: string) => (
    <>
      <button type="button" className={style} disabled={seeking} onClick={() => downloadFrame(false)}>
        <Download size={15} /> {input.guides ? 'Save clean frame' : 'Save frame'}
      </button>
      {input.guides && (
        <button type="button" className={style} disabled={seeking} onClick={() => downloadFrame(true)}>
          <Download size={15} /> Save with guides
        </button>
      )}
      {snapshotError && <p role="alert">{snapshotError}</p>}
    </>
  );
  const frameSteps = (large: boolean) => (
    <>
      {([-1, 1] as const).map((by) => {
        const name = by === -1 ? 'Previous frame' : 'Next frame';
        return (
          <button
            type="button"
            key={name}
            className={large ? 'vc-btn vm-step' : 'btn btn-outline btn-sm'}
            aria-label={name}
            title={name}
            disabled={frame + by < 0 || frame + by >= frames}
            onClick={() => goToFrame(frame + by)}
          >
            {by === -1 ? <StepBack size={16} /> : <StepForward size={16} />}
          </button>
        );
      })}
    </>
  );
  const fontWarning = ready && Object.values(ready.fonts).some((loaded) => !loaded);
  const contentType = input.picture ? 'Film' : ready?.media.panels.size ? 'Illustrations' : 'Graphics';
  const fields: [string, string | undefined][] = [
    ['Caption', caption],
    ['Title', lines('title').join(' ')],
    ['Headline', lines('kinetic').join(' ')],
    ['Labels', lines('label').join(' · ')],
    ['Figures', layout?.stats.filter(visible).map((t) => t.text).join(' · ')],
    ['Notes', lines('note').join(' · ')],
  ];
  const frameText = (
    <ul className="vm-preview-copy">
      {fields.map(([name, value]) => value && (
        <li key={name}><b>{name}</b><bdi>{value}</bdi></li>
      ))}
      {input.includeBrandMark && <li>Verio emblem enabled</li>}
    </ul>
  );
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
          <div className="vm-preview-seek">
            <input
              type="range"
              min={0}
              max={total}
              step={0.1}
              value={seconds}
              aria-label="Preview position"
              aria-valuetext={`${seconds.toFixed(1)} of ${total.toFixed(1)} seconds`}
              onChange={(event) => session.current?.seek(Number(event.target.value) * FPS)}
            />
            <button type="button" aria-label="Expand preview" aria-haspopup="dialog" onClick={() => setExpanded(true)}>
              <Maximize2 size={14} /> Expand
            </button>
          </div>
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
              {scene && ' · Scene ' + scene.sceneNumber}
            </summary>
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              {frameSteps(false)}
              {saveButtons('btn btn-outline btn-sm')}
            </div>
            <p style={{ marginTop: 8, fontSize: 12 }}>
              1080 × 1920 · {FPS} fps · {contentType}
            </p>
            {frameText}
          </details>
          {expanded && (
            <div className="vc contents">
              <Modal wide title="Expanded preview" onClose={() => setExpanded(false)}>
                <div className="vm-inspection vm-large-preview">
                  <div className="vm-viewer" aria-busy={seeking}>
                    <div>
                      <canvas
                        ref={largeCanvas}
                        width={FRAME_SIZE.width}
                        height={FRAME_SIZE.height}
                        role="img"
                        aria-label={input.title + ' · expanded video frame'}
                      />
                      <button
                        type="button"
                        aria-label="Toggle video"
                        aria-pressed={playing}
                        onClick={togglePlayback}
                      />
                    </div>
                  </div>
                  <div className="vm-controls">
                    <div>
                      <p className="ember-overline">{contentType} · 1080 × 1920 · {FPS} fps</p>
                      <h3 dir="auto" title={input.title}>{input.title}</h3>
                    </div>
                    <label className="vc-field">
                      <span>Jump to scene</span>
                      <select
                        value={scene?.sceneNumber ?? ''}
                        onChange={(event) => {
                          const next = input.timeline.scenes.find((s) => s.sceneNumber === Number(event.target.value));
                          if (next) goToFrame(Math.ceil(next.startSec * FPS - 1e-7));
                        }}
                      >
                        {!scene && <option value="" disabled>Between scenes</option>}
                        {input.timeline.scenes.map((s) => (
                          <option key={s.sceneNumber} value={s.sceneNumber}>
                            Scene {s.sceneNumber} · starts at {s.startSec.toFixed(1)} s
                          </option>
                        ))}
                      </select>
                    </label>
                    <div>
                      <div className="vm-row">
                        <strong>Frame {frame}</strong>
                        <span>{seconds.toFixed(2)} / {total.toFixed(2)} s</span>
                      </div>
                      <input
                        className="vm-timeline"
                        type="range"
                        min={0}
                        max={frames - 1}
                        step={1}
                        value={frame}
                        aria-label="Preview frame"
                        aria-valuetext={`Frame ${frame}, ${seconds.toFixed(2)} seconds`}
                        onChange={(event) => goToFrame(event.target.valueAsNumber)}
                      />
                      <div className="vm-row">
                        <button type="button" className="vc-btn vc-primary" data-initial-focus onClick={togglePlayback}>
                          {playing ? <Pause size={16} /> : <Play size={16} />}
                          {playing ? 'Pause' : 'Play'}
                        </button>
                        {input.audio && (
                          <button type="button" className="vc-btn" onClick={toggleMute}>
                            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                            {muted ? 'Unmute' : 'Mute'}
                          </button>
                        )}
                        {frameSteps(true)}
                      </div>
                    </div>
                    <div className="vc-note vm-preview-notes">
                      <label>
                        <input type="checkbox" checked={!!input.guides} onChange={(e) => onGuidesChange(e.target.checked)} />
                        Show safe zone and caption band
                      </label>
                      {frameText}
                      {requiredWording && (
                        <p className="vm-preview-wording">
                          <strong>Required wording from the brief</strong>
                          <bdi>{requiredWording}</bdi>
                        </p>
                      )}
                      {fontWarning && <p role="status">Some fonts did not load. Reload before checking the final layout.</p>}
                    </div>
                    <div className="vm-row vm-snapshots">{saveButtons('vc-btn')}</div>
                  </div>
                </div>
              </Modal>
            </div>
          )}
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
