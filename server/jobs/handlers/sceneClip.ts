/**
 * Scene clip job handler (Runway, including Veo through Runway).
 *
 * The paid submit happens at most once per job: the provider task id is persisted (with spent_at) the moment the
 * submit returns, and every later path (retry, restart, adopted legacy job) polls that stored task instead of
 * submitting again (D-03, D-07). Provider steps never report a percentage (D-10).
 */
import fs from 'node:fs/promises';
import type { Sql } from '../../db/pool';
import { workspaceId } from '../../db/workspaceScope';
import { readItem } from '../../db/workspaceRepository';
import { getProductionSettings } from '../../adminSettings';
import { logSwallowedError } from '../../logger';
import { cancelVersion, completeVersion, failVersion, getVersion, reserveVersion, activateVersion, versionFilename } from '../../provenance/artifacts';
import { isProviderError, providerError, providerFetch } from '../../providerClient';
import { trackProviderCall } from '../../providerLog';
import {
  RUNWAY_API, downloadClipOutput, runwayHeaders, writeClipMetadata, type StoredClip,
} from '../../sceneClips';
import { assertSafeTopicCode, resolveArtifactFilePath } from '../../storage';
import { formatTopicCode } from '../../../src/utils/taxonomy';
import type { ProductionRun } from '../../../src/types/pipeline';
import type { JobConfig } from '../config';
import { defaultRecoveryDecision } from '../recovery';
import type { JobRecord } from '../repository';
import type { JobContext, JobHandler, JobHandlerResult, JobSubmitInput, PreparedJob, RecoveryDecision } from '../types';

export { RUNWAY_API };

const TASK_ID_RE = /^[0-9a-f-]{36}$/i;
const MAX_POLL_FAILURES = 5;
const FAILED_MESSAGE = 'Runway could not generate this clip. Adjust the prompt and try again.';
const TIMEOUT_MESSAGE = 'Runway did not finish this clip in time. It may still complete; check again later or start a new take.';

type ClipRouting = 'studio' | 'runway' | 'veo';

export interface SceneClipHandlerDeps {
  sql: Sql;
  dataDir?: string;
  config: JobConfig;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Test seams; production reads the admin routing and credential. */
  routing?: () => ClipRouting;
  headers?: () => Record<string, string>;
}

