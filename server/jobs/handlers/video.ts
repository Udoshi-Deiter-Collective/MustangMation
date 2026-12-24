/**
 * Whole-video job handler: one paid Runway request makes the picture for the entire storyboard.
 *
 * It is made from the stored, approved storyboard only, and only the picture is used: Stage 4 adds the voiceover,
 * captions and brand mark. The paid submit happens at most once per job (server/runwayTasks.ts), and retrying a job
 * whose task is known keeps waiting for, or downloads, that same video.
 */
import fs from 'node:fs/promises';
import type { ProductionRouting } from '../../../src/types/admin';
import { JOB_STEPS } from '../../../src/types/jobs';
import type { ProductionRun } from '../../../src/types/pipeline';
import { formatTopicCode } from '../../../src/utils/taxonomy';
import { buildVideoPrompt, defaultVideoModel, isVideoModelId, videoProblem, videoSeconds, type VideoModelId } from '../../../src/utils/wholeVideo';
import { getProductionSettings } from '../../adminSettings';
import { probeClip } from '../../clipMedia';
import type { Sql } from '../../db/pool';
import { readItem } from '../../db/workspaceRepository';
import { getLogger, logSwallowedError } from '../../logger';
import { providerError } from '../../providerClient';
import { activateVersion, cancelVersion, completeVersion, failVersion, getVersion, reserveVersion, toVersionView } from '../../provenance/artifacts';
import { isStoryboardApproved } from '../../provenance/chain';
import { jobFingerprint } from '../../provenance/revisions';
import { videoContent, videoContentRevision } from '../../provenance/wholeVideo';
import { RunwayTaskFailed, cancelRunwayTask, submitRunwayTask, waitForRunwayTask, type RunwayClient } from '../../runwayTasks';
import { downloadClipOutput } from '../../sceneClips';
import { assertSafeTopicCode, resolveArtifactFilePath } from '../../storage';
import type { JobConfig } from '../config';
import { jobError } from '../errors';
import { defaultRecoveryDecision } from '../recovery';
import type { JobContext, JobHandler, JobHandlerResult, JobSubmitInput, PreparedJob } from '../types';

const MAX_VIDEO_BYTES = 600 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const CHANGED = 'The storyboard, style or characters changed after this video was queued, so it was not generated. Generate it again.';
const FAILED = 'Runway could not make this video. Try again, choose another model, or simplify the scene descriptions.';
const UNSAFE = 'Runway blocked this video under its content rules. Reword the scene that could have caused it, then generate it again.';
const TIMED_OUT = 'Runway has not finished this video yet. Retry to keep waiting for the same video; it is not charged again.';

/** Every model gets the same storyboard; only the names of the size and sound options differ. */
function requestBody(model: VideoModelId, promptText: string, duration: number): Record<string, unknown> & { model: string } {
  switch (model) {
    // Sound cannot be switched off here; it is dropped when the master is made.
    case 'muse_video_2': return { model, promptText, duration, ratio: '720:1280' };
    case 'pixverse_v7': return { model, promptText, duration, ratio: '9:16', resolution: '1080p', audio: false };
    case 'happywan': return { model, promptText, duration, ratio: '1080:1920', audio: false };
  }
}

export interface VideoHandlerDeps extends RunwayClient {
  sql: Sql;
  dataDir?: string;
  config: JobConfig;
  /** Test seam; production reads the Admin routing. */
  routing?: () => ProductionRouting['sceneClips'];
}

