import { ComicLayer } from './layers/ComicLayer';
import { AbsoluteFill } from 'remotion';
import { PALETTE } from './brand';
import { BrandMark } from './layers/BrandMark';
import { CaptionLayer } from './layers/CaptionLayer';
import { GuideOverlay } from './layers/GuideOverlay';
import { HookTitle } from './layers/HookTitle';
import { PictureLayer } from './layers/PictureLayer';
import { StatLayer } from './layers/StatLayer';
import type { MasterProps } from './props';

/**
 * The one composition, for the app's preview and the server render. It never measures: calculateMetadata or the
 * preview supplies `layout`, and without it only the picture is drawn.
 */
export function MasterComposition(props: MasterProps) {
  const { layout } = props;
  const overFilm = props.picture !== null || Boolean(props.scenes[0]?.panelUrl);
  return (
    <AbsoluteFill style={{ backgroundColor: PALETTE.background }}>
      <PictureLayer props={props} />
      <ComicLayer {...props} />
      {layout ? (
        <>
          <StatLayer layout={layout} overFilm={overFilm} />
          <HookTitle texts={layout.texts} overFilm={overFilm} />
          <CaptionLayer captions={layout.captions} />
          {props.includeBrandMark && layout.brandMark ? <BrandMark box={layout.brandMark} /> : null}
        </>
      ) : null}
      {props.guides === true ? <GuideOverlay /> : null}
    </AbsoluteFill>
  );
}
