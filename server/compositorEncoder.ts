/** Draws every frame with the shared compositor (docs/RENDER_CONTRACT.md) and pipes it to FFmpeg. No browser involved. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { BRAND_LOGO_FILE } from '../src/video/brand';
import { FRAME_SIZE, measureLayout, renderFrame, type Ctx, type FrameMedia, type Picture } from '../src/video/compositor';
import { registerBrandFonts } from './brandFonts';
import { filmPictureTrack } from './clipMedia';
import { encodeFrames, renderError, type MasterEncoder, type PictureEncodeInput } from './masterEncoder';
import { inputFrom, pictureFor, stereoMix } from './masterInput';
import { layoutSamplesFrom } from './remotion/layoutSamples';

/** The composition input names media by address. Nothing fetches these here: the pictures are handed over decoded. */
const LOCAL_ADDRESS = '/api/media/download/render/';

const pictureOf = (image: Image): Picture => ({ source: image as unknown as CanvasImageSource, width: image.width, height: image.height });

async function loadPanels({ scenes, workDir }: PictureEncodeInput): Promise<Map<number, Picture>> {
  const illustrated = scenes.filter((scene) => scene.panel);
  if (illustrated.length === 0) return new Map();
  if (illustrated.length !== scenes.length) throw renderError(400, 'Finish illustrating the storyboard before rendering.');
  return new Map(await Promise.all(illustrated.map(async ({ sceneNumber, panel }) => {
    if (!/^[0-9a-f]{64}$/.test(panel!.id)) throw renderError(400, 'Replace the invalid panel image.');
    try {
      return [sceneNumber, pictureOf(await loadImage(path.join(path.dirname(workDir), `panel-${panel!.id}.jpg`)))] as const;
    } catch {
      throw renderError(409, `The illustration for scene ${sceneNumber} could not be read. Illustrate the scene again.`);
    }
  })));
}

export const compositorEncoder: MasterEncoder = async (input) => {
  const { timeline, frameCount, videoPath, workDir, signal } = input;
  if (!timeline) throw renderError(400, 'This video needs a voiceover with word timings. Generate the voiceover, then render again.');
  // A film outside the allowed speed is refused before it is re-encoded.
  const film = videoPath === null ? null : await pictureFor(videoPath, timeline.durationSec, signal);
  const panels = film ? new Map<number, Picture>() : await loadPanels(input);
  const master = inputFrom({ ...input, timeline }, film, { audio: `${LOCAL_ADDRESS}audio`, ...(film ? { picture: `${LOCAL_ADDRESS}film` } : {}) },
    input.scenes.flatMap(({ sceneNumber }) => (panels.has(sceneNumber) ? [`${LOCAL_ADDRESS}panel-${sceneNumber}`] : [])));

  const fonts = registerBrandFonts();
  const canvas = createCanvas(FRAME_SIZE.width, FRAME_SIZE.height);
  const ctx = canvas.getContext('2d') as unknown as Ctx;
  const known = Object.fromEntries([...fonts.loaded.map((name) => [name, true]), ...fonts.missing.map((name) => [name, false])]);
  const layout = measureLayout(ctx, master, known);
  const media: FrameMedia = {
    panels, film: null,
    logo: input.includeBrandMark ? pictureOf(await loadImage(fileURLToPath(new URL(`../public/${BRAND_LOGO_FILE}`, import.meta.url)))) : null,
  };
  function* frames() {
    for (let frame = 0; frame < frameCount; frame += 1) {
      renderFrame(ctx, { input: master, layout, media, frame, background: film ? 'transparent' : 'scene' });
      yield Buffer.from(canvas.data());
    }
  }

  const audioPath = await stereoMix(input.audioPath, workDir, signal);
  const track = videoPath && film ? await filmPictureTrack(videoPath, frameCount, workDir, signal) : null;
  const masterPath = path.join(workDir, 'master.mp4');
  await encodeFrames(frames(), audioPath, masterPath, frameCount, {
    signal, timeoutMs: input.timeoutMs, onProgress: input.onProgress, baseVideo: track?.path, preset: 'veryfast',
  });
  return { masterPath, layout: layoutSamplesFrom(layout, frameCount), fonts, captionLayout: layout };
};
