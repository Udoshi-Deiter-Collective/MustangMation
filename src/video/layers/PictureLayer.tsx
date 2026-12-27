import { StoryboardLayer } from "./StoryboardLayer";
import { Audio, Video } from '@remotion/media';
import { AbsoluteFill, Html5Audio, Html5Video, interpolate, useCurrentFrame, useRemotionEnvironment, useVideoConfig } from 'remotion';
import { FACES, PALETTE, PLATE_COLOR } from '../brand';
import { plateAround, SAFE_ZONE, TITLE_PADDING } from '../layout';
import type { MasterProps, ResolvedLayout } from '../props';
import { Panel, PlacedLine, visibleAt } from './StatLayer';

const plain = (word: string) => word.toUpperCase().replace(/[^\p{L}\p{N}%$]/gu, '');

/** The film, full frame, or the drawn scenes when there is none; plus the video's only sound. */
export function PictureLayer({ props }: { props: MasterProps }) {
  // The Player's page policy allows no workers, which @remotion/media needs, so it uses plain media elements.
  const { isRendering } = useRemotionEnvironment();
  const { picture, audio, assets, layout } = props;
  return (
    <>
      {picture && assets.picture ? (
        <AbsoluteFill>
          {isRendering ? (
            <Video src={assets.picture} muted playbackRate={picture.playbackRate} delayRenderRetries={2} objectFit="cover" style={{ width: '100%', height: '100%' }} />
          ) : (
            <Html5Video src={assets.picture} muted playbackRate={picture.playbackRate} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          )}
        </AbsoluteFill>
      ) : null}
      {!picture && props.scenes[0]?.panelUrl ? <StoryboardLayer props={props} /> : null}
      {!picture && !props.scenes[0]?.panelUrl && layout ? <DrawnScenes layout={layout} scenes={props.scenes} /> : null}
      {(picture || props.scenes[0]?.panelUrl) && layout ? <KineticLines layout={layout} scenes={props.scenes} plate /> : null}
      {audio && assets.audio ? (
        isRendering ? <Audio src={assets.audio} delayRenderRetries={2} /> : <Html5Audio src={assets.audio} />
      ) : null}
    </>
  );
}

function DrawnScenes({ layout, scenes }: { layout: ResolvedLayout; scenes: MasterProps['scenes'] }) {
  const timeSec = useCurrentFrame() / useVideoConfig().fps;
  return (
    <>
      {visibleAt(layout.panels, timeSec).filter((panel) => panel.kind === 'curve').map((panel) => (
        <GrowthCurve key={panel.sceneNumber} panel={panel} />
      ))}
      {/* Split panels sit under their kinetic text, so they are drawn here and StatLayer draws the figure cards. */}
      {visibleAt(layout.panels, timeSec).filter((panel) => panel.kind === 'card' && !hasFigures(layout, panel.sceneNumber)).map((panel) => (
        <Panel key={`${panel.sceneNumber}-${panel.box.y}`} panel={panel} />
      ))}
      <KineticLines layout={layout} scenes={scenes} />
    </>
  );
}

/** The scene's own words with their highlights; on a plate when a film is behind them. */
function KineticLines({ layout, scenes, plate = false }: { layout: ResolvedLayout; scenes: MasterProps['scenes']; plate?: boolean }) {
  const timeSec = useCurrentFrame() / useVideoConfig().fps;
  const lines = visibleAt(layout.texts, timeSec).filter((text) => text.kind === 'kinetic');
  const behind = plate && lines.length > 0 ? plateAround(lines.map((line) => line.box), TITLE_PADDING, SAFE_ZONE) : null;
  const highlighted = (sceneNumber: number) => new Set(
    (scenes.find((scene) => scene.sceneNumber === sceneNumber)?.highlightWords ?? [])
      .flatMap((phrase) => phrase.split(/\s+/)).map(plain).filter(Boolean),
  );
  return (
    <>
      {behind ? (
        <div style={{ position: 'absolute', left: behind.x, top: behind.y, width: behind.w, height: behind.h, borderRadius: 22, backgroundColor: PLATE_COLOR }} />
      ) : null}
      {lines.map((line) => {
        const accents = highlighted(line.sceneNumber);
        return (
          <PlacedLine key={`${line.sceneNumber}-${line.box.y}`} line={line} face={FACES.headline}>
            {line.text.split(' ').map((word, i) => (
              <span key={i} style={accents.has(plain(word)) ? { color: PALETTE.accent } : undefined}>{i === 0 ? word : ` ${word}`}</span>
            ))}
          </PlacedLine>
        );
      })}
    </>
  );
}

const hasFigures = (layout: ResolvedLayout, sceneNumber: number) => layout.stats.some((stat) => stat.sceneNumber === sceneNumber);

/** A curve pulling away from a flat baseline, drawn over the first part of the scene. */
function GrowthCurve({ panel }: { panel: ResolvedLayout['panels'][number] }) {
  const { fps } = useVideoConfig();
  const timeSec = useCurrentFrame() / fps;
  const { box, showFromSec, hideAtSec } = panel;
  const drawnShare = interpolate(timeSec, [showFromSec, showFromSec + Math.max(0.1, (hideAtSec - showFromSec) * 0.7)], [0.05, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const steps = 40;
  const points = Array.from({ length: steps + 1 }, (_, i) => {
    const share = (i / steps) * drawnShare;
    return `${40 + share * (box.w - 80)},${box.h - 50 - share ** 2.35 * (box.h - 130)}`;
  }).join(' ');
  return (
    <>
      <Panel panel={panel} />
      <svg width={box.w} height={box.h} style={{ position: 'absolute', left: box.x, top: box.y }} aria-hidden>
        <line x1={40} y1={box.h - 40} x2={40 + drawnShare * (box.w - 80)} y2={box.h - 40} stroke={PALETTE.alert} strokeWidth={8} strokeLinecap="round" />
        <polyline points={points} fill="none" stroke={PALETTE.accent} strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </>
  );
}
