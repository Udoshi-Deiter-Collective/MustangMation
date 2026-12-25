import { useCurrentFrame, useVideoConfig } from 'remotion';
import { FACES, fontStack, PALETTE, PLATE_COLOR } from '../brand';
import { CAPTION_BOX, CAPTION_PADDING, plateAround } from '../layout';
import type { ResolvedLayout } from '../props';

/** The current caption page at its measured lines and sizes. */
export function CaptionLayer({ captions }: { captions: ResolvedLayout['captions'] }) {
  const timeSec = useCurrentFrame() / useVideoConfig().fps;
  const page = captions.find((candidate) => timeSec >= candidate.startSec && timeSec < candidate.endSec);
  if (!page) return null;
  const plate = plateAround(page.lines.map((line) => line.box), CAPTION_PADDING, CAPTION_BOX);
  return (
    <>
      <div
        style={{
          position: 'absolute', left: plate.x, top: plate.y, width: plate.w, height: plate.h, borderRadius: 22, backgroundColor: PLATE_COLOR,
        }}
      />
      {page.lines.map((line) => (
        <div
          key={line.box.y}
          style={{
            position: 'absolute', left: line.box.x, top: line.box.y, width: line.box.w, height: line.box.h,
            lineHeight: `${line.box.h}px`, fontSize: line.fontSize, fontFamily: fontStack(FACES.caption.family),
            fontWeight: FACES.caption.weight, color: PALETTE.text, display: 'flex', justifyContent: 'center', whiteSpace: 'pre',
          }}
        >
          <span>{line.text}</span>
        </div>
      ))}
    </>
  );
}
