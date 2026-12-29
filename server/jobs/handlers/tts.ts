/**
 * Voiceover job handler (JOB-01, JOB-05, PROV-01, PROV-02; D-03, D-05, D-07, D-08, D-15, D-16).
 *
 * Synthesizes the run's current narration, saves it as a new numbered WAV (never overwriting an earlier take), stamps the
 * version with the per-scene narration baseline that drives stale-narration detection, and records the version on the run.
 * It only writes stage4.tts* fields: an existing master is left alone and its staleness is computed from provenance.
 *
 * The take is saved and made current with estimated word timings first; only then are better timings measured and
 * written over them (D-16), so nothing in that second step can lose audio that was paid for.
 */
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { CaptionWord } from '../../../src/types/media';
import type { ProductionRun, Stage4ProducerOutput, StoryboardScene, VideoFormat } from '../../../src/types/pipeline';
import { scriptTokens, type TimingSource } from '../../../src/utils/narrationTimeline';
import { buildStage4FromStoryboard } from '../../../src/utils/productionRun';
import type { FieldChange } from '../../../src/types/storage';
import type { Sql } from '../../db/pool';
import { applyWriteBatch, readItem } from '../../db/workspaceRepository';
import { getProductionSettings } from '../../adminSettings';
import { alignWithFlite, estimateWordTimings } from '../../captionAlign';
import { MAX_STORED_CAPTION_WORDS } from '../../captionTimings';
import { measureLeadTrim, measureSavedPlacement } from '../../headlessAudio';
import { logSwallowedError } from '../../logger';
import { timelineForTake } from '../../narrationClock';
import { runStage4TtsSynthesis } from '../../pipelineService';
import { providerError, transcribeCaptions } from '../../providerClient';
import { activateVersion, cancelVersion, completeVersion, failVersion, getVersion, reserveVersion, type ArtifactVersionRecord } from '../../provenance/artifacts';
import { currentVoiceoverSettings } from '../../provenance/chain';
import { narrationRevision, sceneNarrationHashes, voiceoverFingerprint, type VoiceoverSettings } from '../../provenance/revisions';
import { resolveArtifactFilePath } from '../../storage';
import { timeFromPauses } from '../../pauseAlign';
import { reconcileTranscript } from '../../wordTimings';
import type { JobConfig } from '../config';
import { jobError } from '../errors';
import type { JobRecord } from '../repository';
import { assertDrawableText } from '../textGuard';
import { ttsFingerprintInputs, ttsJobFingerprint } from '../ttsFingerprint';
import type { JobContext, JobHandler, JobHandlerResult, JobPrincipal, JobSubmitInput, PreparedJob, RecoveryDecision } from '../types';

const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const;
const NARRATION_REQUIRED = 'Add narration to the storyboard before generating a voiceover.';
const MAX_WRITE_ATTEMPTS = 3;
const INPUTS_CHANGED = 'The narration or voice settings changed after this voiceover was queued, so it was not generated. Generate the voiceover again.';
const TIMING_WARNING = 'The word timings could not be measured, so the captions are estimated. The voiceover itself is saved.';

