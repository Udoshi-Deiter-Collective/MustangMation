/**
 * The app's free preview: the composition the server renders, measured with the same code, in a Remotion Player.
 * Not part of the render bundle.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { Html5Audio } from 'remotion';
import { FPS } from '../utils/narrationTimeline';
import { BRAND_FONT_FILES } from './brand';
import { measureLayout } from './layout';
import { MasterComposition } from './MasterComposition';
import type { MasterInput, MasterProps } from './props';

type PreviewProps = MasterProps & { narrationSpeed: number; narrationLeadSec: number };

/** The render is given a take already trimmed and at the timeline's tempo; here the stored take is played that way instead. */
function PreviewComposition({ narrationSpeed, narrationLeadSec, ...props }: PreviewProps) {
  return (
    <>
      <MasterComposition {...props} audio={null} />
      {props.audio && props.assets.audio
        ? <Html5Audio src={props.assets.audio} playbackRate={narrationSpeed} trimBefore={Math.round(narrationLeadSec * FPS)} /> : null}
    </>
  );
}

async function loadBrandFonts(): Promise<void> {
  // A face that fails leaves a false entry in layout.fonts, which is shown; it must not stop the preview.
  await Promise.allSettled(BRAND_FONT_FILES.map(({ family, weight }) => document.fonts.load(`${weight} 48px "${family}"`)));
  await document.fonts.ready;
}

const FRAME: CSSProperties = { width: '100%', aspectRatio: '9 / 16', overflow: 'hidden', borderRadius: 'var(--radius-xl)', backgroundColor: '#0E1117' };
const NOTE: CSSProperties = { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--color-on-surface-variant)' };
const BUTTON: CSSProperties = {
  minWidth: 72, minHeight: 36, padding: '4px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-outline)',
  backgroundColor: 'transparent', color: 'var(--color-on-surface)', fontSize: 13, fontWeight: 600, cursor: 'pointer',
};

/** Native controls outside the picture: the Player's own seek bar cannot be reached by keyboard, and it covers the frame. */
function Transport({ player, durationInFrames, hasSound }: { player: RefObject<PlayerRef | null>; durationInFrames: number; hasSound: boolean }) {
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    const current = player.current;
    if (!current) return;
    const onFrame = (event: { detail: { frame: number } }) => setFrame(event.detail.frame);
    const onPlay = () => setPlaying(true);
    const onStop = () => setPlaying(false);
    const onMute = (event: { detail: { isMuted: boolean } }) => setMuted(event.detail.isMuted);
    current.addEventListener('frameupdate', onFrame);
    current.addEventListener('play', onPlay);
    current.addEventListener('pause', onStop);
    current.addEventListener('ended', onStop);
    current.addEventListener('mutechange', onMute);
    return () => {
      current.removeEventListener('frameupdate', onFrame);
      current.removeEventListener('play', onPlay);
      current.removeEventListener('pause', onStop);
      current.removeEventListener('ended', onStop);
      current.removeEventListener('mutechange', onMute);
    };
  }, [player]);

  // The slider moves at once: waiting for the Player's event would put it back, and its closing change event would then
  // seek to the old place.
  const seek = (toSec: number) => {
    const target = Math.min(durationInFrames - 1, Math.round(toSec * FPS));
    setFrame(target);
    player.current?.seekTo(target);
  };
  const seconds = frame / FPS;
  const total = durationInFrames / FPS;
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <input
        type="range" min={0} max={total} step={0.1} value={seconds} aria-label="Preview position"
        aria-valuetext={`${seconds.toFixed(1)} of ${total.toFixed(1)} seconds`} style={{ width: '100%', cursor: 'pointer' }}
        onChange={(event) => seek(Number(event.target.value))}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button type="button" style={BUTTON} onClick={(event) => player.current?.toggle(event)}>{playing ? 'Pause' : 'Play'}</button>
        {hasSound ? (
          <button type="button" style={BUTTON} onClick={() => (muted ? player.current?.unmute() : player.current?.mute())}>{muted ? 'Unmute' : 'Mute'}</button>
        ) : null}
        <span data-testid="preview-time" style={{ ...NOTE, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>
          {seconds.toFixed(1)} / {total.toFixed(1)} s
        </span>
      </div>
    </div>
  );
}

function ReadyPlayer({ props }: { props: PreviewProps }) {
  const player = useRef<PlayerRef>(null);
  const durationInFrames = Math.round(props.timeline.durationSec * FPS);
  return (
    <>
      <div style={FRAME}>
        <Player
          ref={player} component={PreviewComposition} inputProps={props} durationInFrames={durationInFrames} fps={FPS}
          compositionWidth={1080} compositionHeight={1920} clickToPlay acknowledgeRemotionLicense
          // With this on, the Player moves the page's focus to itself when it appears.
          spaceKeyToPlayOrPause={false}
          style={{ width: '100%' }}
        />
      </div>
      <Transport player={player} durationInFrames={durationInFrames} hasSound={props.audio !== null} />
    </>
  );
}

export function PreviewPlayer({ input, narrationSpeed, narrationLeadSec, label }: {
  input: MasterInput; narrationSpeed: number; narrationLeadSec: number; label: string;
}) {
  const [ready, setReady] = useState<PreviewProps | null>(null);
  const [failed, setFailed] = useState(false);

  // The last measured preview stays up while an edit is measured, so typing does not blank it.
  useEffect(() => {
    const controller = new AbortController();
    void loadBrandFonts()
      .then(() => {
        if (controller.signal.aborted) return;
        setReady({ ...input, narrationSpeed, narrationLeadSec, layout: measureLayout(input) });
        setFailed(false);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [input, narrationSpeed, narrationLeadSec]);

  const missingFonts = useMemo(() => Object.values(ready?.layout?.fonts ?? {}).some((loaded) => !loaded), [ready]);
  return (
    <div role="group" aria-label={label} style={{ display: 'grid', gap: 12 }}>
      {failed ? <p style={NOTE}>The preview could not be prepared. Reload the page and try again.</p> : null}
      {missingFonts ? <p style={NOTE}>Some brand fonts did not load, so the preview may not match the rendered video. Reload the page.</p> : null}
      {ready ? (
        // Another length or take starts from the beginning.
        <ReadyPlayer key={`${ready.timeline.durationSec}|${ready.assets.audio ?? ''}`} props={ready} />
      ) : failed ? null : (
        <div style={{ ...FRAME, display: 'grid', placeItems: 'center' }}>
          <p style={{ ...NOTE, color: '#CBD5E1' }}>Preparing preview…</p>
        </div>
      )}
    </div>
  );
}
