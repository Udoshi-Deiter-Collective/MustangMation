/**
 * Whole-video job handler: one film of the entire storyboard, from whichever provider runs the chosen model.
 *
 * It is made from the stored, approved storyboard only, timed to the current voiceover take when that has word timings.
 * Only the picture is used: Stage 4 adds the voiceover, captions and brand mark. Each provider's adapter (server/videoProviders) pays at most once per job, and retrying a
 * job whose task is known keeps waiting for, or downloads, that same video.
 *
 * A presenter model makes one talking take from the voiceover and one image instead (./videoPresenter.ts).
 */
import { animatePanels, missingSeconds, billableSeconds, motionPlan, PANEL_MODEL } from '../../panelMotion';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProductionRouting } from '../../../src/types/admin';
import { JOB_STEPS } from '../../../src/types/jobs';
import type { ProductionRun } from '../../../src/types/pipeline';
import { formatTopicCode } from '../../../src/utils/taxonomy';
import {
  VIDEO_MODELS, VIDEO_PROVIDERS, buildVideoPrompt, defaultVideoModel, estimateVideoCostUsd, isPresenterModelId, isVideoModelId, videoProblem, videoSeconds,
  type PresenterModelId, type VideoModelId, type VideoProviderId, type VideoProviderReadiness,
} from '../../../src/utils/wholeVideo';
import { getProductionSettings, videoProviderReadiness } from '../../adminSettings';
import { probeClip } from '../../clipMedia';
import type { Sql } from '../../db/pool';
import { readItem } from '../../db/workspaceRepository';
import { getLogger, logSwallowedError } from '../../logger';
import { providerError } from '../../providerClient';
import { activateVersion, cancelVersion, completeVersion, failVersion, getVersion, reserveVersion, toVersionView } from '../../provenance/artifacts';
import { isStoryboardApproved } from '../../provenance/chain';
import { jobFingerprint } from '../../provenance/revisions';
import { legacyVideoContentRevision, takeClock, videoContent, videoContentRevision, wholeVideo } from '../../provenance/wholeVideo';
import { ProviderTaskFailed } from '../../providerTasks';
import { downloadClipOutput } from '../../sceneClips';
import { assertSafeTopicCode, resolveArtifactFilePath } from '../../storage';
import { createVideoProviders, type VideoProviderDeps } from '../../videoProviders';
import type { FinishedVideo, PresenterRequest, VideoRequest } from '../../videoProviders/types';
import type { JobConfig } from '../config';
import { jobError } from '../errors';
import { defaultRecoveryDecision } from '../recovery';
import type { JobRecord } from '../repository';
import { assertDrawableText } from '../textGuard';
import type { JobContext, JobHandler, JobHandlerResult, JobSubmitInput, PreparedJob } from '../types';
import { PresenterFilmUnusable, presenterRequest, presenterSource, probePresenterFilm, type PresenterSource } from './videoPresenter';

const MAX_VIDEO_BYTES = 600 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const CHANGED = 'The storyboard, style, characters or voiceover changed after this video was queued, so it was not generated. Generate it again.';
const TIMED_OUT = 'This video is not finished yet. Retry to keep waiting for the same video; it is not charged again.';
const failedMessage = (label: string, blocked: boolean): string => blocked
  ? `${label} blocked this video under its content rules. Reword the scene that could have caused it, then generate it again.`
  : `${label} could not make this video. Try again, choose another model, or simplify the scene descriptions.`;
const failedPresenterMessage = (label: string, blocked: boolean): string => blocked
  ? `${label} blocked this presenter video under its content rules. Use another presenter image, or reword the script, then generate it again.`
  : `${label} could not make this presenter video. Try again, or choose another model.`;

/** `uploads` is set for presenter videos only: whether the files sent to the provider are gone, or expire by themselves. */
type MadeFilm = FinishedVideo & { uploads?: 'deleted' | 'expiring' };

/** The timing the film was bought for, as frozen at submit; empty for a job queued before it was recorded. */
function madeFor({ timing, shots, totalSec, voiceoverVersionId }: JobRecord['params']): Record<string, unknown> {
  if (timing === undefined) return {};
  return { timing, shots, totalSec, ...(voiceoverVersionId === undefined ? {} : { voiceoverVersionId }) };
}

/** What makes a presenter film recognisable, and what it is current for. */
function presenterDetails({ pictureKind, imageHash }: JobRecord['params'], { uploads }: MadeFilm): Record<string, unknown> {
  return pictureKind === 'presenter' ? { pictureKind, imageHash, uploads } : {};
}

