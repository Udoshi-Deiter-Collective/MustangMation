import { Img, staticFile } from 'remotion';
import { BRAND_LOGO_FILE } from '../brand';
import type { Box } from '../props';

export function BrandMark({ box }: { box: Box }) {
  return (
    <Img
      src={staticFile(BRAND_LOGO_FILE)}
      alt=""
      style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, borderRadius: '50%', opacity: 0.88 }}
    />
  );
}