/** Duration in seconds from a PCM WAV's RIFF/fmt/data headers; null when the bytes are not a readable WAV. */
export function wavDurationSec(buffer: Buffer): number | null {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 20 <= buffer.length) {
      byteRate = buffer.readUInt32LE(offset + 16);
    } else if (id === 'data') {
      if (!byteRate) return null;
      const available = Math.min(size, buffer.length - offset - 8);
      return Number((available / byteRate).toFixed(3));
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

export interface TtsHandlerDeps {
  sql: Sql;
  dataDir?: string;
  config: JobConfig;
  synthesize?: typeof runStage4TtsSynthesis;
  /** Test seam; production derives settings from admin routing. */
  settings?: (run: ProductionRun) => VoiceoverSettings;
  /** Test seams for the word timings: the captions route, the paid transcription and the local forced aligner. */
  captionsRoute?: () => string;
  transcribe?: typeof transcribeCaptions;
  align?: typeof alignWithFlite;
  pauses?: typeof timeFromPauses;
}

interface Timings { words: CaptionWord[]; timingSource: TimingSource; leadTrimSec: number; warning: boolean }

interface Loaded { run: ProductionRun; title: string }

async function load(sql: Sql, topicId: number): Promise<Loaded> {
  const topic = await readItem(sql, 'topic', topicId);
  const stored = await readItem(sql, 'run', topicId);
  const run = stored?.value as ProductionRun | null | undefined;
  if (!topic || topic.deleted || !run) throw jobError(404, 'VALIDATION', 'No production run found for this topic.');
  return { run, title: String((topic.value as { title?: unknown } | null)?.title ?? '') };
}

function narrationText(run: ProductionRun): string {
  const scenes = run.stage3?.scenes ?? [];
  const text = scenes.map((s) => s.voiceover).join(' ').trim();
  if (!text) throw jobError(400, 'VALIDATION', NARRATION_REQUIRED);
  if (text.length > 5000) throw jobError(400, 'VALIDATION', 'Narration must contain between 1 and 5,000 characters.');
  return text;
}

export function createTtsHandler(deps: TtsHandlerDeps): JobHandler {
  const { sql } = deps;
  const synthesize = deps.synthesize ?? runStage4TtsSynthesis;
  const settingsFor = deps.settings ?? currentVoiceoverSettings;
  const captionsRouteNow = deps.captionsRoute ?? (() => getProductionSettings().routing.captions);
  const transcribe = deps.transcribe ?? transcribeCaptions;
  const align = deps.align ?? alignWithFlite;
  const fromPauses = deps.pauses ?? timeFromPauses;

  async function prepare(input: JobSubmitInput, _principal: JobPrincipal): Promise<PreparedJob> {
    const { run } = await load(sql, input.topicId);
    const topic = await readItem(sql, 'topic', input.topicId);
    narrationText(run);
    await assertDrawableText(sql, deps.config.renderEngine, input.topicId, run);
    const scenes = run.stage3?.scenes ?? [];
    const base = settingsFor(run);
    const voice = input.voice && (VOICES as readonly string[]).includes(input.voice) ? input.voice : base.voice;
    const settings: VoiceoverSettings = { ...base, voice };
    const paid = settings.provider !== 'studio';
    const durationSec = Number(Math.max(scenes.reduce((m, s) => Math.max(m, s.endSec), 0), 1).toFixed(1));
    const topicCode = String((topic?.value as { topicCode?: unknown } | null)?.topicCode ?? '');
    const captionsRoute = captionsRouteNow();
    return {
      topicId: input.topicId,
      topicCode,
      sceneNumber: null,
      fingerprintInputs: ttsFingerprintInputs(voiceoverFingerprint(scenes, settings), settings.provider, captionsRoute),
      serialKey: `tts:${topicCode}`,
      paid,
      provider: paid ? settings.provider : null,
      // The provider is frozen here; run() refuses if the fingerprinted inputs changed and never re-reads the routing.
      params: { voice, durationSec, provider: settings.provider, captionsRoute },
      steps: ['queued', 'synthesizing', 'fitting', 'saving'],
    };
  }

  async function reuseSucceeded(job: JobRecord): Promise<boolean> {
    const id = job.result?.artifactVersionId;
    if (typeof id !== 'number') return false;
    const version = await getVersion(sql, id);
    if (!version || (version.status !== 'active' && version.status !== 'superseded')) return false;
    // A take from before word timings were stored cannot set the clock: let the submission make a new one.
    if (typeof version.details.timingSource !== 'string') return false;
    try {
      await fs.access(resolveArtifactFilePath(version.topicCode, version.filename, deps.dataDir));
    } catch {
      return false;
    }
    return version.status === 'active' || restoreVoiceover(job, version);
  }

  /**
   * WR-07: a dedup hit on a superseded take (switching back to an earlier voice) must make that take current again:
   * reporting success while the run and the active version still point at the newer take would render the wrong voice.
   * Reactivation is free; if it cannot be done the submission runs as a new job instead.
   */
  async function restoreVoiceover(job: JobRecord, version: ArtifactVersionRecord): Promise<boolean> {
    const r = (job.result ?? {}) as { generatedAt?: unknown; provider?: unknown; mimeType?: unknown; fingerprint?: unknown };
    const fingerprint = version.fingerprint ?? r.fingerprint;
    if (typeof r.generatedAt !== 'string' || typeof r.provider !== 'string' || typeof r.mimeType !== 'string' || typeof fingerprint !== 'string') {
      return false;
    }
    try {
      await recordOnRun(job.topicId, job.topicCode, {
        ttsGeneratedAt: r.generatedAt, ttsProvider: r.provider, ttsMimeType: r.mimeType,
        ttsFilename: version.filename, ttsVersionId: version.id, ttsFingerprint: fingerprint,
      });
      await activateVersion(sql, version.id);
      return true;
    } catch (err) {
      logSwallowedError(err, 'reactivating an earlier voiceover take failed; queueing a new job', { jobId: job.id, versionId: version.id });
      return false;
    }
  }

  async function recordOnRun(topicId: number, topicCode: string, fields: Record<string, string | number>): Promise<void> {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      const stored = await readItem(sql, 'run', topicId);
      const run = stored?.value as ProductionRun | null | undefined;
      if (!stored || !run) throw jobError(404, 'VALIDATION', 'No production run found for this topic.');
      let changes: FieldChange[];
      if (run.stage4) {
        const current = run.stage4 as unknown as Record<string, unknown>;
        changes = Object.entries(fields).map(([key, next]) => ({ field: `stage4.${key}`, base: current[key], next }));
      } else {
        const stage4: Stage4ProducerOutput = { ...buildStage4FromStoryboard(topicCode, run.stage3!), ...fields } as Stage4ProducerOutput;
        changes = [{ field: 'stage4', base: undefined, next: stage4 }];
      }
      const result = await applyWriteBatch(sql, [{ op: 'update', kind: 'run', id: topicId, baseVersion: stored.version, changes }], { atomic: true });
      const outcome = result.results[0];
      if (outcome.status === 'applied' || outcome.status === 'unchanged') return;
      if (outcome.status === 'rejected') throw jobError(409, 'RUN_CHANGED', outcome.error);
    }
    throw jobError(409, 'RUN_CHANGED', 'The run changed while the voiceover was being saved. Try again.');
  }

  /**
   * The best word timings available for a saved take, in raw-take seconds, in D-16 order. Any failure leaves an
   * estimate: the take is already current and is never given up for its timings.
   */
  async function measureTimings(ctx: JobContext, take: {
    file: string; audio: Buffer; text: string; durationSec: number; provider: string; captionsRoute: string | undefined;
    providerWords: CaptionWord[] | null;
  }): Promise<Timings> {
    const tokens = scriptTokens(take.text);
    const warn = (err: unknown): void => {
      // Names and categories only: a provider or parser message can quote the response body.
      const e = err as { name?: unknown; statusCode?: unknown; category?: unknown } | null;
      ctx.log.warn({ provider: take.provider, errorName: e?.name, status: e?.statusCode, category: e?.category }, 'word timings not measured');
    };
    let leadTrimSec = 0;
    let voiced = { start: 0, end: take.durationSec };
    try {
      leadTrimSec = await measureLeadTrim(take.file, ctx.signal);
      // A target longer than the take never speeds it up, so these are the take's own voiced bounds after the trim.
      const placed = await measureSavedPlacement(take.file, take.durationSec + 1, ctx.signal);
      const span = { start: leadTrimSec + placed.voicedStartSec, end: Math.min(take.durationSec, leadTrimSec + placed.voicedEndSec) };
      if (span.end > span.start) voiced = span;
    } catch (err) {
      warn(err);
    }
    const estimated = (warning: boolean): Timings => ({
      words: estimateWordTimings(tokens, voiced.start, voiced.end), timingSource: 'estimated', leadTrimSec, warning,
    });
    const timed = (words: CaptionWord[], timingSource: TimingSource): Timings => ({ words, timingSource, leadTrimSec, warning: false });

    // Free and local, so it stands in wherever no provider times the words.
    const measured = async (warning: boolean): Promise<Timings> => {
      try {
        const words = await fromPauses(take.file, tokens, voiced, { signal: ctx.signal });
        return words ? timed(words, 'pauses') : estimated(warning);
      } catch (err) {
        warn(err);
        return estimated(warning);
      }
    };

    try {
      if (take.provider === 'studio') {
        const aligned = await align(take.text, { signal: ctx.signal });
        return aligned?.source === 'flite' ? timed(aligned.words, 'flite') : estimated(aligned === null);
      }
      if (take.provider === 'elevenlabs') {
        return take.providerWords?.length === tokens.length ? timed(take.providerWords, 'provider') : await measured(true);
      }
      if (take.captionsRoute !== 'deepgram' && take.captionsRoute !== 'elevenlabs') return await measured(false);
      ctx.signal.throwIfAborted();
      const transcript = await transcribe(take.captionsRoute, take.audio, { signal: ctx.signal });
      await ctx.markSpent();
      const reconciled = reconcileTranscript(tokens, transcript);
      return reconciled ? timed(reconciled.words, 'transcript') : await measured(true);
    } catch (err) {
      warn(err);
      return measured(true);
    }
  }

  async function run(ctx: JobContext): Promise<JobHandlerResult> {
    const { job } = ctx;
    const dataDir = ctx.dataDir ?? deps.dataDir;
    const { run: current } = await load(sql, job.topicId);
    const text = narrationText(current);
    const scenes = current.stage3?.scenes ?? [];
    const voice = typeof job.params.voice === 'string' ? job.params.voice : 'Kore';
    const settings: VoiceoverSettings = { ...settingsFor(current), voice };
    const fingerprint = voiceoverFingerprint(scenes, settings);
    // Frozen at submit. A job queued before the route was frozen has none, and so never buys a transcription.
    const captionsRoute = typeof job.params.captionsRoute === 'string' ? job.params.captionsRoute : undefined;
    const provider = typeof job.params.provider === 'string' ? job.params.provider : settings.provider;
    // WR-02: synthesize exactly what was fingerprinted at submit. If narration, voice, provider or model changed while
    // the job waited, a newer job owns that input; paying for it here would duplicate it and mislabel `paid`.
    if (ttsJobFingerprint(job.topicCode, fingerprint, provider, captionsRoute) !== job.fingerprint) {
      throw jobError(409, 'NARRATION_STALE', INPUTS_CHANGED);
    }

    // Again here: a retry copies the old job without preparing it, and the title is not part of the fingerprint.
    await assertDrawableText(sql, deps.config.renderEngine, job.topicId, current);

    await ctx.setStep('synthesizing');
    const generated = await synthesize({ text, voice, style: settings.style, signal: ctx.signal, purpose: 'job', provider: settings.provider });
    // The paid call has returned: from here a failure must never resubmit it.
    if (job.paid) await ctx.markSpent();
    ctx.signal.throwIfAborted();

    await ctx.setStep('fitting');
    const audio = Buffer.from(generated.audioBase64, 'base64');
    const durationSec = wavDurationSec(audio);
    if (durationSec === null) {
      // Never activate a voiceover the renderer cannot read (P2 WR-07). The call is already marked spent, so this is
      // not retried automatically; nothing is saved or made current.
      ctx.log.warn({ mimeType: generated.mimeType, provider: generated.provider }, 'voiceover is not a readable WAV; not saved');
      throw providerError(502, `The voice provider returned audio the studio cannot use (${generated.mimeType}). It was not saved. Try again, or choose another voice provider in Admin.`, {
        category: 'failed', retryable: false, possiblyAccepted: true,
      });
    }

    await ctx.setStep('saving');
    let version: ArtifactVersionRecord | null = null;
    let target: string | null = null;
    let tmp: string | null = null;
    const tokens = scriptTokens(text);
    const storable = (words: CaptionWord[]) => (words.length <= MAX_STORED_CAPTION_WORDS ? { words } : {});
    const details = {
      sceneNarration: sceneNarrationHashes(scenes), durationSec, mimeType: generated.mimeType, voice, provider: generated.provider,
      ...(captionsRoute ? { captionsRoute } : {}),
      ...storable(estimateWordTimings(tokens, 0, durationSec)), timingSource: 'estimated' as TimingSource, leadTrimSec: 0,
      takeDurationSec: durationSec,
    };
    try {
      version = await reserveVersion(sql, {
        topicCode: job.topicCode, kind: 'voiceover', sceneNumber: null, fingerprint,
        revisions: { voiceover: narrationRevision(scenes) }, jobId: job.id, provider: generated.provider,
        model: settings.model, createdBy: job.createdBy, createdByLabel: job.createdByLabel,
      });
      target = resolveArtifactFilePath(job.topicCode, version.filename, dataDir);
      tmp = `${target}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, audio, { flag: 'wx' });
      await fs.rename(tmp, target);
      tmp = null;
      await completeVersion(sql, version.id, { details });
      await ctx.assertOwned();
      await recordOnRun(job.topicId, job.topicCode, {
        ttsGeneratedAt: generated.generatedAt, ttsProvider: generated.provider, ttsMimeType: generated.mimeType,
        ttsFilename: version.filename, ttsVersionId: version.id, ttsFingerprint: fingerprint,
      });
      await ctx.assertOwned();
      await activateVersion(sql, version.id);
    } catch (err) {
      if (tmp) await fs.rm(tmp, { force: true }).catch(() => undefined);
      if (version) {
        const reserved = version;
        const aborted = ctx.signal.aborted;
        try {
          if (aborted) await cancelVersion(sql, reserved.id, dataDir);
          else {
            await failVersion(sql, reserved.id, {});
            if (target) await fs.rm(target, { force: true });
          }
        } catch (cleanupErr) {
          ctx.log.warn({ err: cleanupErr }, 'voiceover cleanup failed');
        }
      }
      throw err;
    }

    // The take is current from here on: nothing below may throw.
    let timingWarning = false;
    let timelineProblem: string | null = null;
    try {
      const measured = await measureTimings(ctx, {
        file: target, audio, text, durationSec, provider: generated.provider, captionsRoute, providerWords: generated.words ?? null,
      });
      timingWarning = measured.warning;
      const patch = { ...storable(measured.words), timingSource: measured.timingSource, leadTrimSec: measured.leadTrimSec };
      await completeVersion(sql, version.id, { details: patch });
      const timeline = timelineForTake(scenes, current.format, { ...details, ...patch });
      if (timeline && 'problem' in timeline) timelineProblem = timeline.problem;
    } catch (err) {
      timingWarning = true;
      ctx.log.warn({ err, versionId: version.id }, 'word timings not stored; the take keeps its estimate');
    }
    return {
      result: {
        kind: 'tts', filename: version.filename, downloadUrl: `/api/media/download/${job.topicCode}/${version.filename}`,
        generatedAt: generated.generatedAt, provider: generated.provider, mimeType: generated.mimeType, fingerprint,
        durationSec, artifactVersionId: version.id, timelineProblem, ...(timingWarning ? { timingWarning: TIMING_WARNING } : {}),
      },
      artifactVersionId: version.id,
    };
  }

  function recover(job: JobRecord): RecoveryDecision {
    if (!job.paid) return 'rerun';
    if (job.spentAt === null && job.step === 'queued') return 'rerun';
    return 'interrupt';
  }

  return { kind: 'tts', prepare, reuseSucceeded, run, recover };
}
