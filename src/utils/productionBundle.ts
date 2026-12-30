import { FRAME_SIZE, renderFrame, type FrameMedia } from '../video/compositor';
import { publicEdit } from './editReturn';
import { FPS } from './narrationTimeline';
import { openreelBundle, type EditPlan, type EditProgress } from './openreelBundle';
import { filmFrames, narration, type DraftSource } from './previewDraft';
import { frameCount } from './previewPlayback';

/** Suppress added text on film and photographic panels. A motion-graphics
 * board is itself lettering and data art, so retain those visual elements.
 * Each panel is drawn alone to keep the previous scene out of a new cut. */
export function cleanScene(source: DraftSource, index: number) {
  const { input, layout } = source;
  const illustrated = !input.picture && !!input.scenes[0]?.panelUrl;
  const graphics = !input.picture && !illustrated;
  return {
    input: {
      ...input,
      guides: false,
      includeBrandMark: false,
      scenes: input.scenes.map((scene) => ({ ...scene, comicEffect: undefined })),
      timeline: illustrated ? { ...input.timeline, scenes: [input.timeline.scenes[index]] } : input.timeline,
    },
    layout: {
      ...layout,
      captions: [],
      brandMark: null,
      texts: graphics ? layout.texts.filter((t) => t.kind !== 'title') : [],
      stats: graphics ? layout.stats : [],
      panels: graphics ? layout.panels : [],
    },
  };
}

/** Cue wording, line breaks and exact display intervals come from the same
 * measured layout as the monitor, including saved word-timing corrections. */
export function productionNotes(source: DraftSource) {
  const { input, layout } = source;
  const captions = layout.captions.map((page) => ({
    start: page.startSec,
    end: page.endSec,
    text: page.lines.map((line) => line.text).join('\n'),
  }));
  const scenes = input.timeline.scenes.map(({ sceneNumber, startSec, endSec }) => {
    const scene = input.scenes.find((s) => s.sceneNumber === sceneNumber);
    const labels = scene?.graphicLabels;
    const body = labels
      ? [
          labels.label,
          labels.value,
          labels.unit,
          labels.note,
          labels.compareLabel,
          labels.compareValue,
          labels.compareNote,
          labels.footer,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
    const rate = input.picture?.playbackRate;
    return {
      startSec,
      headline: scene?.kineticText ?? '',
      body,
      ...(rate && { source: { offsetSec: startSec * rate, endSec: endSec * rate, rate, loop: false } }),
    };
  });
  return { scenes, captions };
}

export async function productionEditingKit(source: DraftSource, signal: AbortSignal, report: EditProgress) {
  signal.throwIfAborted();
  const { input } = source;
  const { width, height } = FRAME_SIZE;
  const frames = frameCount(input.timeline.durationSec);
  const media: FrameMedia = { ...source.media, film: null, logo: null };
  const { scenes, captions } = productionNotes(source);
  const graphics = !input.picture && !input.scenes[0]?.panelUrl;
  const models = scenes.map((_, index) => cleanScene(source, index));
  report(0, 'Preparing production media');
  const film = await filmFrames(source, frames, width, height, signal);
  try {
    const plan: EditPlan = {
      info: publicEdit(input.title, input.title, source.requiredWording ?? ''),
      width,
      height,
      frames,
      scenes,
      captions,
      captionTiming: source.captionTiming ?? (input.audio ? 'voiceover' : 'planned storyboard'),
      pictureNotes: graphics
        ? 'Drawn figures and kinetic text are part of the picture. Titles, captions, wipes and the Verio mark are omitted.'
        : 'Silent pictures with hard cuts. Added text, guides, effects and the Verio mark are omitted. Artwork inside a source image remains.',
      audio: input.audio ? { narration: () => narration(source, frames / FPS, signal) } : {},
      async draw(ctx, frame, index) {
        if (film) media.film = await film.next();
        renderFrame(ctx, { ...models[index], media, frame, background: 'scene' });
      },
    };
    return await openreelBundle(plan, signal, report);
  } finally {
    await film?.dispose();
  }
}
