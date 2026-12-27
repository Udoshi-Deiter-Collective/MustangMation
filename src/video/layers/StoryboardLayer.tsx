import { AbsoluteFill, Img, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import type { MasterProps } from '../props';

/** Keep the previous panel under the incoming image throughout the dissolve. */
export function StoryboardLayer({ props }: { props: MasterProps }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const time = frame / fps;
  const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      {props.timeline.scenes.map(({ sceneNumber, startSec, endSec }, i) => {
        const scene = props.scenes.find((s) => s.sceneNumber === sceneNumber);
        if (!scene?.panelUrl || (i && time < startSec) || time > endSec + 0.3) return null;
        const progress = interpolate(time, [startSec, Math.max(startSec + 1 / fps, endSec)], [0, 1], clamp);
        const scale = scene.camera === 'still' ? 1 : 1 + 0.09 * (scene.camera === 'pull' ? 1 - progress : progress);
        const opacity = i ? interpolate(time, [startSec, startSec + 0.25], [0, 1], clamp) : 1;
        return (
          <Img
            key={sceneNumber}
            src={scene.panelUrl}
            style={{
              position: 'absolute',
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              opacity,
              transform: 'scale(' + scale + ')',
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
}
