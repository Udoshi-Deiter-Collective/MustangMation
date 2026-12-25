import { loadFont } from '@remotion/fonts';
import { AbsoluteFill, staticFile } from 'remotion';

export type MasterProps = { title: string; caption: string };

// loadFont holds the render until the face is ready, so no frame is drawn with a fallback font.
void loadFont({ family: 'Bricolage Grotesque', url: staticFile('fonts/bricolage-grotesque-latin-700-normal.woff2'), weight: '700' });
void loadFont({ family: 'DM Sans', url: staticFile('fonts/dm-sans-latin-700-normal.woff2'), weight: '700' });

export function MasterComposition({ title, caption }: MasterProps) {
  return (
    <AbsoluteFill style={{ backgroundColor: '#0E1117', color: '#FFFFFF', textAlign: 'center', fontWeight: 700 }}>
      <div style={{ position: 'absolute', left: 90, top: 270, width: 900, fontFamily: '"Bricolage Grotesque"', fontSize: 84 }}>
        {title}
      </div>
      <div
        style={{
          position: 'absolute', left: 90, top: 950, width: 900, height: 300,
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: '"DM Sans"', fontSize: 56,
        }}
      >
        {caption}
      </div>
    </AbsoluteFill>
  );
}
