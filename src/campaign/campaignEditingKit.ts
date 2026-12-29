import { captionsFor, captionTranscript } from './captions';
import { clipRange } from './clip';
import type { RenderOpts } from './export';
import { SceneMedia } from './media';
import { campaignCopy, FORMATS, timeline, type Campaign } from './model';
import { paint } from './paint';
import { publicEdit } from '../utils/editReturn';
import { FPS } from '../utils/narrationTimeline';
import { openreelBundle, type EditPlan, type Stem } from '../utils/openreelBundle';

export const editCopy = (c: Campaign) => publicEdit(c.title, campaignCopy(c), c.brand.disclosure);

export function audibleStems(c: Campaign): Stem[] {
  const tracks: Stem[] = [];
  if (c.voice?.volume) tracks.push('narration');
  if (c.soundtrack?.volume) tracks.push('soundtrack');
  if (c.shots.some((s) => s.clipVolume)) tracks.push('clip-audio');
  return tracks;
}

/** One placement and one creative. Do not serialize the campaign, including
 * asset keys, source URLs, unused variants, private notes or performance. */
export function campaignEditPlan(c: Campaign, media: SceneMedia, variant?: string, withTitles = false): EditPlan {
  if (c.kind === 'still') throw new Error('Choose a video or animation to download an editing kit.');
  const { w: width, h: height } = FORMATS[c.format];
  const { name, accent, base, ink, face } = c.brand;
  const scenes = timeline(c).map(({ shot, start, length }) => {
    const layer = media.layers.get(shot.media);
    const range = layer && layer instanceof HTMLVideoElement ? clipRange(shot, layer.duration) : null;
    return {
      startSec: start,
      headline: shot.headline,
      body: shot.body,
      ...(range && {
        source: {
          offsetSec: range.start,
          endSec: Math.min(range.end, range.start + length),
          rate: 1,
          loop: length > range.length,
        },
      }),
    };
  });
  const audio: EditPlan['audio'] = {};
  for (const track of audibleStems(c)) audio[track] = () => media.mix(c, track);
  return {
    info: editCopy(c),
    variant,
    width,
    height,
    frames: c.duration * FPS,
    scenes,
    audio,
    brand: { name, accent, base, ink, face, action: c.cta, market: c.market ?? '', alt: c.alt },
    captions: captionsFor(c),
    captionTiming:
      c.captionTrack && captionTranscript(c.captionTrack.cues) === c.narration
        ? 'edited cues'
        : 'estimated from transcript',
    pictureNotes: withTitles
      ? 'Designed crop, tint and product motion. Each matching PNG holds the logo, copy, action and required wording, without animated entrances. Subtitles stay separate.'
      : 'Full-frame setting and product motion. Added copy, logo, tint, borders and captions are omitted.',
    titleLayer: withTitles
      ? (ctx, frame) => {
          const issues = paint(ctx, c, media.layers, frame / FPS, { layer: 'titles' });
          if (issues.length) throw new Error(issues.join(' '));
        }
      : undefined,
    async draw(ctx, frame) {
      const time = frame / FPS;
      await media.seek(c, time);
      const errors = paint(ctx, c, media.layers, time, withTitles ? { layer: 'picture' } : { clean: true });
      if (errors.length) throw new Error(errors.join(' '));
    },
  };
}

export async function campaignEditingKit(
  {
    campaign,
    client,
    assets,
    signal,
    report,
  }: Pick<RenderOpts, 'campaign' | 'client' | 'assets' | 'signal' | 'report'>,
  variant?: string,
  withTitles = false,
) {
  report(0, 'Loading selected scenes');
  const c = {
    ...campaign,
    brand: withTitles ? campaign.brand : { ...campaign.brand, logo: null },
    voice: campaign.voice?.volume ? campaign.voice : null,
    soundtrack: campaign.soundtrack?.volume ? campaign.soundtrack : null,
  };
  const media = await SceneMedia.load(c, assets, client.source, true, signal);
  try {
    return await openreelBundle(campaignEditPlan(c, media, variant, withTitles), signal, report);
  } finally {
    media.dispose();
  }
}
