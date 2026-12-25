/**
 * Scene clip job handler. New scene clips are retired: the studio makes the whole video in one pass, so every submit is
 * refused here, the one place all submit paths go through.
 *
 * A clip the provider was already paid for is still collected: a job holding a Runway (or Veo) task id polls that task
 * and stores the file. Nothing here can submit a new one. Provider steps never report a percentage (D-10).
 */
import fs from 'node:fs/promises';
import type { Sql } from '../../db/pool';
import { workspaceId } from '../../db/workspaceScope';
import { logSwallowedError } from '../../logger';
import { cancelVersion, completeVersion, failVersion, getVersion, reserveVersion, activateVersion, versionFilename } from '../../provenance/artifacts';
import type { OmniCreate } from '../../omniVideo';
import { providerError } from '../../providerClient';
import { ProviderTaskFailed } from '../../providerTasks';
import { cancelRunwayTask, waitForRunwayTask, type RunwayClient } from '../../runwayTasks';
import { RUNWAY_API, downloadClipOutput, writeClipMetadata, type StoredClip } from '../../sceneClips';
import { assertSafeTopicCode, resolveArtifactFilePath } from '../../storage';
import type { JobConfig } from '../config';
import { jobError } from '../errors';
import { defaultRecoveryDecision } from '../recovery';
import type { JobRecord } from '../repository';
import type { JobContext, JobHandler, JobHandlerResult, PreparedJob, RecoveryDecision } from '../types';

export { RUNWAY_API };

export const SCENE_CLIPS_RETIRED = 'Scene clips are no longer generated. The studio makes the whole video in one pass: use Generate video on the storyboard.';

const FAILED_MESSAGE = 'Runway could not generate this clip. Adjust the prompt and try again.';
const TIMEOUT_MESSAGE = 'Runway did not finish this clip in time. It may still complete; check again later or start a new take.';

export interface SceneClipHandlerDeps {
  sql: Sql;
  dataDir?: string;
  config: JobConfig;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Accepted for older callers and ignored: no route or Omni call can start a clip. */
  routing?: () => string;
  omniCreate?: OmniCreate;
  /** Test seam; production reads the saved credential. */
  headers?: () => Record<string, string>;
}

/** Google Omni answered in one call, so its stored takes have no task and no `.clips` metadata. */
const TASKLESS_PROVIDER = 'omni';
/** Veo ran through Runway; every other stored task clip is Runway's own model. */
const STORED_CLIPS: Record<string, { provider: StoredClip['provider']; model: string }> = {
  veo: { provider: 'veo', model: 'veo3.1_fast' },
};
const storedClip = (provider: string | null) => STORED_CLIPS[provider ?? ''] ?? { provider: 'runway' as const, model: 'gen4.5' };

const retired = () => jobError(400, 'VALIDATION', SCENE_CLIPS_RETIRED);

