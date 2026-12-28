/**
 * What the composition may be given. The page that draws it runs in a browser that fetches whatever it is told to
 * (D-13), so media are named by key, their addresses arrive separately from the server or the app, and no storyboard
 * text that looks like an address is accepted.
 */
import { z } from 'zod';
import { currentTemplateId, GRAPHIC_LABEL_MAX_LENGTH } from '../data/visualTemplates';
import type { SceneVisualTemplate, StoryboardScene, VideoFormat } from '../types/pipeline';
import type { NarrationTimeline } from '../utils/narrationTimeline';

const MAX_SCENES = 32;
const MAX_WORDS = 2_000;
const MIN_DURATION_SEC = 27;
const MAX_DURATION_SEC = 68;

/** `data:` needs a media type, `;` or `,` after it: "Data: 76 of 77" is ordinary on-screen text. */
const ADDRESS = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|\/\/|data:(?:[a-z0-9.+-]+\/|[;,]))/i;
const onScreenText = (max: number) => z.string().max(max)
  .refine((text) => !ADDRESS.test(text), 'On-screen text cannot be a web address. Edit the text and try again.');

/** The render's own loopback asset server, or the app's download route. No dot segments, query or encoding. */
const SERVER_ASSET = /^http:\/\/127\.0\.0\.1:\d{1,5}\/a\/[0-9a-f]{48}\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const APP_ASSET = /^\/api\/media\/download\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const assetUrl = z.string().max(400)
  .refine((url) => SERVER_ASSET.test(url) || APP_ASSET.test(url), 'This media address is not allowed.');

const seconds = z.number().min(0).max(MAX_DURATION_SEC);
const sceneNumber = z.number().int().min(0).max(1_000);
const label = onScreenText(GRAPHIC_LABEL_MAX_LENGTH).optional();

const sceneSchema = z.object({
  panelUrl: assetUrl.optional(),
  camera: z.enum(['push','pull','still']).optional(),
  sceneNumber,
  comicEffect: z.string().max(10).optional(),
  kineticText: onScreenText(160),
  // Saved storyboards keep retired template names, so the name is translated here and never compared raw.
  visualTemplate: z.string().max(200).transform((id): SceneVisualTemplate => currentTemplateId(id) ?? 'metric-callout'),
  highlightWords: z.array(onScreenText(200)).max(50),
  graphicLabels: z.object({
    label, value: label, note: label, compareLabel: label, compareValue: label, compareNote: label, unit: label, footer: label,
  }).optional(),
});

const endsAfterStart = 'A time range ends before it starts.';
const timelineSchema = z.object({
  durationSec: z.number().min(MIN_DURATION_SEC).max(MAX_DURATION_SEC),
  scenes: z.array(z.object({ sceneNumber, startSec: seconds, endSec: seconds })
    .refine((scene) => scene.endSec >= scene.startSec, endsAfterStart)).min(1).max(MAX_SCENES),
  words: z.array(z.object({ text: onScreenText(160), start: seconds, end: seconds })
    .refine((word) => word.end >= word.start, endsAfterStart)).max(MAX_WORDS),
});

const inputObject = z.object({
  format: z.enum(['crosspost-65s', 'rapid-30s']),
  title: onScreenText(200),
  includeBrandMark: z.boolean(),
  /** Safe-zone and caption-band outlines; the app's preview only. */
  guides: z.boolean().optional(),
  timeline: timelineSchema,
  scenes: z.array(sceneSchema).min(1).max(MAX_SCENES),
  picture: z.object({
    key: z.literal('picture'), durationSec: z.number().positive().max(600), playbackRate: z.number().min(0.25).max(4),
  }).nullable(),
  audio: z.object({ key: z.literal('audio') }).nullable(),
  // Not z.record(z.enum()): Zod 4 would then require both keys.
  assets: z.strictObject({ audio: assetUrl.optional(), picture: assetUrl.optional() }),
});