export function createVideoHandler(deps: VideoHandlerDeps): JobHandler {
  const { sql, dataDir, config } = deps;
  const runway: RunwayClient = { fetchImpl: deps.fetchImpl, headers: deps.headers, sleep: deps.sleep };
  const routing = deps.routing ?? (() => getProductionSettings().routing.sceneClips);

  /** Read from the stored storyboard, so what is bought cannot differ from what was approved. */
  async function request(topicId: number, chosen?: VideoModelId) {
    const run = (await readItem(sql, 'run', topicId))?.value as ProductionRun | null | undefined;
    if (!run?.stage3?.scenes?.length) throw jobError(400, 'VALIDATION', 'Generate a storyboard first.');
    if (!(await isStoryboardApproved(sql, topicId, run))) throw jobError(409, 'VALIDATION', 'Approve the storyboard before generating video.');
    const content = await videoContent(sql, run);
    const model = chosen ?? defaultVideoModel(content.totalSec);
    const problem = videoProblem(model, content);
    const seconds = videoSeconds(model, content.totalSec);
    if (problem || seconds === null) throw jobError(400, 'VALIDATION', problem ?? CHANGED);
    const revision = videoContentRevision(content);
    return { model, seconds, revision, prompt: buildVideoPrompt(content, seconds), fingerprintInputs: { revision, model, seconds } };
  }

  async function prepare(input: JobSubmitInput): Promise<PreparedJob> {
    if (routing() !== 'one-pass') throw jobError(400, 'VALIDATION', 'Choose "Full video in one pass" for video generation in Admin first.');
    const topicCode = assertSafeTopicCode(formatTopicCode(input.topicId));
    const { model, seconds, revision, fingerprintInputs } = await request(input.topicId, input.model);
    return {
      topicId: input.topicId, topicCode, sceneNumber: null, fingerprintInputs, serialKey: `video:${topicCode}`,
      paid: true, provider: 'runway', params: { model, durationSec: seconds, revision }, steps: [...JOB_STEPS.video],
    };
  }

  async function submit(ctx: JobContext, code: string): Promise<string> {
    const { job } = ctx;
    if (!isVideoModelId(job.params.model)) throw jobError(400, 'VALIDATION', 'Choose a video model.');
    const { model, seconds, prompt, fingerprintInputs } = await request(job.topicId, job.params.model);
    // Pay only for what was submitted: an edit made while the job waited belongs to a new job.
    if (jobFingerprint('video', code, fingerprintInputs) !== job.fingerprint) throw jobError(409, 'VALIDATION', CHANGED);
    await ctx.setStep('submitted');
    return submitRunwayTask(ctx, requestBody(model, prompt, seconds), runway);
  }

  async function waitFor(ctx: JobContext, taskId: string): Promise<string> {
    try {
      return await waitForRunwayTask(ctx, taskId, {
        ...runway, pollIntervalMs: config.clipPollIntervalMs, timeoutMs: config.videoPollTimeoutMs,
        // Retryable, because a retry polls the stored task. The runtime never retries spent work by itself.
        onTimeout: () => providerError(504, TIMED_OUT, { category: 'timed_out', retryable: true }),
      });
    } catch (err) {
      if (!(err instanceof RunwayTaskFailed)) throw err;
      getLogger().warn({ jobId: ctx.job.id, taskId, failureCode: err.failureCode }, 'Runway did not complete the video');
      throw providerError(502, err.failureCode?.includes('SAFETY') ? UNSAFE : FAILED, { category: 'rejected', retryable: false });
    }
  }

  async function save(ctx: JobContext, code: string, taskId: string, output: string): Promise<JobHandlerResult> {
    const { job } = ctx;
    // The revision the job was queued with, so an edit made while Runway worked shows the video as out of date.
    const revision = typeof job.params.revision === 'string' ? job.params.revision : null;
    const model = typeof job.params.model === 'string' ? job.params.model : null;
    const version = await reserveVersion(sql, {
      topicCode: code, kind: 'video', sceneNumber: null, fingerprint: job.fingerprint, revisions: { input: revision }, jobId: job.id,
      provider: 'runway', model, createdBy: job.createdBy, createdByLabel: job.createdByLabel,
    });
    const file = resolveArtifactFilePath(code, version.filename, dataDir);
    try {
      await downloadClipOutput(output, version.filename, code, taskId, {
        signal: ctx.signal, fetchImpl: deps.fetchImpl, dataDir, maxBytes: MAX_VIDEO_BYTES, timeoutMs: DOWNLOAD_TIMEOUT_MS,
      });
      const media = await probeClip(file, ctx.signal);
      const done = await completeVersion(sql, version.id, { details: { ...media, taskId, requestedSec: job.params.durationSec } });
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
        await failVersion(sql, version.id, { details: { reason: 'download_failed' } })
          .catch((e: unknown) => logSwallowedError(e, 'video version fail mark failed', { jobId: job.id }));
        await fs.rm(file, { force: true });
      }
      throw err;
    }
  }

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
      const taskId = ctx.job.providerTaskId ?? await submit(ctx, code);
      await ctx.setStep('processing');
      const output = await waitFor(ctx, taskId);
      await ctx.setStep('downloading');
      return save(ctx, code, taskId, output);
    },

    recover: (job) => defaultRecoveryDecision(job),
    cancelProvider: (job) => cancelRunwayTask(job, runway),
  };
}
