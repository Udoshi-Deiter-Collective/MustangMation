import type { ReactNode } from 'react';
import { spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { FACES, fontStack, PALETTE, PLATE_COLOR, type BrandFace } from '../brand';
import type { PlacedText, ResolvedLayout } from '../props';

type PanelBox = ResolvedLayout['panels'][number];

export function visibleAt<T extends { showFromSec: number; hideAtSec: number }>(items: readonly T[], timeSec: number): T[] {
  return items.filter((item) => timeSec >= item.showFromSec && timeSec < item.hideAtSec);
}

/**
 * Settles from slightly small to full size. Text is opaque from its first frame: file QA decodes the frame at which a
 * figure first appears, and the opening frame of the video must not be empty.
 */
function useSettle(showFromSec: number): string {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = spring({ frame: frame - Math.round(showFromSec * fps), fps, config: { damping: 200 }, durationInFrames: 9 });
  return `scale(${0.94 + 0.06 * progress})`;
}

/** One line of text at its measured place. The text is always a React text node. */
export function PlacedLine({ line, face, children }: { line: PlacedText; face: BrandFace; children?: ReactNode }) {
  const transform = useSettle(line.showFromSec);
  const { x, y, w, h } = line.box;
  return (
    <div
      style={{
        position: 'absolute', left: x, top: y, width: w, height: h, lineHeight: `${h}px`, fontSize: line.fontSize,
        fontFamily: fontStack(face.family), fontWeight: face.weight, color: PALETTE[line.tone],
        display: 'flex', justifyContent: 'center', whiteSpace: 'pre', transform,
      }}
    >
      <span>{children ?? line.text}</span>
    </div>
  );
}

export function Panel({ panel, overFilm = false }: { panel: PanelBox; overFilm?: boolean }) {
  const transform = useSettle(panel.showFromSec);
  const { x, y, w, h } = panel.box;
  return (
    <div
      style={{
        position: 'absolute', left: x, top: y, width: w, height: h, boxSizing: 'border-box', borderRadius: 28, transform,
        backgroundColor: overFilm ? PLATE_COLOR : PALETTE.card, border: `3px solid ${PALETTE[panel.tone]}`,
      }}
    />
  );
}

/** Figure values from the storyboard's labels, with their small captions. */
export function StatLayer({ layout, overFilm }: { layout: ResolvedLayout; overFilm: boolean }) {
  const timeSec = useCurrentFrame() / useVideoConfig().fps;
  const stats = visibleAt(layout.stats, timeSec);
  const withFigures = new Set(stats.map((stat) => stat.sceneNumber));
  return (
    <>
      {visibleAt(layout.panels, timeSec).filter((panel) => panel.kind === 'card' && withFigures.has(panel.sceneNumber)).map((panel) => (
        <Panel key={`panel-${panel.sceneNumber}-${panel.box.x}-${panel.box.y}`} panel={panel} overFilm={overFilm} />
      ))}
      {stats.map((stat) => <PlacedLine key={`stat-${stat.sceneNumber}-${stat.box.x}-${stat.box.y}`} line={stat} face={FACES.figure} />)}
      {visibleAt(layout.texts, timeSec).filter((text) => text.kind === 'label' || text.kind === 'note').map((text) => (
        <PlacedLine key={`${text.kind}-${text.sceneNumber}-${text.box.x}-${text.box.y}`} line={text} face={text.kind === 'label' ? FACES.figure : FACES.note} />
      ))}
    </>
  );
}