function abortError(): Error {
  return Object.assign(new Error('The job was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = (): void => { clearTimeout(timer); reject(abortError()); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function modelFor(provider: string | null): { model: string; duration: number } {
  return provider === 'veo' ? { model: 'veo3.1_fast', duration: 4 } : { model: 'gen4.5', duration: 5 };
}

export function createSceneClipHandler(deps: SceneClipHandlerDeps): JobHandler {
  const { sql, dataDir, config, fetchImpl } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const routing = deps.routing ?? ((): ClipRouting => getProductionSettings().routing.sceneClips);
  const headers = deps.headers ?? runwayHeaders;

  async function prepare(input: JobSubmitInput): Promise<PreparedJob> {
    const scene = input.sceneNumber;
    if (!Number.isInteger(scene) || (scene as number) < 1 || (scene as number) > 32) throw providerError(400, 'Choose a valid storyboard scene.');
    const sceneNumber = scene as number;
    const provider = routing();
    if (provider === 'studio') throw providerError(400, 'Select a cloud scene clip provider in Admin.');
    const topicCode = assertSafeTopicCode(formatTopicCode(input.topicId));
    const run = (await readItem(sql, 'run', input.topicId))?.value as ProductionRun | null | undefined;
    const scenes = run?.stage3?.scenes ?? [];
    if (scenes.length > 0 && !scenes.some((s) => s.sceneNumber === sceneNumber)) throw providerError(400, 'Choose a valid storyboard scene.');
    const fallback = scenes.find((s) => s.sceneNumber === sceneNumber)?.assetPrompt;
    const prompt = (typeof input.prompt === 'string' && input.prompt.trim()) || (typeof fallback === 'string' ? fallback.trim() : '');
    if (!prompt) throw providerError(400, 'Add a visual prompt to the scene.');
    const { model, duration } = modelFor(provider);
    const sent = prompt.slice(0, 1000);
    return {
      topicId: input.topicId,
      topicCode,
      sceneNumber,
      fingerprintInputs: { scene: sceneNumber, prompt: sent, provider, model, duration },
      serialKey: `clip:${topicCode}:${sceneNumber}`,
      paid: true,
      provider,
      params: { prompt: sent, model, duration },
      steps: ['queued', 'submitted', 'processing', 'downloading'],
    };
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
    // WR-07: reusing a superseded take makes it the scene's clip again (version and .clips metadata), which is free;
    // otherwise the editor is told they got this clip while renders keep using the newer one.
    try {
      const code = assertSafeTopicCode(version.topicCode);
      const scene = version.sceneNumber ?? job.sceneNumber;
      const taskId = typeof version.details.taskId === 'string' ? version.details.taskId : job.providerTaskId;
      if (scene === null || !taskId) return false;
      await activateVersion(sql, version.id);
      await writeClipMetadata(code, scene, {
        taskId, sceneNumber: scene, provider: job.provider === 'veo' ? 'veo' : 'runway', status: 'ready', filename: version.filename,
        downloadUrl: `/api/media/download/${encodeURIComponent(code)}/${encodeURIComponent(version.filename)}`,
      }, dataDir);
      return true;
    } catch (err) {
      logSwallowedError(err, 'reactivating an earlier clip take failed; queueing a new job', { jobId: job.id, versionId: version.id });
      return false;
    }
  }

  async function submit(ctx: JobContext, code: string): Promise<string> {
    const { job } = ctx;
    const params = job.params as { prompt?: string; model?: string; duration?: number };
    const prompt = typeof params.prompt === 'string' ? params.prompt : '';
    if (!prompt) throw providerError(400, 'Add a visual prompt to the scene.');
    const fallback = modelFor(job.provider);
    const model = typeof params.model === 'string' ? params.model : fallback.model;
    const duration = typeof params.duration === 'number' ? params.duration : fallback.duration;
    await ctx.setStep('submitted');
    let id: string | undefined;
    try {
      ({ id } = await trackProviderCall({ provider: 'runway', operation: 'text_to_video', model }, async () => {
        const response = await providerFetch('Runway', `${RUNWAY_API}/text_to_video`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ model, ratio: '720:1280', duration, promptText: prompt.trim().slice(0, 1000) }),
          signal: ctx.signal,
          fetchImpl,
          paid: true,
        });
        return await response.json() as { id?: string };
      }, (r) => ({ taskId: r.id })));
    } catch (err) {
      // WR-08: Runway may have created (and billed) the task even though no id came back. Record the spend before the
      // runtime decides on a retry, so the clip is never submitted twice without an explicit, confirmed retry.
      if (ctx.signal.aborted || (isProviderError(err) && err.possiblyAccepted)) await ctx.markSpent();
      throw err;
    }
    if (!id || !TASK_ID_RE.test(id)) {
      // The provider accepted a paid request but gave nothing usable; never submit again.
      await ctx.markSpent();
      throw providerError(502, 'Runway did not return a valid clip task.', { category: 'failed', retryable: false });
    }
    await ctx.setProviderTask('runway', id);
    const clip: StoredClip = {
      taskId: id, sceneNumber: job.sceneNumber as number, provider: (job.provider === 'veo' ? 'veo' : 'runway'), status: 'pending',
      filename: versionFilename('clip', code, 0, { sceneNumber: job.sceneNumber as number, taskId: id }),
    };
    await writeClipMetadata(code, clip.sceneNumber, clip, dataDir);
    return id;
  }

  async function pollUntilDone(ctx: JobContext, taskId: string): Promise<string> {
    const submittedAt = ctx.job.firstAttemptAt?.getTime() ?? Date.now();
    let failures = 0;
    for (;;) {
      await sleep(config.clipPollIntervalMs, ctx.signal);
      if (ctx.signal.aborted) throw abortError();
      try {
        const status = await trackProviderCall({ provider: 'runway', operation: 'task_status' }, async () => {
          const response = await providerFetch('Runway', `${RUNWAY_API}/tasks/${encodeURIComponent(taskId)}`, {
            headers: headers(), signal: ctx.signal, fetchImpl,
          });
          return await response.json() as { status?: string; output?: unknown };
        }, () => ({ taskId }));
        failures = 0;
        if (status.status === 'SUCCEEDED') {
          const first = Array.isArray(status.output) ? status.output[0] : undefined;
          if (typeof first !== 'string') throw providerError(502, 'Runway did not return a clip download.', { category: 'failed', retryable: false });
          return first;
        }
        if (status.status === 'FAILED' || status.status === 'CANCELLED') {
          throw providerError(502, FAILED_MESSAGE, { category: 'rejected', retryable: false });
        }
      } catch (err) {
        if (ctx.signal.aborted || (err as { name?: string }).name === 'AbortError') throw err;
        if ((err as { category?: string }).category === 'rejected' && (err as Error).message === FAILED_MESSAGE) throw err;
        failures += 1;
        if (failures > MAX_POLL_FAILURES) throw err;
      }
      if (Date.now() - submittedAt > config.clipPollTimeoutMs) {
        throw providerError(504, TIMEOUT_MESSAGE, { category: 'failed', retryable: false });
      }
    }
  }

  async function download(ctx: JobContext, code: string, taskId: string, output: string): Promise<JobHandlerResult> {
    const { job } = ctx;
    const scene = job.sceneNumber as number;
    const filename = versionFilename('clip', code, 0, { sceneNumber: scene, taskId });
    // A crash between reserve and activate leaves a pending version under this name; reuse it rather than collide.
    const [existing] = await sql<{ id: string | number }[]>`select id from studio.artifact_versions
      where workspace_id = ${workspaceId()} and topic_code = ${code} and filename = ${filename} and status = 'pending'`;
    const model = typeof (job.params as { model?: unknown }).model === 'string' ? (job.params as { model: string }).model : modelFor(job.provider).model;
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
      taskId, sceneNumber: scene, provider: job.provider === 'veo' ? 'veo' : 'runway', status: 'ready', filename: version.filename,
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
    const code = assertSafeTopicCode(job.topicCode);
    if (job.sceneNumber === null) throw providerError(400, 'Choose a valid storyboard scene.');
    let taskId = job.providerTaskId;
    if (!taskId) {
      if ((job.params as { resumeOnly?: unknown }).resumeOnly === true) {
        throw providerError(409, 'This adopted clip has no provider task to resume.', { category: 'rejected', retryable: false });
      }
      taskId = await submit(ctx, code);
    }
    await ctx.setStep('processing');
    let output: string;
    try {
      output = await pollUntilDone(ctx, taskId);
    } catch (err) {
      if ((err as Error).message === FAILED_MESSAGE) {
        await writeClipMetadata(code, job.sceneNumber, {
          taskId, sceneNumber: job.sceneNumber, provider: job.provider === 'veo' ? 'veo' : 'runway', status: 'failed',
          filename: versionFilename('clip', code, 0, { sceneNumber: job.sceneNumber, taskId }),
        }, dataDir).catch((e: unknown) => logSwallowedError(e, 'clip metadata write failed', { jobId: job.id }));
      }
      throw err;
    }
    await ctx.setStep('downloading');
    return download(ctx, code, taskId, output);
  }

  async function cancelProvider(job: JobRecord): Promise<void> {
    if (!job.providerTaskId || !TASK_ID_RE.test(job.providerTaskId)) return;
    try {
      await providerFetch('Runway', `${RUNWAY_API}/tasks/${encodeURIComponent(job.providerTaskId)}`, {
        method: 'DELETE', headers: headers(), fetchImpl,
      });
    } catch (err) {
      logSwallowedError(err, 'Runway task cancel failed', { jobId: job.id });
    }
  }

  return {
    kind: 'scene_clip',
    prepare: (input) => prepare(input),
    reuseSucceeded,
    run,
    recover: (job): RecoveryDecision => defaultRecoveryDecision(job),
    cancelProvider,
  };
}
