/**
 * Caption word timings on the master timeline (D-14, D-15, D-21).
 *
 * The baseline is decided here, once, for both the renderer and the timing API: flite phone alignment of the narration
 * actually mixed, a proportional estimate over the measured speech span, or a stored paid-provider transcript. Editor
 * edits only apply while their basis still matches, so a changed narration, take, timing or route drops them rather
 * than drawing stale words.
 */
import type { CaptionWord } from '../src/types/media';
import type { CaptionTimings, StoryboardScene } from '../src/types/pipeline';
import { alignWithFlite, captionTokens, estimateWordTimings, placeOnMaster, type AlignmentResult } from './captionAlign';
import { measureSavedPlacement, sceneSpeed, type AudioPlacement } from './headlessAudio';
import type { NarrationTimeline } from '../src/utils/narrationTimeline';
import { narrationRevision, normaliseNarration, sha256Canonical } from './provenance/revisions';

export type CaptionBaseline =
  | {
    available: true; words: CaptionWord[]; source: 'flite' | 'provider' | 'estimated'; provider?: 'deepgram' | 'elevenlabs';
    /** Some words are estimates only because a flite run failed (not because alignment was poor); worth retrying. */
    alignFailed?: true;
  }
  | { available: false; reason: 'no_storyboard' | 'no_narration' | 'provider_pending' };

