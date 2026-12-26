import { AbsoluteFill } from 'remotion';
import { FACES, fontStack, PALETTE } from '../brand';
import { CAPTION_BOX, SAFE_ZONE } from '../layout';

const GUIDES = [
  { label: 'Safe zone', zone: SAFE_ZONE, color: PALETTE.accent },
  { label: 'Caption band', zone: CAPTION_BOX, color: PALETTE.alert },
] as const;

/** Preview aid: the server never asks for it. */
export function GuideOverlay() {
  return (
    <AbsoluteFill aria-hidden style={{ pointerEvents: 'none' }}>
      {GUIDES.map(({ label, zone, color }) => (
        <div
          key={label}
          style={{
            position: 'absolute', left: zone.x0, top: zone.y0, width: zone.x1 - zone.x0, height: zone.y1 - zone.y0,
            boxSizing: 'border-box', border: `3px dashed ${color}`,
          }}
        >
          <span
            style={{
              position: 'absolute', right: 0, top: -36, padding: '0 8px', backgroundColor: PALETTE.background, color, fontSize: 26, lineHeight: '32px',
              fontFamily: fontStack(FACES.figure.family), fontWeight: FACES.figure.weight,
            }}
          >
            {label}
          </span>
        </div>
      ))}
    </AbsoluteFill>
  );
}