export function createSceneClipHandler(deps: SceneClipHandlerDeps): JobHandler {
  const { sql, dataDir, config, fetchImpl } = deps;
  const runway: RunwayClient = { fetchImpl, headers: deps.headers, sleep: deps.sleep };

  async function prepare(): Promise<PreparedJob> {
    throw retired();
  }

  async function reuseSucceeded(job: JobRecord): Promise<boolean> {
    if (job.artifactVersionId === null) return false;
    const version = await getVersion(sql, job.artifactVersionId);
    if (!version || version.purgedAt || (version.status !== 'active' && version.status !== 'superseded')) return false;
    try {
      await fs.access(resolveArtifactFilePath(version.topicCode, version.filename, dataDir));
    } catch {
      return false;
    }
    if (version.status === 'active') return true;
    if (version.provider === TASKLESS_PROVIDER) {
      await activateVersion(sql, version.id);
      return true;
    }
    // WR-07: reusing a superseded take makes it the scene's clip again (version and .clips metadata), which is free;
    // otherwise the editor is told they got this clip while renders keep using the newer one.
    try {
      const code = assertSafeTopicCode(version.topicCode);
      const scene = version.sceneNumber ?? job.sceneNumber;
      const taskId = typeof version.details.taskId === 'string' ? version.details.taskId : job.providerTaskId;
      if (scene === null || !taskId) return false;
      await activateVersion(sql, version.id);
      await writeClipMetadata(code, scene, {
        taskId, sceneNumber: scene, provider: storedClip(job.provider).provider, status: 'ready', filename: version.filename,
        downloadUrl: `/api/media/download/${encodeURIComponent(code)}/${encodeURIComponent(version.filename)}`,
      }, dataDir);
      return true;
    } catch (err) {
      logSwallowedError(err, 'reactivating an earlier clip take failed; queueing a new job', { jobId: job.id, versionId: version.id });
      return false;
    }
  }

  async function pollUntilDone(ctx: JobContext, taskId: string): Promise<string> {
    try {
      return await waitForRunwayTask(ctx, taskId, {
        ...runway, pollIntervalMs: config.clipPollIntervalMs, timeoutMs: config.clipPollTimeoutMs,
        onTimeout: () => providerError(504, TIMEOUT_MESSAGE, { category: 'failed', retryable: false }),
      });
    } catch (err) {
      if (err instanceof ProviderTaskFailed) throw providerError(502, FAILED_MESSAGE, { category: 'rejected', retryable: false });
      throw err;
    }
  }

  async function download(ctx: JobContext, code: string, taskId: string, output: string): Promise<JobHandlerResult> {
    const { job } = ctx;
    const scene = job.sceneNumber as number;
    const filename = versionFilename('clip', code, 0, { sceneNumber: scene, taskId });
    // A crash between reserve and activate leaves a pending version under this name; reuse it rather than collide.
    const [existing] = await sql<{ id: string | number }[]>`select id from studio.artifact_versions
      where workspace_id = ${workspaceId()} and topic_code = ${code} and filename = ${filename} and status = 'pending'`;
    const model = typeof (job.params as { model?: unknown }).model === 'string' ? (job.params as { model: string }).model : storedClip(job.provider).model;
    const version = existing
      ? { id: Number(existing.id), filename }
      : await reserveVersion(sql, {
        topicCode: code, kind: 'clip', sceneNumber: scene, fingerprint: job.fingerprint, revisions: {}, jobId: job.id,
        provider: job.provider, model, createdBy: job.createdBy, createdByLabel: job.createdByLabel, taskId,
      });
    try {
      await downloadClipOutput(output, version.filename, code, taskId, { signal: ctx.signal, fetchImpl, dataDir });
      await completeVersion(sql, version.id, { details: { taskId } });
      await ctx.assertOwned();
      await activateVersion(sql, version.id);
    } catch (err) {
      if (ctx.signal.aborted) {
        await cancelVersion(sql, version.id, dataDir).catch((e: unknown) => logSwallowedError(e, 'clip version cancel failed', { jobId: job.id }));
      } else {
        await failVersion(sql, version.id, { details: { reason: 'download_failed' } })
          .catch((e: unknown) => logSwallowedError(e, 'clip version fail mark failed', { jobId: job.id }));
        await fs.rm(resolveArtifactFilePath(code, version.filename, dataDir), { force: true });
      }
      throw err;
    }
    const clip: StoredClip = {
      taskId, sceneNumber: scene, provider: storedClip(job.provider).provider, status: 'ready', filename: version.filename,
      downloadUrl: `/api/media/download/${encodeURIComponent(code)}/${encodeURIComponent(version.filename)}`,
    };
    await writeClipMetadata(code, scene, clip, dataDir);
    return {
      result: {
        kind: 'scene_clip',
        clip: { sceneNumber: scene, provider: clip.provider, status: 'ready', downloadUrl: clip.downloadUrl },
        artifactVersionId: version.id,
      },
      artifactVersionId: version.id,
    };
  }

  async function run(ctx: JobContext): Promise<JobHandlerResult> {
    const { job } = ctx;
    const taskId = job.providerTaskId;
    // No task id means nothing was bought for this job, so there is nothing to collect.
    if (!taskId) throw retired();
    const code = assertSafeTopicCode(job.topicCode);
    if (job.sceneNumber === null) throw providerError(400, 'Choose a valid storyboard scene.');
    await ctx.setStep('processing');
    let output: string;
    try {
      output = await pollUntilDone(ctx, taskId);
    } catch (err) {
      if ((err as Error).message === FAILED_MESSAGE) {
        await writeClipMetadata(code, job.sceneNumber, {
          taskId, sceneNumber: job.sceneNumber, provider: storedClip(job.provider).provider, status: 'failed',
          filename: versionFilename('clip', code, 0, { sceneNumber: job.sceneNumber, taskId }),
        }, dataDir).catch((e: unknown) => logSwallowedError(e, 'clip metadata write failed', { jobId: job.id }));
      }
      throw err;
    }
    await ctx.setStep('downloading');
    return download(ctx, code, taskId, output);
  }

  return {
    kind: 'scene_clip',
    prepare,
    reuseSucceeded,
    run,
    recover: (job): RecoveryDecision => defaultRecoveryDecision(job),
    cancelProvider: (job) => cancelRunwayTask(job, runway),
  };
}
