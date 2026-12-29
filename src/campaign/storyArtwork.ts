import { newIdempotencyKey, studioRequest } from '../utils/studioRequest';
import type { StoryboardScene } from '../types/pipeline';
import { formatTopicCode } from '../utils/taxonomy';
import type { Source } from './client';
import { SceneMedia } from './media';
import { timeline, type Campaign, type Asset } from './model';
import { paint } from './paint';
import type { planFrames } from './storyPlan';

export async function preparePictures(
  c: Campaign,
  assets: Asset[],
  source: Source,
  frames: ReturnType<typeof planFrames>,
  progress: (text: string) => void,
) {
  const movie: Campaign = { ...c, kind: 'video', format: 'story' };
  const windows = timeline(movie);
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1920;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('The browser could not prepare the artwork.');
  const layers = await SceneMedia.load(movie, assets, source);
  try {
    const images: string[] = [];
    for (const [i, frame] of frames.entries()) {
      progress(`Preparing picture ${i + 1} of ${frames.length}`);
      const span = windows[frame.scene];
      const time = span.start + frame.position * span.length;
      await layers.seek(movie, time);
      const issues = paint(ctx, movie, layers.layers, time, { clean: true, endCard: i === frames.length - 1 });
      if (issues.length) throw new Error(issues.join(' '));
      let jpeg = '';
      for (const quality of [0.9, 0.8, 0.65]) {
        jpeg = canvas.toDataURL('image/jpeg', quality).split(',')[1];
        if (jpeg.length <= 3_000_000) break;
      }
      if (!jpeg || jpeg.length > 3_000_000) throw new Error('This image needs a simpler crop before creating a board.');
      images.push(jpeg);
    }
    return images;
  } finally {
    layers.dispose();
  }
}

export async function uploadPictures(topic: number, images: string[], progress: (text: string) => void) {
  const panels: NonNullable<StoryboardScene['panel']>[] = [];
  for (const [i, jpeg] of images.entries()) {
    progress(`Saving picture ${i + 1} of ${images.length}`);
    const panel = await studioRequest<NonNullable<StoryboardScene['panel']>>(
      '/api/pipeline/panel',
      'POST',
      { topicCode: formatTopicCode(topic), source: { kind: 'upload', jpeg } },
      { idempotencyKey: newIdempotencyKey() },
    );
    panels.push(panel);
  }
  return panels;
}
