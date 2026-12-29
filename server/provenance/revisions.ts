/**
 * Artifact revisions and job fingerprints (PROV-01..03, JOB-04).
 *
 * Phase 2 only has a per-run version counter, so a "revision" here is a SHA-256 over canonical JSON of a small,
 * explicitly selected field tuple. Selection is the whole point (D-13 selective invalidation):
 *   - narration:  scene voiceover text only (whitespace-normalised). Edits reset the voiceover and the master.
 *   - captions:   kineticText, highlightWords, graphicLabels. Edits reset only the master.
 *   - visuals:    timing, templates, visual fields, format, title, non-voice audio direction. Edits reset only the master.
 *   - storyboard approval: structure only (format, scene numbers, timing), matching today's Stage 3 behaviour where
 *     text edits keep the approval; the full storyboard revision covers every field except revisionNote.
 *   - voiceover fingerprint: all narration plus provider-relevant settings (D-14, whole-WAV invalidation).
 * Every composition carries a version tag so a future change to it can never collide with older hashes.
 */
import { createHash } from 'node:crypto';
import type { AudioDirection, ProductionRun, StoryboardScene, VideoFormat } from '../../src/types/pipeline';
import type { JobKind } from '../../src/types/jobs';
import type { CaptionWord } from '../../src/types/media';
import { canonicalJson } from '../../src/utils/itemFields';
import { LEGACY_WORKSPACE_ID, workspaceId } from '../db/workspaceScope';
import { isNarrationEngine, type NarrationEngine, type RenderEngine } from '../masterEncoder';

export const REVISION_RE = /^[a-f0-9]{64}$/;

export function sha256Canonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export interface SceneNarrationHash { sceneNumber: number; hash: string }

