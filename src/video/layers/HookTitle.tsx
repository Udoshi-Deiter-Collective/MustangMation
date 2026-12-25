import { useCurrentFrame, useVideoConfig } from 'remotion';
import { FACES, PLATE_COLOR } from '../brand';
import { plateAround, SAFE_ZONE, TITLE_PADDING } from '../layout';
import type { ResolvedLayout } from '../props';
import { PlacedLine, visibleAt } from './StatLayer';

/** The title over the first scene; on a plate when a film is behind it. */
export function HookTitle({ texts, overFilm }: { texts: ResolvedLayout['texts']; overFilm: boolean }) {
  const timeSec = useCurrentFrame() / useVideoConfig().fps;
  const lines = visibleAt(texts, timeSec).filter((text) => text.kind === 'title');
  if (lines.length === 0) return null;
  const plate = plateAround(lines.map((line) => line.box), TITLE_PADDING, SAFE_ZONE);
  return (
    <>
      {overFilm ? (
        <div
          style={{
            position: 'absolute', left: plate.x, top: plate.y, width: plate.w, height: plate.h, borderRadius: 22, backgroundColor: PLATE_COLOR,
          }}
        />
      ) : null}
      {lines.map((line) => <PlacedLine key={line.box.y} line={line} face={FACES.headline} />)}
    </>
  );
}
