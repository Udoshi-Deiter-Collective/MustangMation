/**
 * What a presenter video is made from: the current voiceover take exactly as the master plays it, and the one image the
 * editor uploaded. The run names both, but any editor can write the run, so each is checked against its stored version.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProductionRun } from '../../../src/types/pipeline';
import {
  MAX_VIDEO_STRETCH, clock as seconds, presenterProblem, type PresenterModelId, type VideoProviderReadiness,
} from '../../../src/utils/wholeVideo';
import { probeClip, type ClipMediaInfo } from '../../clipMedia';
import type { Sql } from '../../db/pool';
import { fitVoiceover } from '../../headlessAudio';
import { pcmToWav } from '../../providerClient';
import { getVersion, type ArtifactVersionRecord } from '../../provenance/artifacts';
import type { TakeClock } from '../../provenance/wholeVideo';
import { resolveArtifactFilePath } from '../../storage';
import type { PresenterRequest } from '../../videoProviders/types';
import { jobError } from '../errors';

const SAMPLE_RATE = 48_000;
const RESOLUTION = '1080p';
const CONTENT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** The film arrived and was paid for, but cannot be used. Asking the provider again would only fetch the same film. */
export class PresenterFilmUnusable extends Error {
  readonly statusCode = 422;
  /** Written for the editor, so the job may show it. */
  readonly safeMessage = true;
  constructor(message: string) {
    super(message);
    this.name = 'PresenterFilmUnusable';
  }
}

interface StoredImage { bytes: Buffer; ext: string; contentType: string; sha256: string }

/** Null unless the run's image is this topic's current one and its file still holds the bytes that were checked at upload. */
async function storedImage(sql: Sql, topicCode: string, run: ProductionRun, dataDir?: string): Promise<StoredImage | null> {
  const chosen = run.stage4?.presenterImage;
  const version = chosen ? await getVersion(sql, chosen.versionId) : null;
  if (!chosen || version?.kind !== 'presenter_image' || version.topicCode !== topicCode || version.status !== 'active') return null;
  const ext = path.extname(version.filename).slice(1);
  if (version.details.sha256 !== chosen.sha256 || !Object.hasOwn(CONTENT_TYPES, ext)) return null;
  const bytes = await readIfPresent(resolveArtifactFilePath(topicCode, version.filename, dataDir));
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== chosen.sha256) return null;
  return { bytes, ext, contentType: CONTENT_TYPES[ext], sha256: chosen.sha256 };
}

async function readIfPresent(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file);
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return null;
    throw err;
  }
}

/** The take's file, or null when it is missing, so that is said before anything is queued. */
async function takeFile(topicCode: string, take: ArtifactVersionRecord | null, dataDir?: string): Promise<string | null> {
  if (!take) return null;
  const file = resolveArtifactFilePath(topicCode, take.filename, dataDir);
  return fs.access(file).then(() => file, () => null);
}

export interface PresenterSource {
  model: PresenterModelId;
  durationSec: number;
  /** Any change here is another purchase. */
  fingerprintInputs: Record<string, unknown>;
  /** Frozen on the job, and copied to the film's details. */
  params: Record<string, unknown>;
  takePath: string;
  speed: number;
  image: StoredImage;
}

export interface PresenterTopic { sql: Sql; topicCode: string; run: ProductionRun; clock: TakeClock; ready: VideoProviderReadiness; dataDir?: string }

/** Throws presenterProblem's sentence when something is missing. Reads only: nothing is uploaded or bought. */
export async function presenterSource({ sql, topicCode, run, clock, ready, dataDir }: PresenterTopic, model: PresenterModelId): Promise<PresenterSource> {
  const { voiceover, timeline } = clock;
  const takePath = await takeFile(topicCode, voiceover, dataDir);
  const image = await storedImage(sql, topicCode, run, dataDir);
  const narration = takePath && timeline;
  const problem = presenterProblem(model, {
    narrationSec: narration ? timeline.durationSec : null, timingSource: narration ? timeline.source : null, hasImage: image !== null,
  }, ready);
  if (problem || !narration || !voiceover || !image) throw jobError(400, 'VALIDATION', problem ?? 'The presenter video cannot be made yet.');
  const { durationSec, speed } = timeline;
  return {
    model, durationSec, speed, takePath, image,
    fingerprintInputs: {
      kind: 'presenter', model, voiceoverVersionId: voiceover.id, voiceoverFingerprint: voiceover.fingerprint, imageHash: image.sha256, resolution: RESOLUTION,
    },
    params: {
      model, durationSec, pictureKind: 'presenter', imageHash: image.sha256, voiceoverVersionId: voiceover.id, timing: 'narration', totalSec: durationSec,
      shots: [{ sceneNumber: timeline.scenes[0].sceneNumber, fromSec: 0, toSec: durationSec }],
    },
  };
}

/**
 * The narration alone, at the master's tempo and exactly as long as the master. The model makes the film as long as this
 * file, and the render stretches a film of another length, which would pull the lips off the words.
 */
async function narrationWav({ takePath, durationSec, speed }: PresenterSource, signal: AbortSignal): Promise<Buffer> {
  const { pcm } = await fitVoiceover(takePath, durationSec, signal, speed);
  const exact = Buffer.alloc(Math.round(durationSec * SAMPLE_RATE) * 2);
  pcm.copy(exact);
  return pcmToWav(exact, SAMPLE_RATE);
}

export async function presenterRequest(source: PresenterSource, signal: AbortSignal): Promise<PresenterRequest> {
  const { bytes, contentType, ext } = source.image;
  return {
    kind: 'presenter', model: source.model, seconds: source.durationSec,
    audio: { bytes: await narrationWav(source, signal), contentType: 'audio/wav' }, image: { bytes, contentType, ext },
  };
}

/** Reads the finished film, refusing one that is not a video or that the render could not fit to the narration. */
export async function probePresenterFilm(file: string, narrationSec: number, signal: AbortSignal): Promise<ClipMediaInfo> {
  let media: ClipMediaInfo;
  try {
    media = await probeClip(file, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    throw new PresenterFilmUnusable('The studio could not read the finished presenter video. It was not used.');
  }
  const stretch = Math.max(media.durationSec / narrationSec, narrationSec / media.durationSec);
  if (stretch <= MAX_VIDEO_STRETCH) return media;
  throw new PresenterFilmUnusable(`The presenter video came back at ${seconds(media.durationSec)} seconds for a ${seconds(narrationSec)} second voiceover. It was not used.`);
}
