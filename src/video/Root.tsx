import { loadFont } from '@remotion/fonts';
import { Composition, staticFile, type CalculateMetadataFunction } from 'remotion';
import { FPS } from '../utils/narrationTimeline';
import { BRAND_FONT_FILES } from './brand';
import { measureLayout } from './layout';
import { MasterComposition } from './MasterComposition';
import { masterInputSchema, type MasterInput, type MasterProps } from './props';

// Every page the renderer opens loads this module, and loadFont holds its frames until the face is ready. Only the
// first page runs calculateMetadata, so loading the fonts there alone would leave the others on a fallback.
const brandFonts = Promise.all(BRAND_FONT_FILES.map(({ family, weight, file }) => (
  loadFont({ family, url: staticFile(file), weight: String(weight) })
)));

const DEFAULT_INPUT: MasterInput = {
  format: 'rapid-30s',
  title: 'MustangMation',
  includeBrandMark: true,
  timeline: { durationSec: 30, scenes: [{ sceneNumber: 1, startSec: 0, endSec: 30 }], words: [] },
  scenes: [{ sceneNumber: 1, kineticText: 'MustangMation', visualTemplate: 'metric-callout', highlightWords: [] }],
  picture: null,
  audio: null,
  assets: {},
};

/** Refuses bad props before any frame is drawn, and returns the measured layout to Node in the props. */
const calculateMetadata: CalculateMetadataFunction<MasterProps> = async ({ props }) => {
  const parsed = masterInputSchema.safeParse(props);
  if (!parsed.success) {
    // Only a plain Error keeps its message on the way from the page to Node; a ZodError arrives as its name.
    const [issue] = parsed.error.issues;
    throw new Error(`The video could not be prepared (${issue?.path.join('.') || 'props'}): ${issue?.message ?? 'invalid data'}`);
  }
  const input = parsed.data;
  await brandFonts;
  return {
    durationInFrames: Math.round(input.timeline.durationSec * FPS), fps: FPS, width: 1080, height: 1920,
    props: { ...input, layout: measureLayout(input) },
  };
};

export function Root() {
  return (
    <Composition
      id="Master"
      component={MasterComposition}
      width={1080}
      height={1920}
      fps={FPS}
      durationInFrames={900}
      defaultProps={DEFAULT_INPUT}
      calculateMetadata={calculateMetadata}
    />
  );
}