export function normaliseNarration(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const byNumber = (scenes: readonly StoryboardScene[]): StoryboardScene[] => [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

export function sceneNarrationHashes(scenes: readonly StoryboardScene[]): SceneNarrationHash[] {
  return byNumber(scenes).map((s) => ({ sceneNumber: s.sceneNumber, hash: sha256Canonical(normaliseNarration(s.voiceover)) }));
}

/** Scene numbers whose narration differs from the recorded hashes, including added and removed scenes. */
export function changedNarrationScenes(before: readonly SceneNarrationHash[], scenes: readonly StoryboardScene[]): number[] {
  const prior = new Map(before.map((h) => [h.sceneNumber, h.hash]));
  const now = new Map(sceneNarrationHashes(scenes).map((h) => [h.sceneNumber, h.hash]));
  const changed = new Set<number>();
  for (const [n, hash] of now) if (prior.get(n) !== hash) changed.add(n);
  for (const n of prior.keys()) if (!now.has(n)) changed.add(n);
  return [...changed].sort((a, b) => a - b);
}

export function narrationRevision(scenes: readonly StoryboardScene[]): string {
  return sha256Canonical({ v: 'narration-1', scenes: byNumber(scenes).map((s) => [s.sceneNumber, normaliseNarration(s.voiceover)]) });
}

export interface VoiceoverSettings {
  provider: 'studio' | 'gemini' | 'elevenlabs';
  voice: string;
  style: string;
  model: string | null;
  elevenLabsVoiceId: string | null;
}

export function voiceoverFingerprint(scenes: readonly StoryboardScene[], s: VoiceoverSettings): string {
  const gemini = s.provider === 'gemini';
  const studio = s.provider === 'studio';
  return sha256Canonical({
    v: 'voiceover-1',
    narration: sceneNarrationHashes(scenes),
    provider: s.provider,
    model: studio ? null : s.model,
    voice: gemini ? s.voice : null,
    style: gemini ? s.style : null,
    voiceId: s.provider === 'elevenlabs' ? s.elevenLabsVoiceId : null,
  });
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * Editor-saved word timings join the hash only when they exist (key absent otherwise), so every revision computed
 * before the timing editor stays byte-identical. Authorship (by/at) is deliberately not hashed.
 */
export function captionRevision(
  scenes: readonly StoryboardScene[],
  edited?: { basis: string; words: readonly CaptionWord[] } | null,
): string {
  const base = {
    v: 'captions-1',
    scenes: byNumber(scenes).map((s) => [s.sceneNumber, s.kineticText, s.highlightWords, s.graphicLabels ?? null]),
  };
  return sha256Canonical(edited
    ? { ...base, timings: { basis: edited.basis, words: edited.words.map((w) => [w.text, round3(w.start), round3(w.end)]) } }
    : base);
}

export function visualRevision(input: { format: VideoFormat; title: string; audioDirection: AudioDirection | undefined; scenes: readonly StoryboardScene[] }): string {
  const direction = input.audioDirection
    ? (({ voiceName: _voiceName, voicePersona: _voicePersona, ...rest }) => rest)(input.audioDirection)
    : null;
  return sha256Canonical({
    v: 'visuals-1',
    format: input.format,
    title: input.title,
    audioDirection: direction,
    scenes: byNumber(input.scenes).map((s) => [s.sceneNumber, s.startSec, s.endSec, s.visualTemplate, s.visualAction, s.hasFace, s.assetPrompt, s.audioSfx, ...(s.panel || s.camera ? [s.panel?.id ?? null, s.camera ?? null, ...(s.motionDirection || s.comicEffect || s.motionVersion ? [s.motionDirection??null,s.comicEffect??null,s.motionVersion??0]:[])] : [])]),
  });
}

export function storyboardRevision(format: VideoFormat, scenes: readonly StoryboardScene[]): string {
  return sha256Canonical({
    v: 'storyboard-1',
    format,
    scenes: byNumber(scenes).map(({ revisionNote: _revisionNote, ...rest }) => rest),
  });
}

export function storyboardApprovalRevision(format: VideoFormat, scenes: readonly StoryboardScene[]): string {
  if (scenes.some(s => s.panel || s.camera)) return storyboardRevision(format, scenes);
  return sha256Canonical({ v: 'storyboard-approval-1', format, scenes: byNumber(scenes).map((s) => [s.sceneNumber, s.startSec, s.endSec]) });
}

export type MasterVoiceoverInput =
  | { versionId: number; fingerprint: string }
  | { pending: string }
  | { local: { provider: 'studio' | 'gemini' | 'elevenlabs' } }
  | { clips: true };

export interface MasterInputs {
  storyboard: string;
  captions: string;
  visuals: string;
  narration: string;
  voiceover: MasterVoiceoverInput;
  captionProvider: 'studio' | 'deepgram' | 'elevenlabs';
  /** Clip version per scene, only for a master assembled from generated video; absent otherwise so older hashes stand. */
  clips?: [sceneNumber: number, versionId: number][];
  /** Version of the generated film used as the picture; absent otherwise, for the same reason. */
  video?: number;
  /** Set when the voiceover take's word timings set the master's length and cuts; absent otherwise, for the same reason. */
  clock?: 'narration-1';
  /** Set when the compositor, or Remotion before it, makes the master; absent for the canvas renderer, for the same reason. */
  engine?: NarrationEngine;
}

const MAX_TAKE_WORDS = 2000;
const TAKE_TIMING_SOURCES: readonly unknown[] = ['provider', 'transcript', 'flite', 'pauses', 'estimated'];
const isTime = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Whether narrationClock's storedTakeWords would read these details. Repeated here because that module depends on this
 * one; revisions.test.ts holds the two together.
 */
function hasTakeWords(details: Record<string, unknown>): boolean {
  const { words, timingSource, leadTrimSec } = details;
  return Array.isArray(words) && words.length > 0 && words.length <= MAX_TAKE_WORDS
    && words.every((word: unknown) => {
      const w = word as { text?: unknown; start?: unknown; end?: unknown } | null;
      return typeof w === 'object' && w !== null && typeof w.text === 'string' && isTime(w.start) && isTime(w.end);
    })
    && TAKE_TIMING_SOURCES.includes(timingSource) && isTime(leadTrimSec);
}

export type MasterBuild = Pick<MasterInputs, 'clock' | 'engine'>;

/**
 * The one place that decides how a master is built. An existing master is judged by what it recorded, so one made
 * before the narration clock never gains it, and changing RENDER_ENGINE never puts one out of date. A render about to
 * run (`masterDetails` null) is decided by its take and by `engine`, the renderer it will use.
 */
export function masterBuild(input: {
  voiceoverDetails: Record<string, unknown> | null; masterDetails: Record<string, unknown> | null; engine?: RenderEngine;
}): MasterBuild {
  const onNarration = input.masterDetails
    ? input.masterDetails.clock === 'narration-1'
    : input.voiceoverDetails !== null && hasTakeWords(input.voiceoverDetails);
  const engine = input.masterDetails ? input.masterDetails.engine : input.engine;
  return { ...(onNarration ? { clock: 'narration-1' } : {}), ...(isNarrationEngine(engine) ? { engine } : {}) };
}

/** A new take of the voiceover (different versionId) invalidates the master even when its fingerprint is unchanged. */
export function masterInputRevision(inputs: MasterInputs): string {
  return sha256Canonical({ v: 'master-input-1', ...inputs });
}

/**
 * The dedup key of a job. It is scoped to the current account workspace, so equal inputs in two accounts (every account
 * starts with its own Topic 013) never share a job. The original library keeps its unscoped hash, so its existing
 * fingerprints and version rows stay valid.
 */
export function jobFingerprint(kind: JobKind, topicCode: string, inputs: unknown): string {
  const scope = workspaceId();
  return sha256Canonical(scope === LEGACY_WORKSPACE_ID ? { v: 1, kind, topicCode, inputs } : { v: 1, kind, topicCode, inputs, workspaceId: scope });
}

export interface RunRevisions {
  storyboard: string;
  storyboardApproval: string;
  narration: string;
  captions: string;
  visuals: string;
  sceneNarration: SceneNarrationHash[];
}

export function runRevisions(run: ProductionRun, title: string): RunRevisions | null {
  const scenes = run.stage3?.scenes;
  if (!scenes) return null;
  return {
    storyboard: storyboardRevision(run.format, scenes),
    storyboardApproval: storyboardApprovalRevision(run.format, scenes),
    narration: narrationRevision(scenes),
    captions: captionRevision(scenes, run.stage4?.captionTimings?.edited ?? null),
    visuals: visualRevision({ format: run.format, title, audioDirection: run.stage4?.audioDirection, scenes }),
    sceneNarration: sceneNarrationHashes(scenes),
  };
}

export function shortRevision(revision: string): string {
  return revision.slice(0, 8);
}