function assetsMatchMedia(
  props: Pick<z.output<typeof inputObject>, 'audio' | 'picture' | 'assets'>,
  ctx: { addIssue: (issue: { code: 'custom'; path: string[]; message: string }) => void },
): void {
  for (const key of ['audio', 'picture'] as const) {
    if ((props[key] !== null) === (props.assets[key] !== undefined)) continue;
    const message = props[key] ? `The ${key} has no address.` : `An address was given for ${key} the video does not use.`;
    ctx.addIssue({ code: 'custom', path: ['assets', key], message });
  }
}

const boxSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const toneSchema = z.enum(['accent', 'alert', 'text', 'muted']);
/** One drawn line of text, at a fixed place, for a scene's window. */
const placedText = z.object({
  sceneNumber, text: z.string().max(200), fontSize: z.number().positive(), box: boxSchema,
  showFromSec: seconds, hideAtSec: seconds, tone: toneSchema,
});

export const resolvedLayoutSchema = z.object({
  captions: z.array(z.object({
    startSec: seconds, endSec: seconds,
    lines: z.array(z.object({ text: z.string().max(1_200), fontSize: z.number().positive(), box: boxSchema })).min(1).max(2),
  })).max(MAX_WORDS),
  /** Figure values only: these are what file QA may count as the first proof. */
  stats: z.array(placedText).max(500),
  texts: z.array(placedText.extend({ kind: z.enum(['title', 'kinetic', 'label', 'note']) })).max(2_000).default([]),
  panels: z.array(z.object({
    sceneNumber, kind: z.enum(['card', 'curve']), box: boxSchema, tone: toneSchema, showFromSec: seconds, hideAtSec: seconds,
  })).max(500).default([]),
  brandMark: boxSchema.nullable().default(null),
  fonts: z.record(z.string().max(100), z.boolean()),
});

export const masterInputSchema = inputObject.superRefine(assetsMatchMedia);
/** The same props with the measured layout, which calculateMetadata or the preview adds. */
export const masterPropsSchema = inputObject.extend({ layout: resolvedLayoutSchema.optional() }).superRefine(assetsMatchMedia);

export type MasterInput = z.output<typeof masterInputSchema>;
export type MasterProps = z.output<typeof masterPropsSchema>;
export type ResolvedLayout = z.output<typeof resolvedLayoutSchema>;
export type Box = z.output<typeof boxSchema>;
export type Tone = z.output<typeof toneSchema>;
export type PlacedText = z.output<typeof placedText>;

/** Picks the fields the page needs. `assets` comes from the caller, never from the storyboard. Throws a ZodError. */
export function masterInputFromStoryboard(args: {
  scenes: readonly StoryboardScene[];
  panels?: string[];
  timeline: NarrationTimeline;
  title: string;
  format: VideoFormat;
  includeBrandMark: boolean;
  picture: { durationSec: number; playbackRate: number } | null;
  hasAudio: boolean;
  assets: Record<string, string>;
  guides?: boolean;
}): MasterInput {
  const { timeline, picture } = args;
  return masterInputSchema.parse({
    format: args.format,
    title: args.title,
    includeBrandMark: args.includeBrandMark,
    ...(args.guides === undefined ? {} : { guides: args.guides }),
    timeline: { durationSec: timeline.durationSec, scenes: timeline.scenes, words: timeline.words },
    scenes: args.scenes.map((scene,i) => ({
      ...(args.panels?.[i] ? {panelUrl:args.panels[i],camera:scene.camera ?? (i%2 ? 'pull' : 'push')} : {}),
      sceneNumber: scene.sceneNumber,
      ...(scene.comicEffect ? {comicEffect:scene.comicEffect} : {}),
      kineticText: scene.kineticText,
      visualTemplate: scene.visualTemplate,
      highlightWords: scene.highlightWords,
      ...(scene.graphicLabels ? { graphicLabels: scene.graphicLabels } : {}),
    })),
    picture: picture && { key: 'picture', durationSec: picture.durationSec, playbackRate: picture.playbackRate },
    audio: args.hasAudio ? { key: 'audio' } : null,
    assets: args.assets,
  });
}