const byNumber = (scenes: readonly StoryboardScene[]): StoryboardScene[] => [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

/** What the timings were aligned to. Excludes kineticText and every visual field: those cannot move a spoken word. */
export function captionBasis(input: {
  scenes: readonly StoryboardScene[];
  voiceover: { id: number; fingerprint: string | null } | null;
  ttsProvider: string | null;
  captionsRoute: string;
  /** Generated clips the narration comes from; the key is absent otherwise, so older bases keep their hash. */
  clipVersionIds?: readonly number[] | null;
}): string {
  return sha256Canonical({
    v: 'caption-basis-1',
    scenes: byNumber(input.scenes).map((s) => [s.sceneNumber, s.startSec, s.endSec, normaliseNarration(s.voiceover)]),
    voiceover: input.voiceover ? { id: input.voiceover.id, fingerprint: input.voiceover.fingerprint } : null,
    ttsProvider: input.ttsProvider,
    captionsRoute: input.captionsRoute,
    ...(input.clipVersionIds ? { clips: [...input.clipVersionIds] } : {}),
  });
}

/**
 * The basis when a take's own word timings set the clock. The storyboard's times and the voice and caption routing are
 * left out: none of them can move a word of a take that already has its words.
 */
export function timelineCaptionBasis(input: { scenes: readonly StoryboardScene[]; voiceover: { id: number; fingerprint: string | null } }): string {
  return sha256Canonical({
    v: 'caption-basis-2',
    voiceoverVersionId: input.voiceover.id,
    voiceoverFingerprint: input.voiceover.fingerprint,
    narration: narrationRevision(input.scenes),
  });
}

/** The words a take already has, as a caption baseline: nothing to align and nothing to pay for. */
export function timelineBaseline(timeline: NarrationTimeline): Extract<CaptionBaseline, { available: true }> {
  const source = timeline.source === 'flite' || timeline.source === 'estimated' ? timeline.source : 'provider';
  return { available: true, words: timeline.words, source };
}

export async function computeCaptionBaseline(input: {
  scenes: readonly StoryboardScene[];
  placement: AudioPlacement | null;
  voiceoverPath: string | null;
  voiceoverIsStudio: boolean;
  captionsRoute: string;
  stored: CaptionTimings | undefined;
  basis: string;
  align?: (text: string, opts?: { signal?: AbortSignal }) => Promise<AlignmentResult | null>;
  signal?: AbortSignal;
}): Promise<CaptionBaseline> {
  const { stored, basis, signal } = input;
  const scenes = byNumber(input.scenes);
  if (scenes.length === 0) return { available: false, reason: 'no_storyboard' };
  if (!scenes.some((s) => s.voiceover.trim())) return { available: false, reason: 'no_narration' };

  if (input.captionsRoute !== 'studio') {
    if (stored?.baselineSource === 'provider' && stored.basis === basis && stored.baseline?.length) {
      return { available: true, words: stored.baseline, source: 'provider', ...(stored.provider ? { provider: stored.provider } : {}) };
    }
    return { available: false, reason: 'provider_pending' };
  }

  if (input.placement?.kind === 'clips') {
    const spans = new Map(input.placement.scenes.map((s) => [s.sceneNumber, s]));
    const spoken = scenes.filter((s) => s.voiceover.trim());
    const words = spoken.flatMap((scene) => {
      const span = spans.get(scene.sceneNumber) ?? scene;
      return estimateWordTimings(captionTokens(scene.voiceover), span.startSec, span.endSec);
    });
    return { available: true, words, source: 'estimated' };
  }

  const align = input.align ?? ((text, opts) => alignWithFlite(text, opts));
  const durationSec = scenes[scenes.length - 1].endSec;
  const saved = input.placement?.kind === 'saved' || (input.placement === null && Boolean(input.voiceoverPath));

  if (!saved) {
    const slots = new Map((input.placement?.kind === 'per-scene' ? input.placement.scenes : []).map((slot) => [slot.sceneNumber, slot]));
    const words: CaptionWord[] = [];
    let allAligned = true;
    let alignFailed = false;
    for (const scene of scenes) {
      if (!scene.voiceover.trim()) continue;
      const aligned = await align(scene.voiceover, { signal });
      if (!aligned) alignFailed = true;
      const known = slots.get(scene.sceneNumber);
      const slotSec = scene.endSec - scene.startSec;
      const lastEnd = aligned?.words.length ? aligned.words[aligned.words.length - 1].end : slotSec;
      const speechSec = known?.speechSec ?? lastEnd;
      const speed = known?.speed ?? sceneSpeed(speechSec, slotSec);
      if (aligned && aligned.source === 'flite') {
        words.push(...placeOnMaster(aligned.words, { offsetSec: scene.startSec, speed, leadTrimSec: 0 }));
      } else {
        allAligned = false;
        words.push(...estimateWordTimings(captionTokens(scene.voiceover), scene.startSec, scene.startSec + Math.min(slotSec, speechSec / speed)));
      }
    }
    return { available: true, words, source: allAligned ? 'flite' : 'estimated', ...(alignFailed ? { alignFailed: true as const } : {}) };
  }

  const placement = input.placement?.kind === 'saved'
    ? input.placement
    : await measureSavedPlacement(input.voiceoverPath as string, durationSec, signal);
  const text = scenes.map((s) => s.voiceover.trim()).filter(Boolean).join(' ');
  let alignFailed = false;
  if (input.voiceoverIsStudio) {
    const aligned = await align(text, { signal });
    if (aligned && aligned.source === 'flite') {
      return {
        available: true, source: 'flite',
        words: placeOnMaster(aligned.words, { offsetSec: 0, speed: placement.speed, leadTrimSec: placement.leadTrimSec }),
      };
    }
    alignFailed = aligned === null;
  }
  return {
    available: true, source: 'estimated', words: estimateWordTimings(captionTokens(text), placement.voicedStartSec, placement.voicedEndSec),
    ...(alignFailed ? { alignFailed: true as const } : {}),
  };
}

/**
 * Whether the narration a render will mix is the same take every time: a saved voiceover version, or the free local
 * studio voice. A paid voice with no saved voiceover is synthesized fresh on each render, so its words (and therefore
 * any timing edits made against them) cannot carry over, even though the basis stays the same.
 */
export function takeReproducible(input: { hasSavedVoiceover: boolean; voiceRoute: string }): boolean {
  return input.hasSavedVoiceover || input.voiceRoute === 'studio';
}

/**
 * Editor words win only while their basis is current, they cover exactly the baseline's words, and the take is
 * reproducible (a changed take drops edits).
 */
export function effectiveCaptionWords(
  timings: CaptionTimings | undefined, basis: string, baseline: CaptionBaseline, opts: { reproducible?: boolean } = {},
): CaptionWord[] | undefined {
  if (!baseline.available) return undefined;
  if (opts.reproducible === false) return baseline.words;
  const edited = timings?.edited;
  if (edited && edited.basis === basis && edited.words.length === baseline.words.length) return edited.words;
  return baseline.words;
}

/** Timings a render stores: its own baseline, plus the editor's edits only when they still describe this take. */
export function carriedCaptionTimings(rendered: CaptionTimings, stored: CaptionTimings | undefined, reproducible: boolean): CaptionTimings {
  return { ...rendered, ...(reproducible && stored?.edited ? { edited: stored.edited } : {}) };
}

/** Timing-API cache key: the basis plus the stored transcript, so a re-render's new provider words are never served stale. */
export function baselineCacheKey(prefix: string, stored: CaptionTimings | undefined): string {
  return `${prefix}|${sha256Canonical({ basis: stored?.basis ?? null, baseline: stored?.baseline ?? null })}`;
}

/** The basis a render computes. A generated (paid) voiceover has no version yet, so its provider name stands in. */
export function renderCaptionBasis(input: {
  scenes: readonly StoryboardScene[];
  voiceover: { id: number; fingerprint: string | null; provider: string } | null;
  routing: { voiceover: string; captions: string };
  clipVersionIds?: readonly number[] | null;
}): string {
  return captionBasis({
    scenes: input.scenes,
    ...(input.clipVersionIds ? { clipVersionIds: input.clipVersionIds } : {}),
    voiceover: input.voiceover ? { id: input.voiceover.id, fingerprint: input.voiceover.fingerprint } : null,
    ttsProvider: input.clipVersionIds ? 'generated-clips' : input.voiceover ? input.voiceover.provider : input.routing.voiceover,
    captionsRoute: input.routing.captions,
  });
}

/**
 * A stored provider transcript can be reused only while the audio it transcribed is reproducible: a saved voiceover
 * take or deterministic local synthesis. A freshly generated paid voiceover is a new take every render.
 */
export function providerBaselineReusable(input: {
  stored: CaptionTimings | undefined;
  basis: string;
  captionsRoute: string;
  hasSavedVoiceover: boolean;
  voiceRoute: string;
}): boolean {
  const { stored } = input;
  if (input.captionsRoute === 'studio') return false;
  if (!takeReproducible(input)) return false;
  return stored?.baselineSource === 'provider' && stored.basis === input.basis && Boolean(stored.baseline?.length);
}

/** Render-time caption words stored on a master version (job handler), capped so version rows stay small. */
export const MAX_STORED_CAPTION_WORDS = 2000;

const isCaptionWord = (word: unknown): word is CaptionWord => {
  const w = word as Partial<CaptionWord> | null;
  return typeof w === 'object' && w !== null && typeof w.text === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end);
};

/**
 * The caption words a studio render actually burned in, as recorded on its version: an array, null when the render drew
 * no timed words, or 'not_recorded' for masters rendered before the words were stored (or with malformed details).
 */
export function storedCaptionWords(details: Record<string, unknown>): CaptionWord[] | null | 'not_recorded' {
  if (!('captionWordsUsed' in details)) return 'not_recorded';
  const words = details.captionWordsUsed;
  if (words === null) return null;
  if (!Array.isArray(words) || words.length > MAX_STORED_CAPTION_WORDS || !words.every(isCaptionWord)) return 'not_recorded';
  return words.map((w) => ({ text: w.text, start: w.start, end: w.end }));
}