export interface VideoHandlerDeps extends VideoProviderDeps {
  sql: Sql;
  dataDir?: string;
  config: JobConfig;
  /** Test seam; production reads the Admin routing. */
  routing?: () => ProductionRouting['sceneClips'];
  /** Test seam; production reads the saved keys and the OpenArt sign-in. */
  ready?: () => VideoProviderReadiness;
}

export function createVideoHandler(deps: VideoHandlerDeps): JobHandler {
  const { sql, dataDir, config } = deps;
  const routing = deps.routing ?? (() => getProductionSettings().routing.sceneClips);
  const ready = deps.ready ?? videoProviderReadiness;
  const providers = createVideoProviders(deps, {
    // Read at each use, so the limits are the ones in force when the wait starts.
    get pollIntervalMs() { return config.clipPollIntervalMs; },
    get timeoutMs() { return config.videoPollTimeoutMs; },
    // Retryable, because a retry polls the stored task. The runtime never retries spent work by itself.
    onTimeout: () => providerError(504, TIMED_OUT, { category: 'timed_out', retryable: true }),
  });
  const providerOf = (job: Pick<JobRecord, 'params'>): VideoProviderId => {
    if (!isVideoModelId(job.params.model)) throw jobError(400, 'VALIDATION', 'Choose a video model.');
    return VIDEO_MODELS[job.params.model].provider;
  };

  /** The stored, approved run and the take that times it; refuses when either is missing or out of date. */
  async function approved(topicId: number) {
    const run = (await readItem(sql, 'run', topicId))?.value as ProductionRun | null | undefined;
    if (!run?.stage3?.scenes?.length) throw jobError(400, 'VALIDATION', 'Generate a storyboard first.');
    if (!(await isStoryboardApproved(sql, topicId, run))) throw jobError(409, 'VALIDATION', 'Approve the storyboard before generating video.');
    const topicCode = assertSafeTopicCode(formatTopicCode(topicId));
    const clock = await takeClock(sql, topicCode, run);
    const { problem: takeProblem, changedScenes } = clock;
    // Refused before anything is bought: a film timed to a take that must be replaced would be paid for twice.
    if (takeProblem) throw changedScenes.length > 0 ? jobError(409, 'NARRATION_STALE', takeProblem, { changedScenes }) : jobError(400, 'VALIDATION', takeProblem);
    return { run, topicCode, clock };
  }

  async function presenter(topicId: number, model: PresenterModelId): Promise<PresenterSource & { run: ProductionRun }> {
    const topic = await approved(topicId);
    return { ...await presenterSource({ sql, dataDir, ready: ready(), ...topic }, model), run: topic.run };
  }

  /** Read from the stored storyboard, so what is bought cannot differ from what was approved. */
  async function request(topicId: number, chosen?: VideoModelId) {
    const { run, topicCode, clock: { voiceover, timeline } } = await approved(topicId);
    const content = await videoContent(sql, run, timeline);
    const model = chosen ?? defaultVideoModel(content, ready());
    const panels=model===PANEL_MODEL ? motionPlan(run,content):null;
    const problem = panels ? (!ready().fal?'Connect fal.ai to animate panels.':null) : videoProblem(model, content, ready());
    const seconds = panels ? billableSeconds(panels) : videoSeconds(model, content.totalSec);
    if (problem || seconds === null) throw jobError(400, 'VALIDATION', problem ?? CHANGED);
    const timing = {
      ...(panels ? {panelAnimation:true, panelKeys:panels.map(p=>p.key), purchaseSeconds:await missingSeconds(topicCode,panels,dataDir)}:{}),
      timing: timeline ? 'narration' : 'planned',
      shots: content.shots.map(({ sceneNumber, fromSec, toSec }) => ({ sceneNumber, fromSec, toSec })),
      totalSec: content.totalSec,
      ...(timeline && voiceover ? { voiceoverVersionId: voiceover.id } : {}),
    };
    // Unlike the film's own revision, this one contains the shot times: the same scenes at other times are another purchase.
    const timedRevision = legacyVideoContentRevision(content);
    return {
      run, model, seconds, content, prompt: buildVideoPrompt(content, seconds), timing, revision: videoContentRevision(content),
      fingerprintInputs: { revision: timedRevision, model, seconds, ...(timeline && voiceover ? { take: voiceover.id } : {}) },
    };
  }

  async function prepare(input: JobSubmitInput): Promise<PreparedJob> {
    if (!routing().startsWith('one-pass')) throw jobError(400, 'VALIDATION', 'Choose "Full video in one pass" for video generation in Admin first.');
    const topicCode = assertSafeTopicCode(formatTopicCode(input.topicId));
    const job = (model: VideoModelId, fingerprintInputs: unknown, params: Record<string, unknown>): PreparedJob => ({
      topicId: input.topicId, topicCode, sceneNumber: null, fingerprintInputs, serialKey: `video:${topicCode}`,
      paid: true, provider: VIDEO_MODELS[model].provider, steps: [...JOB_STEPS.video],
      // A retry copies the params, so it repeats a lost submit under the same key; a new take gets its own.
      params: { model, submitKey: randomUUID(), ...params },
    });
    if (isPresenterModelId(input.model)) {
      const source = await presenter(input.topicId, input.model);
      await assertDrawableText(sql, config.renderEngine, input.topicId, source.run);
      return job(source.model, source.fingerprintInputs, source.params);
    }
    const { run, model, seconds, revision, timing, fingerprintInputs } = await request(input.topicId, input.model);
    await assertDrawableText(sql, config.renderEngine, input.topicId, run);
    return job(model, fingerprintInputs, { durationSec: seconds, revision, ...timing });
  }

  /** Pay only for what was submitted: an edit made while the job waited belongs to a new job. */
  function assertUnchanged(job: JobRecord, code: string, fingerprintInputs: unknown): void {
    if (jobFingerprint('video', code, fingerprintInputs) !== job.fingerprint) throw jobError(409, 'VALIDATION', CHANGED);
  }

  /** Called by the adapter only when something still has to be paid for. */
  async function buy(ctx: JobContext, code: string): Promise<VideoRequest> {
    const { job } = ctx;
    if (!isVideoModelId(job.params.model)) throw jobError(400, 'VALIDATION', 'Choose a video model.');
    const { run, model, seconds, content, prompt, fingerprintInputs } = await request(job.topicId, job.params.model);
    assertUnchanged(job, code, fingerprintInputs);
    await assertDrawableText(sql, config.renderEngine, job.topicId, run);
    await ctx.setStep('submitted');
    return { model, seconds, content, prompt };
  }

  async function buyPresenter(ctx: JobContext, code: string, model: PresenterModelId): Promise<PresenterRequest> {
    const source = await presenter(ctx.job.topicId, model);
    assertUnchanged(ctx.job, code, source.fingerprintInputs);
    await assertDrawableText(sql, config.renderEngine, ctx.job.topicId, source.run);
    const request = await presenterRequest(source, ctx.signal);
    await ctx.setStep('submitted');
    return request;
  }

  function make(ctx: JobContext, code: string, provider: VideoProviderId): Promise<MadeFilm> {
    const { model } = ctx.job.params;
    const client = providers[provider];
    if (!isPresenterModelId(model)) return client.make(ctx, () => buy(ctx, code));
    if (!client.makePresenter) throw jobError(400, 'VALIDATION', 'This provider cannot make a presenter video.');
    return client.makePresenter(ctx, () => buyPresenter(ctx, code, model));
  }

  async function makeFilm(ctx: JobContext, code: string, provider: VideoProviderId): Promise<MadeFilm> {
    try {
      return await make(ctx, code, provider);
    } catch (err) {
      if (!(err instanceof ProviderTaskFailed)) throw err;
      getLogger().warn({ jobId: ctx.job.id, provider, reason: err.reason }, 'The provider did not complete the video');
      const message = isPresenterModelId(ctx.job.params.model) ? failedPresenterMessage : failedMessage;
      throw providerError(502, message(VIDEO_PROVIDERS[provider].label, err.blocked), { category: 'rejected', retryable: false });
    }
  }

  async function store(ctx: JobContext, code: string, filename: string, provider: VideoProviderId, film: FinishedVideo): Promise<void> {
    if ('url' in film) {
      await downloadClipOutput(film.url, filename, code, ctx.job.id, {
        signal: ctx.signal, fetchImpl: deps.fetchImpl, dataDir, maxBytes: MAX_VIDEO_BYTES, timeoutMs: DOWNLOAD_TIMEOUT_MS,
        from: { provider, label: VIDEO_PROVIDERS[provider].label },
      });
      return;
    }
    const target = resolveArtifactFilePath(code, filename, dataDir);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(temporary, film.data, { flag: 'wx' });
      await fs.rename(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  async function save(ctx: JobContext, code: string, provider: VideoProviderId, film: MadeFilm): Promise<JobHandlerResult> {
    const { job } = ctx;
    // The revision the job was queued with, so an edit made in the meantime shows the video as out of date.
    const revision = typeof job.params.revision === 'string' ? job.params.revision : null;
    const model = typeof job.params.model === 'string' ? job.params.model : null;
    const version = await reserveVersion(sql, {
      topicCode: code, kind: 'video', sceneNumber: null, fingerprint: job.fingerprint, revisions: { input: revision }, jobId: job.id,
      provider, model, createdBy: job.createdBy, createdByLabel: job.createdByLabel,
    });
    const file = resolveArtifactFilePath(code, version.filename, dataDir);
    try {
      await store(ctx, code, version.filename, provider, film);
      const media = isPresenterModelId(model) ? await probePresenterFilm(file, Number(job.params.durationSec), ctx.signal) : await probeClip(file, ctx.signal);
      const done = await completeVersion(sql, version.id, {
        details: { ...media, ...(job.params.panelAnimation ? {panelAnimation:true,panelKeys:job.params.panelKeys}:{}), filmSec: media.durationSec, requestedSec: job.params.durationSec, ...madeFor(job.params), ...presenterDetails(job.params, film) },
      });
      await ctx.assertOwned();
      await activateVersion(sql, version.id);
      return {
        result: { kind: 'video', downloadUrl: toVersionView(done).downloadUrl, model, durationSec: media.durationSec, artifactVersionId: version.id },
        artifactVersionId: version.id,
      };
    } catch (err) {
      if (ctx.signal.aborted) {
        await cancelVersion(sql, version.id, dataDir).catch((e: unknown) => logSwallowedError(e, 'video version cancel failed', { jobId: job.id }));
      } else {
        await failVersion(sql, version.id, { details: { reason: err instanceof PresenterFilmUnusable ? 'unusable' : 'download_failed' } })
          .catch((e: unknown) => logSwallowedError(e, 'video version fail mark failed', { jobId: job.id }));
        await fs.rm(file, { force: true });
      }
      throw err;
    }
  }

  const chargesOnResume = (job: JobRecord): boolean => providers[providerOf(job)].chargesOnResume?.(job) === true;

  return {
    kind: 'video',

    prepare: (input) => prepare(input),

    /** The same storyboard and model again: the earlier video is selected again instead of being bought again. */
    async reuseSucceeded(job) {
      if (job.artifactVersionId === null) return false;
      const version = await getVersion(sql, job.artifactVersionId);
      if (!version || (version.status !== 'active' && version.status !== 'superseded')) return false;
      try {
        await fs.access(resolveArtifactFilePath(version.topicCode, version.filename, dataDir));
      } catch {
        return false;
      }
      if (version.status === 'superseded') await activateVersion(sql, version.id);
      return true;
    },

    async run(ctx) {
      const code = assertSafeTopicCode(ctx.job.topicCode);
      const provider = providerOf(ctx.job);
      const panels = ctx.job.params.model===PANEL_MODEL ? await request(ctx.job.topicId,PANEL_MODEL):null;
      const film = panels?.content.panelRevision ? await (async()=>{
        assertUnchanged(ctx.job,code,panels.fingerprintInputs);
        return animatePanels(ctx,panels.run,panels.content,providers.fal,dataDir,
          () => assertDrawableText(sql, config.renderEngine, ctx.job.topicId, panels.run));
      })() : await makeFilm(ctx, code, provider);
      await ctx.setStep('downloading');
      return save(ctx, code, provider, film);
    },

    async currentResult(job) {
      const { run, topicCode, clock } = await approved(job.topicId);
      const { selected, current } = await wholeVideo(sql, topicCode, run, clock);
      const wanted = isPresenterModelId(job.params.model);
      if (job.params.model===PANEL_MODEL && run.stage3?.scenes.some(s=>s.panel) && selected?.details.panelAnimation!==true) return null;
      if (!selected || !current || (selected.details.pictureKind === 'presenter') !== wanted) return null;
      const { downloadUrl } = toVersionView(selected);
      if (!downloadUrl || typeof selected.details.durationSec !== 'number') return null;
      return {
        result: { kind: 'video', downloadUrl, model: selected.model, durationSec: selected.details.durationSec, artifactVersionId: selected.id },
        artifactVersionId: selected.id,
      };
    },

    estimateUsd: ({ params }) => (isVideoModelId(params.model) ? estimateVideoCostUsd(params.model, Number(params.purchaseSeconds ?? params.durationSec)) : null),

    recover: (job) => (job.providerTaskId && chargesOnResume(job) ? 'interrupt' : defaultRecoveryDecision(job)),
    chargesOnResume,
    cancelProvider: (job) => providers[providerOf(job)].cancel(job),
  };
}
