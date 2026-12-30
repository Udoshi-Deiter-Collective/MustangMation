import { createPanel } from './storyboard';
import { z } from 'zod';
import express, { type Express, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { workspaceId } from './db/workspaceScope';
import {
  parseReferenceUrl,
  referenceBytes,
  referenceCount,
  referenceLinkCount,
  referenceLinkNoteMaxLength,
  referencePlatformLabel,
  referencePlatforms,
  referenceTypes,
  type ScriptReferences,
  type UploadedReferenceLink,
} from '../src/utils/scriptReferences';
import { fetchReferenceLinkPreview } from './referenceLinks';
import fs from 'fs';
import type { PublishPlatformId } from '../src/types/admin';
import type { JobView } from '../src/types/jobs';
import type { SceneClip } from '../src/types/media';
import type { ProductionRun, PublishReceipt, PublishingPackage, VideoFormat } from '../src/types/pipeline';
import { stableEqual, stripStrippedFields } from '../src/utils/itemFields';
import { videoShots } from '../src/utils/wholeVideo';
import { principalToActor } from './auth/audit';
import { getPrincipal } from './auth/context';
import { readItem } from './db/workspaceRepository';
import { getSql } from './db/pool';
import { RUN_CHANGED_MESSAGE, validateStoryboard } from './headlessRenderer';
import { idempotent, type IdempotentOptions } from './idempotency';
import { markIdempotencySpent } from './idempotencySpend';
import { handleMediaUpload } from './mediaUpload';
import { handlePresenterImageUpload } from './presenterImage';
import { probeMediaFile, transcodeMasterMp4 } from './mediaEngine';
import { getLogger, logSwallowedError } from './logger';
import { getCorrelationId, getRequestContext } from './requestContext';
import {
  formatApiError,
  runStage2ScriptGeneration,
  runStage3CriticAudit,
  runStage3StoryboardGeneration,
  runStage4TtsSynthesis,
  runStage5FeedbackGeneration,
  runStage5PackageGeneration,
} from './pipelineService';
import { isPublishPlatformId, publishEpisodeToAll, publishEpisodeToPlatform, type PublishMode } from './publishers';
import { storedTakeWords } from './narrationClock';
import { recordArtifactOrFail, recordArtifactWithRetry, recordReceiptsWithRetry, ttsReplayHooks } from './routeRecording';
import { recordActualPublishForTopic } from './calendar/scheduleRepository';
import { pushScheduleToConnectedCalendars } from './calendar/syncService';
import { workspaceId as currentWorkspaceId } from './db/workspaceScope';
import { jobConfig } from './jobs/config';
import { jobError } from './jobs/errors';
import { requestJobPrincipal } from './jobs/routes';
import type { JobPrincipal } from './jobs/types';
import { jobServiceFor, type JobService } from './jobs/service';
import { activeVersion, cancelVersion, reserveVersion, versionFilename } from './provenance/artifacts';
import { publishClaimedMaster } from './provenance/publishClaim';
import { assertMasterPublishable, type MasterPublishInput } from './provenance/publishGate';
import { takeClock, wholeVideo } from './provenance/wholeVideo';
import { markTopicArtifactsDeleted } from './retention';
import { CHARACTERS_MAX } from '../src/types/visualStyle';
import { readClipMetadata } from './sceneClips';
import { assertDrawableText } from './jobs/textGuard';
import { SCENE_CLIPS_RETIRED } from './jobs/handlers/sceneClip';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  deleteTopicArtifacts,
  listAllTopicArtifacts,
  listTopicArtifacts,
  resolveArtifactFilePath,
} from './storage';

/**
 * Every paid or expensive provider the pipeline routes call. Production uses the real implementations; route-level
 * tests inject stubs to prove each idempotency key reaches its provider at most once.
 */
export const defaultPipelineProviders = {
  createPanel,
  runStage2ScriptGeneration,
  runStage3StoryboardGeneration,
  runStage3CriticAudit,
  runStage4TtsSynthesis,
  runStage5PackageGeneration,
  runStage5FeedbackGeneration,
  transcodeMasterMp4,
  probeMediaFile,
  // Tests inject a fake; production resolves jobServiceFor(sql) per request.
  jobService: undefined as JobService | undefined,
  publishEpisodeToAll,
  publishEpisodeToPlatform,
  // The publish gate (P3 CR-02). Route-level idempotency tests that are not about the gate may open it.
  assertMasterPublishable: (input: MasterPublishInput) => assertMasterPublishable(getSql(), input),
  fetchReferenceLinkPreview,
};

export type PipelineProviders = typeof defaultPipelineProviders;

