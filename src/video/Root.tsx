import { Composition } from 'remotion';
import { MasterComposition } from './MasterComposition';

export function Root() {
  return (
    <Composition
      id="Master"
      component={MasterComposition}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={60}
      defaultProps={{ title: 'MustangMation', caption: 'Toolchain check' }}
    />
  );
}
