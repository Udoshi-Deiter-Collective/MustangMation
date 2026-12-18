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
import { normaliseNarration, sha256Canonical } from './provenance/revisions';

export type CaptionBaseline =
  | { available: true; words: CaptionWord[]; source: 'flite' | 'provider' | 'estimated'; provider?: 'deepgram' | 'elevenlabs' }
  | { available: false; reason: 'no_storyboard' | 'no_narration' | 'provider_pending' };

const byNumber = (scenes: readonly StoryboardScene[]): StoryboardScene[] => [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

/** What the timings were aligned to. Excludes kineticText and every visual field: those cannot move a spoken word. */
export function captionBasis(input: {
  scenes: readonly StoryboardScene[];
  voiceover: { id: number; fingerprint: string | null } | null;
  ttsProvider: string | null;
  captionsRoute: string;
}): string {
  return sha256Canonical({
    v: 'caption-basis-1',
    scenes: byNumber(input.scenes).map((s) => [s.sceneNumber, s.startSec, s.endSec, normaliseNarration(s.voiceover)]),
    voiceover: input.voiceover ? { id: input.voiceover.id, fingerprint: input.voiceover.fingerprint } : null,
    ttsProvider: input.ttsProvider,
    captionsRoute: input.captionsRoute,
  });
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

  const align = input.align ?? ((text, opts) => alignWithFlite(text, opts));
  const durationSec = scenes[scenes.length - 1].endSec;
  const saved = input.placement?.kind === 'saved' || (input.placement === null && Boolean(input.voiceoverPath));

  if (!saved) {
    const slots = new Map((input.placement?.kind === 'per-scene' ? input.placement.scenes : []).map((slot) => [slot.sceneNumber, slot]));
    const words: CaptionWord[] = [];
    let allAligned = true;
    for (const scene of scenes) {
      if (!scene.voiceover.trim()) continue;
      const aligned = await align(scene.voiceover, { signal });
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
    return { available: true, words, source: allAligned ? 'flite' : 'estimated' };
  }

  const placement = input.placement?.kind === 'saved'
    ? input.placement
    : await measureSavedPlacement(input.voiceoverPath as string, durationSec, signal);
  const text = scenes.map((s) => s.voiceover.trim()).filter(Boolean).join(' ');
  if (input.voiceoverIsStudio) {
    const aligned = await align(text, { signal });
    if (aligned && aligned.source === 'flite') {
      return {
        available: true, source: 'flite',
        words: placeOnMaster(aligned.words, { offsetSec: 0, speed: placement.speed, leadTrimSec: placement.leadTrimSec }),
      };
    }
  }
  return { available: true, source: 'estimated', words: estimateWordTimings(captionTokens(text), placement.voicedStartSec, placement.voicedEndSec) };
}

/** Editor words win only while their basis is current and they cover exactly the baseline's words. */
export function effectiveCaptionWords(timings: CaptionTimings | undefined, basis: string, baseline: CaptionBaseline): CaptionWord[] | undefined {
  if (!baseline.available) return undefined;
  const edited = timings?.edited;
  if (edited && edited.basis === basis && edited.words.length === baseline.words.length) return edited.words;
  return baseline.words;
}

/** The basis a render computes. A generated (paid) voiceover has no version yet, so its provider name stands in. */
export function renderCaptionBasis(input: {
  scenes: readonly StoryboardScene[];
  voiceover: { id: number; fingerprint: string | null; provider: string } | null;
  routing: { voiceover: string; captions: string };
}): string {
  return captionBasis({
    scenes: input.scenes,
    voiceover: input.voiceover ? { id: input.voiceover.id, fingerprint: input.voiceover.fingerprint } : null,
    ttsProvider: input.voiceover ? input.voiceover.provider : input.routing.voiceover,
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
  if (!input.hasSavedVoiceover && input.voiceRoute !== 'studio') return false;
  return stored?.baselineSource === 'provider' && stored.basis === input.basis && Boolean(stored.baseline?.length);
}