const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'];
const RUN_CONVERGE_MS = 5000;
const RUN_CONVERGE_POLL_MS = 500;
const NO_RUN = 'No production run found for this topic.';
const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Topic id for a topic code in the caller's account library, or null when no live topic there carries it. */
async function topicIdForCode(topicCode: string): Promise<number | null> {
  const rows = await getSql()<{ id: number }[]>`select id from studio.topics
    where workspace_id = ${workspaceId()} and value->>'topicCode' = ${topicCode} and deleted_at is null order by id limit 1`;
  return rows[0]?.id ?? null;
}

/**
 * Sends the legacy success body, the job's failure as an API error, or 202 with the job when it is still running.
 *
 * P2 WR-08 (D-03): a cancelled or interrupted job is a terminal 409, never a transient 5xx that would release the
 * Idempotency-Key and let a same-key retry submit (and pay for) a new job. A paid job the provider already accepted
 * is marked spent first, so its failure, whatever the status, is stored for the key and replayed.
 */
async function sendJobOutcome(res: Response, job: JobView, onSucceeded: (job: JobView) => unknown | Promise<unknown>): Promise<void> {
  if (job.state === 'succeeded' && job.result) {
    res.json(await onSucceeded(job));
  } else if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'interrupted') {
    if (job.paid && job.providerAccepted) markIdempotencySpent();
    const terminal = job.state !== 'failed';
    res.status(terminal ? 409 : job.error?.status ?? 500).json({
      error: job.error?.message ?? (job.state === 'cancelled' ? 'The job was cancelled.' : 'The job did not finish.'),
      code: job.error?.code ?? job.state.toUpperCase(),
      ...(terminal ? { retryable: false } : {}),
      correlationId: job.error?.correlationId ?? undefined,
    });
  } else {
    res.status(202).json({ job });
  }
}

function isJobBody(body: unknown): body is { job: { id: string } } {
  const job = (body as { job?: { id?: unknown } } | null)?.job;
  return typeof job?.id === 'string';
}

const scriptReferenceSchema = z.object({
  notes: z.string().max(32000),
  media: z.array(z.object({
    mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']),
    data: z.string().min(4).max(6990512).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })).max(4),
}).refine(refs => refs.media.reduce((sum, item) => sum + Buffer.byteLength(item.data, 'base64'), 0) <= 5 * 1024 * 1024);

const uploadedLinkSchema = z.object({
  url: z.string().min(1).max(2048),
  platform: z.enum(referencePlatforms),
  title: z.string().max(300).optional(),
  author: z.string().max(120).optional(),
  note: z.string().max(referenceLinkNoteMaxLength).optional(),
}).strict();

const uploadedSchema = z.object({
  notes: z.string().max(32000),
  uploads: z.array(z.uuid()).max(referenceCount),
  links: z.array(uploadedLinkSchema).max(referenceLinkCount).optional(),
}).strict();
type ReferenceMime = typeof referenceTypes[number];
const uploads = new Map<string, { owner: string; filename: string; mime: ReferenceMime }>();

async function loadReferences(
  notes: string,
  ids: string[],
  links: UploadedReferenceLink[] = [],
): Promise<ScriptReferences> {
  const text = notes.trim() ? [notes] : [];
  const media: ScriptReferences['media'] = [];
  const videoUris: string[] = [];
  const seenVideoUris = new Set<string>();

  for (const id of ids) {
    const file = uploads.get(id);
    if (!file || file.owner !== workspaceId()) throw Object.assign(new Error('Upload expired. Select the samples again.'), { statusCode: 400 });
    const bytes = await fs.promises.readFile(file.filename);
    if (file.mime === 'text/plain') text.push(bytes.toString('utf8'));
    else media.push({ mime: file.mime, data: bytes.toString('base64') });
  }

  const linkLines: string[] = [];
  for (const link of links) {
    const parsed = parseReferenceUrl(link.url);
    if (!parsed) {
      throw Object.assign(new Error('Invalid reference link. Only YouTube, TikTok, and Instagram links are supported.'), { statusCode: 400 });
    }
    const label = referencePlatformLabel(parsed.platform);
    const header = [
      `- [${label}]`,
      link.title ? `"${link.title.trim()}"` : null,
      link.author ? `by ${link.author.trim()}` : null,
      `(${parsed.url})`,
    ].filter(Boolean).join(' ');
    const note = link.note?.trim();
    linkLines.push(note ? `${header}\n  User note: ${note}` : header);
    if (parsed.platform === 'youtube' && !seenVideoUris.has(parsed.url)) {
      seenVideoUris.add(parsed.url);
      videoUris.push(parsed.url);
    }
  }
  if (linkLines.length) {
    text.push('Reference links:\n' + linkLines.join('\n'));
  }

  return { notes: text.join('\n\n'), media, ...(videoUris.length ? { videoUris } : {}) };
}

/** Pipeline, media and publish routes. Mount after the session, same-origin and body-parser middleware. */
export function registerPipelineRoutes(app: Express, providers: Partial<PipelineProviders> = {}): void {
  const d: PipelineProviders = { ...defaultPipelineProviders, ...providers };
  const service = (): JobService => d.jobService ?? jobServiceFor(getSql());

  async function submitAndWait(req: Request, res: Response, input: Record<string, unknown>): Promise<JobView> {
    const svc = service();
    const principal = requestJobPrincipal(req, res);
    const submitted = await svc.submit(input, principal, { correlationId: getCorrelationId() ?? null });
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    return svc.wait(submitted.job.id, jobConfig().compatWaitMs, principal, abort.signal);
  }

  app.post('/api/pipeline/script-reference', (_req, res, next) => {
    res.locals.referenceOwner = workspaceId();
    next();
  }, express.raw({ type: 'application/octet-stream', limit: referenceBytes }), async (req, res, next) => {
    const mime = referenceTypes.find(type => type === req.get('X-Reference-Type'));
    if (!mime || !Buffer.isBuffer(req.body) || !req.body.length) {
      res.status(400).json({ error: 'Choose a supported nonempty sample.' });
      return;
    }
    try {
      const id = randomUUID();
      const filename = path.join(os.tmpdir(), 'mustang-reference-' + id);
      await fs.promises.writeFile(filename, req.body, { flag: 'wx', mode: 0o600 });
      uploads.set(id, { owner: res.locals.referenceOwner, mime, filename });
      setTimeout(() => {
        uploads.delete(id);
        void fs.promises.rm(filename, { force: true }).catch(() => getLogger().warn('Temporary reference cleanup failed'));
      }, 60 * 60 * 1000).unref();
      res.status(201).json({ id });
    } catch (error) { next(error); }
  });

  app.post('/api/pipeline/script-reference/link-preview', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    if (!parseReferenceUrl(rawUrl)) {
      res.status(400).json({ error: 'Paste a valid YouTube, TikTok, or Instagram video/post URL.' });
      return;
    }
    try {
      const preview = await d.fetchReferenceLinkPreview(rawUrl);
      res.json(preview);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 2: AI Script Writer
  app.post('/api/pipeline/script', idempotent('pipeline.script'), async (req, res) => {
    try {
      const { topic, pillarName, format = 'crosspost-65s', learnedHooks = [], banList = [] } =
        req.body ?? {};
      if (!topic?.title || !topic?.learningPearl) {
        res.status(400).json({ error: 'Missing required topic title or learningPearl.' });
        return;
      }
      const uploaded = uploadedSchema.safeParse(req.body?.references);
      const refs = scriptReferenceSchema.optional().safeParse(req.body?.references);
      if (!uploaded.success && !refs.success) {
        res.status(400).json({ error: 'Invalid or oversized script styling references.' });
        return;
      }
      const result = await d.runStage2ScriptGeneration({
        references: uploaded.success
          ? await loadReferences(uploaded.data.notes, uploaded.data.uploads, uploaded.data.links)
          : refs.data,
        topic,
        pillarName: String(pillarName ?? ''),
        format,
        learnedHooks,
        banList,
      });
      markIdempotencySpent();
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.post('/api/pipeline/panel', idempotent('pipeline.panel'), async (req, res) => {
    try {
      const code = assertSafeTopicCode(req.body?.topicCode);
      const topicId = await topicIdForCode(code);
      if (topicId === null) {
        res.status(404).json({error:NO_RUN});
        return;
      }
      // Uploads are free, and campaigns use them for pictures that never reach the topic renderer.
      if (req.body?.source?.kind === 'generate') {
        const run = (await readItem(getSql(), 'run', topicId))?.value as ProductionRun | null | undefined;
        if (run) await assertDrawableText(getSql(), jobConfig().renderEngine, topicId, run);
      }
      res.json(await d.createPanel(req.body));
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 3A: AI Animator Storyboard Generator
  app.post('/api/pipeline/storyboard', idempotent('pipeline.storyboard'), async (req, res) => {
    try {
      const { topic, script, learnedTemplates = [] } = req.body ?? {};
      if (!topic || !script?.beats?.length) {
        res.status(400).json({ error: 'Missing topic or Stage 2 script beats.' });
        return;
      }
      const style = z.object({id:z.string().max(128),name:z.string().max(80),prompt:z.string().max(600)}).optional().safeParse(req.body.style);
      if (!style.success) {
        res.status(400).json({error:'Invalid storyboard style.'});
        return;
      }
      const panelCount = req.body.panelCount;
      if (panelCount !== undefined && ![6,7,8].includes(panelCount)) {
        res.status(400).json({error:'Choose six, seven or eight storyboard panels.'});
        return;
      }
      const result = await d.runStage3StoryboardGeneration({
        panelCount,
        style: style.data,
        topic,
        script,
        learnedTemplates,
      });
      markIdempotencySpent();
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 3B: Critic Verification & Refinement Gate
  app.post('/api/pipeline/critic', idempotent('pipeline.critic'), async (req, res) => {
    try {
      const { topic, scenes, format = 'crosspost-65s', banList = [], characters } = req.body ?? {};
      if (!scenes?.length) {
        res.status(400).json({ error: 'Missing storyboard scenes to audit.' });
        return;
      }
      const result = await d.runStage3CriticAudit({
        topic,
        scenes,
        format,
        banList,
        ...(typeof characters === 'string' ? { characters: characters.slice(0, CHARACTERS_MAX) } : {}),
      });
      markIdempotencySpent();
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 4: Gemini TTS Voiceover Synthesis (also saves WAV to disk when topicCode is provided)
  // A 202 "still running" answer is stored as a pointer to the job, and a same-key replay re-reads the job, so a
  // retry follows the one job (never a stale queued snapshot, never a new paid job; P2 WR-08).
  const ttsJobReplayHooks: IdempotentOptions = {
    compact: (body, req) => (isJobBody(body) ? { jobRef: body.job.id } : ttsReplayHooks.compact?.(body, req) ?? body),
    expand: async (stored, req) => {
      const ref = (stored as { jobRef?: unknown } | null)?.jobRef;
      if (typeof ref !== 'string') return ttsReplayHooks.expand ? ttsReplayHooks.expand(stored, req) : stored;
      const ctx = getRequestContext();
      const viewer: JobPrincipal = {
        userId: ctx?.userId ?? null, label: ctx?.user ?? 'Unknown', role: ctx?.role === 'admin' ? 'admin' : ctx?.userId ? 'editor' : 'service',
        via: req.get('X-Studio-Request') === '1' ? 'ui' : 'api',
      };
      return { job: await service().get(ref, viewer) };
    },
  };

  app.post('/api/pipeline/tts', idempotent('pipeline.tts', ttsJobReplayHooks), async (req, res) => {
    try {
      const { text, voice = 'Kore', style, topicCode } = req.body ?? {};
      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Missing voiceover script text for TTS.' });
        return;
      }
      // Validate the target before paying for synthesis, so a bad topic code never costs credits.
      const safeCode = typeof topicCode === 'string' && topicCode.trim() ? assertSafeTopicCode(topicCode) : undefined;
      const topicId = safeCode ? await topicIdForCode(safeCode) : null;
      if (safeCode && topicId !== null) {
        // The job synthesizes the run's current narration, so the posted text is only validated, never spoken.
        const explicitVoice = typeof req.body?.voice === 'string' && VOICES.includes(req.body.voice) ? req.body.voice : undefined;
        const job = await submitAndWait(req, res, { kind: 'tts', topicId, ...(explicitVoice ? { voice: explicitVoice } : {}) });
        await sendJobOutcome(res, job, (done) => {
          const r = done.result;
          if (r?.kind !== 'tts') throw jobError(500, 'LOCAL_FAILED', 'The voiceover result was not readable.');
          const file = resolveArtifactFilePath(assertSafeTopicCode(done.topicCode), assertSafeFilename(r.filename));
          return { audioBase64: fs.readFileSync(file).toString('base64'), mimeType: r.mimeType, generatedAt: r.generatedAt, provider: r.provider, savedFilename: r.filename };
        });
        return;
      }
      const result = await d.runStage4TtsSynthesis({ text, voice, style });
      markIdempotencySpent();

      let savedFilename: string | undefined;
      if (safeCode) {
        const filename = `VID_${safeCode}_voiceover.wav`;
        try {
          fs.writeFileSync(resolveArtifactFilePath(safeCode, filename), Buffer.from(result.audioBase64, 'base64'));
          savedFilename = filename;
        } catch (writeErr) {
          // The audio is paid for: hand it back rather than fail, and say it was not saved on the server.
          getLogger().error(
            { correlationId: getCorrelationId(), code: (writeErr as NodeJS.ErrnoException).code },
            'voiceover synthesized but the WAV could not be written',
          );
          res.json({ ...result, audioSaved: false });
          return;
        }
      }

      res.json({
        ...result,
        savedFilename,
      });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 4B: Server-Side FFmpeg Master MP4 Transcode + FFprobe QA Audit
  app.post('/api/media/upload', idempotent('media.upload'), handleMediaUpload);

  app.post('/api/media/presenter-image/:topicCode', idempotent('media.presenter-image'), (req, res) =>
    handlePresenterImageUpload(req, res, { topicIdForCode }));

  app.post('/api/media/transcode', idempotent('media.transcode'), async (req, res) => {
    try {
      const { topicCode, videoBase64, audioWavBase64, format = 'crosspost-65s' } = req.body ?? {};
      if (typeof topicCode !== 'string' || typeof videoBase64 !== 'string' || !videoBase64) {
        res.status(400).json({ error: 'topicCode and videoBase64 are required.' });
        return;
      }
      const safeFormat: VideoFormat = format === 'rapid-30s' ? 'rapid-30s' : 'crosspost-65s';
      const safeCode = assertSafeTopicCode(topicCode);
      // Reserve the version, and so its versioned file name, BEFORE the file is written (P2 WR-01): the master is
      // renamed straight into a name no other version owns, so it can never replace a file another row points at.
      const ctx = getRequestContext();
      const reserved = await reserveVersion(getSql(), {
        topicCode: safeCode, kind: 'master', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null,
        provider: 'browser-transcode', model: null, createdBy: ctx?.userId ?? null, createdByLabel: ctx?.user ?? 'Unknown',
      });
      let result: Awaited<ReturnType<typeof d.transcodeMasterMp4>>;
      try {
        result = await d.transcodeMasterMp4({
          topicCode: safeCode,
          videoBase64,
          audioWavBase64: typeof audioWavBase64 === 'string' ? audioWavBase64 : undefined,
          format: safeFormat,
          filename: reserved.filename,
          failedFilename: versionFilename('master', safeCode, reserved.version, { failed: true }),
        });
      } catch (err) {
        await cancelVersion(getSql(), reserved.id).catch((cancelErr: unknown) => {
          getLogger().warn({ correlationId: getCorrelationId(), code: (cancelErr as { code?: unknown }).code }, 'reserved transcode version could not be cancelled');
        });
        throw err;
      }
      await recordArtifactOrFail({
        topicCode: safeCode,
        source: 'browser-transcode',
        result: { ...result, narration: typeof audioWavBase64 === 'string' && audioWavBase64 ? 'saved-voiceover' : 'local-synthesis' },
        reserved,
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/render-headless', async (req, res) => {
    try {
      const { topicId, topicCode, title, storyboard, format } = req.body ?? {};
      let id: number | null = Number.isInteger(topicId) ? topicId : null;
      if (id === null) {
        if (typeof topicCode !== 'string' || typeof title !== 'string' ||
            (format !== 'rapid-30s' && format !== 'crosspost-65s')) {
          res.status(400).json({ error: 'A topic ID or topic code, title, and video format is required.' });
          return;
        }
        validateStoryboard(storyboard, format);
        id = await topicIdForCode(assertSafeTopicCode(topicCode));
        if (id === null) {
          res.status(404).json({ error: NO_RUN });
          return;
        }
        // The client flushes its outbox just before this call; wait briefly for the stored run to match what it posted.
        // The job renders the stored run, never the posted copy.
        const deadline = Date.now() + RUN_CONVERGE_MS;
        for (;;) {
          const stored = await readItem(getSql(), 'run', id);
          if (!stored || stored.deleted) {
            res.status(404).json({ error: NO_RUN });
            return;
          }
          const run = stripStrippedFields('run', stored.value) as ProductionRun;
          if (stableEqual(run.stage3, storyboard)) break;
          if (Date.now() >= deadline) throw jobError(409, 'RUN_CHANGED', RUN_CHANGED_MESSAGE);
          await sleepMs(RUN_CONVERGE_POLL_MS);
        }
      }
      const job = await submitAndWait(req, res, { kind: 'render', topicId: id });
      await sendJobOutcome(res, job, (done) => (done.result?.kind === 'render' ? done.result.master : null));
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  function sceneOf(raw: string): number {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw Object.assign(new Error('Choose a valid scene number.'), { statusCode: 400 });
    return n;
  }

  const clipUrl = (code: string, filename: string) => `/api/media/download/${encodeURIComponent(code)}/${encodeURIComponent(filename)}`;

  /** Who made a stored clip; anything else was Runway. */
  const STORED_CLIP_PROVIDERS: readonly SceneClip['provider'][] = ['omni', 'veo'];
  const clipProvider = (provider: string | null): SceneClip['provider'] => STORED_CLIP_PROVIDERS.find((p) => p === provider) ?? 'runway';

  async function clipStatus(topicCode: string, sceneNumber: number): Promise<SceneClip | null> {
    const code = assertSafeTopicCode(topicCode);
    const sql = getSql();
    const active = await activeVersion(sql, code, 'clip', sceneNumber);
    if (active) {
      return { sceneNumber, provider: clipProvider(active.provider), status: 'ready', downloadUrl: clipUrl(code, active.filename) };
    }
    const [newest] = await sql<{ state: string; provider: string | null }[]>`select state, provider from studio.jobs
      where workspace_id = ${workspaceId()} and kind = 'scene_clip' and topic_code = ${code} and scene_number = ${sceneNumber} order by created_at desc, id desc limit 1`;
    if (newest?.state === 'queued' || newest?.state === 'running') return { sceneNumber, provider: clipProvider(newest.provider), status: 'pending' };
    if (newest?.state === 'failed' || newest?.state === 'interrupted') return { sceneNumber, provider: clipProvider(newest.provider), status: 'failed' };
    const stored = await readClipMetadata(code, sceneNumber);
    if (!stored) return null;
    return { sceneNumber: stored.sceneNumber, provider: stored.provider, status: stored.status, ...(stored.downloadUrl ? { downloadUrl: stored.downloadUrl } : {}) };
  }

  app.get('/api/media/scene-clips/:topicCode/:sceneNumber', async (req, res) => {
    try {
      res.json(await clipStatus(req.params.topicCode, sceneOf(req.params.sceneNumber)));
    } catch (error) {
      const { status, ...body } = formatApiError(error);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/scene-clips/:topicCode/:sceneNumber', async (req, res) => {
    try {
      const code = assertSafeTopicCode(req.params.topicCode);
      const sceneNumber = sceneOf(req.params.sceneNumber);
      // The job runtime polls the provider, so a refresh only reports the current status.
      if (req.body?.refresh === true) {
        res.json(await clipStatus(code, sceneNumber));
        return;
      }
      // Refused before any job is created: no caller can start a new scene clip.
      throw jobError(400, 'VALIDATION', SCENE_CLIPS_RETIRED);
    } catch (error) {
      const { status, ...body } = formatApiError(error);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/probe', async (req, res) => {
    try {
      const { topicCode, filename, format = 'crosspost-65s' } = req.body ?? {};
      if (typeof topicCode !== 'string' || typeof filename !== 'string') {
        res.status(400).json({ error: 'topicCode and filename are required.' });
        return;
      }
      const filePath = resolveArtifactFilePath(topicCode, filename);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Media artifact not found on disk.' });
        return;
      }
      const safeFormat: VideoFormat = format === 'rapid-30s' ? 'rapid-30s' : 'crosspost-65s';
      const report = await d.probeMediaFile({
        filePath,
        filename: assertSafeFilename(filename),
        format: safeFormat,
      });
      res.json(report);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.get('/api/media/artifacts', (_req, res) => {
    try {
      res.json({ artifactsByTopic: listAllTopicArtifacts() });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.get('/api/media/artifacts/:topicCode', (req, res) => {
    try {
      const safeCode = assertSafeTopicCode(req.params.topicCode);
      const artifacts = listTopicArtifacts(safeCode);
      res.json({ topicCode: safeCode, artifacts });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.delete('/api/media/artifacts/:topicCode', async (req, res) => {
    try {
      const safeCode = assertSafeTopicCode(req.params.topicCode);
      // Rows first, files second (P2 WR-10): the versions are marked purged and audited before anything is removed,
      // and a topic with a published master or a live job is refused (409) with nothing deleted.
      const principal = getPrincipal(res);
      const marked = await markTopicArtifactsDeleted(getSql(), safeCode, {
        actor: principalToActor(principal), method: principal?.method ?? null, correlationId: getCorrelationId() ?? null,
      });
      const result = deleteTopicArtifacts(safeCode);
      res.json({ ok: true, topicCode: safeCode, ...result, versionsPurged: marked.versions });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.get('/api/media/download/:topicCode/:filename', (req, res) => {
    try {
      const safeCode = assertSafeTopicCode(req.params.topicCode);
      const safeName = assertSafeFilename(req.params.filename);
      const filePath = resolveArtifactFilePath(safeCode, safeName);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Artifact not found.' });
        return;
      }
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.sendFile(filePath);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // The real timings of the current voiceover take, for the preview. Every field is listed here, so a version's stored
  // details (paths, provider data) never reach the browser by accident.
  app.get('/api/media/timeline/:topicCode', async (req, res) => {
    try {
      const code = assertSafeTopicCode(req.params.topicCode);
      const sql = getSql();
      const id = await topicIdForCode(code);
      const item = id === null ? null : await readItem(sql, 'run', id);
      if (!item?.value || item.deleted) {
        res.status(404).json({ error: NO_RUN });
        return;
      }
      const run = item.value as ProductionRun;
      const clock = await takeClock(sql, code, run);
      const { selected, sync } = await wholeVideo(sql, code, run, clock);
      const planned = videoShots(run.stage3?.scenes ?? []);
      const take = clock.voiceover ? storedTakeWords(clock.voiceover.details) : null;
      const filmSec = selected?.details.filmSec ?? selected?.details.durationSec;
      res.json({
        timeline: clock.timeline,
        problem: clock.problem,
        planned: {
          durationSec: planned.totalSec,
          scenes: planned.shots.map((s) => ({ sceneNumber: s.sceneNumber, startSec: s.fromSec, endSec: s.toSec })),
        },
        timingSource: take?.timingSource ?? null,
        voiceover: clock.voiceover ? {
          versionId: clock.voiceover.id, filename: clock.voiceover.filename, leadTrimSec: take?.leadTrimSec ?? 0,
        } : null,
        picture: selected
          ? { versionId: selected.id, filename: selected.filename, filmSec: typeof filmSec === 'number' ? filmSec : null, sync }
          : null,
      });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 5A: Multi-Platform Publishing Package Generator
  app.post('/api/pipeline/publish-package', idempotent('pipeline.publish-package'), async (req, res) => {
    try {
      const { topic, pillarName, script } = req.body ?? {};
      if (!topic || !script) {
        res.status(400).json({ error: 'Missing topic or script for publishing package.' });
        return;
      }
      const result = await d.runStage5PackageGeneration({
        topic,
        pillarName: String(pillarName ?? ''),
        script,
      });
      markIdempotencySpent();
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 5C: Automated Telemetry Feedback Loop Generator
  app.post('/api/pipeline/feedback', idempotent('pipeline.feedback'), async (req, res) => {
    try {
      const { topic, telemetry, candidateTopics = [] } = req.body ?? {};
      if (!topic || !telemetry?.length) {
        res.status(400).json({ error: 'Missing topic or telemetry rows.' });
        return;
      }
      const result = await d.runStage5FeedbackGeneration({
        topic,
        telemetry,
        candidateTopics,
      });
      markIdempotencySpent();
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 5D: One-Click Official Platform Publishing (YouTube Shorts, TikTok, Instagram Reels, Facebook Reels)
  function parsePublishBody(body: unknown): {
    topicCode: string;
    filename: string;
    filePath: string;
    pkg: PublishingPackage;
    durationSec?: number;
    mode?: PublishMode;
    platforms?: PublishPlatformId[];
    topicId?: number;
  } {
    const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (typeof raw.topicCode !== 'string' || typeof raw.filename !== 'string') {
      throw Object.assign(new Error('topicCode and filename are required to publish.'), { statusCode: 400 });
    }
    const safeCode = assertSafeTopicCode(raw.topicCode);
    const safeName = assertSafeFilename(raw.filename);
    const filePath = resolveArtifactFilePath(safeCode, safeName);
    if (!fs.existsSync(filePath)) {
      throw Object.assign(new Error('Master video artifact not found on disk. Render or upload an MP4 first.'), { statusCode: 404 });
    }

    const rawPkg = (raw.package && typeof raw.package === 'object' ? raw.package : {}) as Record<string, unknown>;
    const pickObj = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
    const pickStr = (obj: Record<string, unknown>, key: string) => (typeof obj[key] === 'string' ? (obj[key] as string) : '');
    const tt = pickObj(rawPkg.tiktok);
    const yt = pickObj(rawPkg.youtubeShorts);
    const ig = pickObj(rawPkg.instagramReels);
    const fb = pickObj(rawPkg.facebookReels);
    const pkg: PublishingPackage = {
      tiktok: { caption: pickStr(tt, 'caption'), pinnedComment: pickStr(tt, 'pinnedComment') },
      youtubeShorts: {
        title: pickStr(yt, 'title'),
        description: pickStr(yt, 'description'),
        relatedVideoLink: pickStr(yt, 'relatedVideoLink'),
      },
      instagramReels: { caption: pickStr(ig, 'caption'), coverFrameSpec: pickStr(ig, 'coverFrameSpec') },
      facebookReels: {
        caption: pickStr(fb, 'caption'),
        fastTrackSlotDay: typeof fb.fastTrackSlotDay === 'number' ? fb.fastTrackSlotDay : 1,
      },
    };

    const mode: PublishMode | undefined =
      raw.mode === 'default' || raw.mode === 'draft' || raw.mode === 'unlisted' || raw.mode === 'publish'
        ? raw.mode
        : undefined;
    const durationSec =
      typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) && raw.durationSec > 0
        ? raw.durationSec
        : undefined;
    const platforms = Array.isArray(raw.platforms)
      ? raw.platforms.filter((p): p is PublishPlatformId => typeof p === 'string' && isPublishPlatformId(p))
      : undefined;

    // An explicit selection must never fall back to posting to every connected service.
    if (raw.platforms !== undefined && (!platforms?.length || platforms.length !== (raw.platforms as unknown[]).length)) {
      throw Object.assign(new Error('Select at least one valid publishing destination.'),{statusCode:400,safeMessage:true});
    }

    let topicId: number | undefined;
    if (raw.topicId !== undefined && raw.topicId !== null) {
      if (typeof raw.topicId !== 'number' || !Number.isInteger(raw.topicId) || raw.topicId < 0 || raw.topicId > 2147483647) {
        throw Object.assign(new Error('topicId must be a whole number.'), { statusCode: 400 });
      }
      topicId = raw.topicId;
    }

    return { topicCode: safeCode, filename: safeName, filePath, pkg, durationSec, mode, platforms, topicId };
  }

  app.post('/api/publish/all', idempotent('publish.all'), async (req, res) => {
    try {
      const input = parsePublishBody(req.body);
      const { topicId, ...publishInput } = input;
      // Never post a master that is not the topic's current one (P3 CR-02); refused before any platform is called.
      await d.assertMasterPublishable({
        topicCode: publishInput.topicCode, filename: publishInput.filename, topicId,
        pkg: publishInput.pkg, platforms: publishInput.platforms,
      });
      const receiptsOf = (outcomes: Awaited<ReturnType<typeof d.publishEpisodeToAll>>) =>
        outcomes.flatMap((outcome) => (outcome.ok && outcome.receipt ? [outcome.receipt] : []));
      const results = await publishClaimedMaster(getSql(), publishInput.topicCode, publishInput.filename, async () => {
        const outcomes = await d.publishEpisodeToAll(publishInput);
        markIdempotencySpent();
        return outcomes;
      }, receiptsOf);
      const receipts = receiptsOf(results);
      const body: { results: typeof results; receiptsRecorded?: boolean } = { results };
      if (topicId !== undefined && receipts.length > 0) {
        body.receiptsRecorded = (await recordReceiptsWithRetry(topicId, receipts)).recorded;
        const wsId = currentWorkspaceId();
        void recordActualPublishForTopic(getSql(), { workspaceId: wsId, topicId, receipts, source: 'receipt' })
          .then((ids) => {
            for (const id of ids) void pushScheduleToConnectedCalendars(getSql(), wsId, id).catch(() => undefined);
          })
          .catch((e) => logSwallowedError(e, 'updating schedule actual publish time after publish/all failed'));
      }
      res.json(body);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.post('/api/publish/:platform', idempotent('publish.platform'), async (req, res) => {
    try {
      const platform = req.params.platform;
      if (!isPublishPlatformId(platform)) {
        res.status(404).json({ error: 'Unknown publishing platform.' });
        return;
      }
      const input = parsePublishBody(req.body);
      const { topicId, ...publishInput } = input;
      await d.assertMasterPublishable({
        topicCode: publishInput.topicCode, filename: publishInput.filename, topicId,
        pkg: publishInput.pkg, platforms: [platform],
      });
      const receipt = await publishClaimedMaster(getSql(), publishInput.topicCode, publishInput.filename, async () => {
        const posted = await d.publishEpisodeToPlatform(platform, publishInput);
        markIdempotencySpent();
        return posted;
      }, (posted) => [posted]);
      const body: { receipt: typeof receipt; receiptsRecorded?: boolean } = { receipt };
      if (topicId !== undefined) {
        body.receiptsRecorded = (await recordReceiptsWithRetry(topicId, [receipt])).recorded;
        const wsId = currentWorkspaceId();
        void recordActualPublishForTopic(getSql(), { workspaceId: wsId, topicId, receipts: [receipt], source: 'receipt' })
          .then((ids) => {
            for (const id of ids) void pushScheduleToConnectedCalendars(getSql(), wsId, id).catch(() => undefined);
          })
          .catch((e) => logSwallowedError(e, 'updating schedule actual publish time after publish/:platform failed'));
      }
      res.json(body);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });
}
