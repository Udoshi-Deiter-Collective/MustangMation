import { z } from 'zod';
import express, { type Express } from 'express';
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
import type { ProductionRun, PublishingPackage, TopicItem, VideoFormat } from '../src/types/pipeline';
import { toStorageError } from './db/errors';
import { readItem } from './db/workspaceRepository';
import { getSql } from './db/pool';
import { renderHeadlessMaster, renderWorkspaceMaster } from './headlessRenderer';
import { idempotent } from './idempotency';
import { markIdempotencySpent } from './idempotencySpend';
import { handleMediaUpload } from './mediaUpload';
import { probeMediaFile, transcodeMasterMp4 } from './mediaEngine';
import { getLogger } from './logger';
import { getCorrelationId } from './requestContext';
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
import { recordArtifactOrFail, recordArtifactWithRetry, recordReceiptsWithRetry, ttsReplayHooks } from './routeRecording';
import { getSceneClip, startSceneClip } from './sceneClips';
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
  runStage2ScriptGeneration,
  runStage3StoryboardGeneration,
  runStage3CriticAudit,
  runStage4TtsSynthesis,
  runStage5PackageGeneration,
  runStage5FeedbackGeneration,
  transcodeMasterMp4,
  probeMediaFile,
  renderHeadlessMaster,
  renderWorkspaceMaster,
  getSceneClip,
  startSceneClip,
  publishEpisodeToAll,
  publishEpisodeToPlatform,
  fetchReferenceLinkPreview,
};

export type PipelineProviders = typeof defaultPipelineProviders;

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

  // STAGE 3A: AI Animator Storyboard Generator
  app.post('/api/pipeline/storyboard', idempotent('pipeline.storyboard'), async (req, res) => {
    try {
      const { topic, script, learnedTemplates = [] } = req.body ?? {};
      if (!topic || !script?.beats?.length) {
        res.status(400).json({ error: 'Missing topic or Stage 2 script beats.' });
        return;
      }
      const result = await d.runStage3StoryboardGeneration({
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
      const { topic, scenes, format = 'crosspost-65s', banList = [] } = req.body ?? {};
      if (!scenes?.length) {
        res.status(400).json({ error: 'Missing storyboard scenes to audit.' });
        return;
      }
      const result = await d.runStage3CriticAudit({
        topic,
        scenes,
        format,
        banList,
      });
      markIdempotencySpent();
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 4: Gemini TTS Voiceover Synthesis (also saves WAV to disk when topicCode is provided)
  app.post('/api/pipeline/tts', idempotent('pipeline.tts', ttsReplayHooks), async (req, res) => {
    try {
      const { text, voice = 'Kore', style, topicCode } = req.body ?? {};
      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Missing voiceover script text for TTS.' });
        return;
      }
      // Validate the target before paying for synthesis, so a bad topic code never costs credits.
      const safeCode = typeof topicCode === 'string' && topicCode.trim() ? assertSafeTopicCode(topicCode) : undefined;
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

  app.post('/api/media/transcode', idempotent('media.transcode'), async (req, res) => {
    try {
      const { topicCode, videoBase64, audioWavBase64, format = 'crosspost-65s' } = req.body ?? {};
      if (typeof topicCode !== 'string' || typeof videoBase64 !== 'string' || !videoBase64) {
        res.status(400).json({ error: 'topicCode and videoBase64 are required.' });
        return;
      }
      const safeFormat: VideoFormat = format === 'rapid-30s' ? 'rapid-30s' : 'crosspost-65s';
      const result = await d.transcodeMasterMp4({
        topicCode,
        videoBase64,
        audioWavBase64: typeof audioWavBase64 === 'string' ? audioWavBase64 : undefined,
        format: safeFormat,
      });
      await recordArtifactOrFail({
        topicCode,
        source: 'browser-transcode',
        result: { ...result, narration: typeof audioWavBase64 === 'string' && audioWavBase64 ? 'saved-voiceover' : 'local-synthesis' },
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/render-headless', idempotent('media.render-headless'), async (req, res) => {
    try {
      const { topicId, topicCode, title, storyboard, format, includeBrandMark, useSavedVoiceover, voiceoverProvider } = req.body ?? {};
      if (Number.isInteger(topicId)) {
        const sql = getSql();
        // toStorageError: a DB outage is a retryable 503, and raw PostgresError fields never reach the response path.
        const rethrow = (err: unknown): never => { throw toStorageError(err); };
        const topic = await readItem(sql, 'topic', topicId).catch(rethrow);
        const run = await readItem(sql, 'run', topicId).catch(rethrow);
        if (!topic || topic.deleted || !run || run.deleted) {
          res.status(404).json({ error: 'No production run found for this topic.' });
          return;
        }
        // renderWorkspaceMaster records its own artifact and persists the run.
        res.json(await d.renderWorkspaceMaster(topic.value as TopicItem, run.value as ProductionRun));
        return;
      }
      if (typeof topicCode !== 'string' || typeof title !== 'string' ||
          (format !== 'rapid-30s' && format !== 'crosspost-65s')) {
        res.status(400).json({ error: 'A topic ID or topic code, title, and video format is required.' });
        return;
      }
      const rendered = await d.renderHeadlessMaster({
        topicCode, title, storyboard, format,
        includeBrandMark: includeBrandMark === true,
        useSavedVoiceover: useSavedVoiceover === true,
        voiceoverProvider: ['studio', 'gemini', 'elevenlabs'].includes(voiceoverProvider) ? voiceoverProvider : undefined,
      });
      // The master exists on disk and may include paid narration/captions: a metadata failure must not fail the render.
      const { recorded } = await recordArtifactWithRetry({ topicCode, source: 'studio-render', result: rendered });
      res.json(recorded ? rendered : { ...rendered, artifactRecorded: false });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.get('/api/media/scene-clips/:topicCode/:sceneNumber', async (req, res) => {
    try {
      res.json(await d.getSceneClip(req.params.topicCode, Number(req.params.sceneNumber)));
    } catch (error) {
      const { status, ...body } = formatApiError(error);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/scene-clips/:topicCode/:sceneNumber', idempotent('media.scene-clips'), async (req, res) => {
    try {
      const { topicCode, sceneNumber } = req.params;
      const clip = req.body?.refresh === true
        ? await d.getSceneClip(topicCode, Number(sceneNumber), true)
        : await d.startSceneClip(topicCode, Number(sceneNumber), req.body?.prompt);
      markIdempotencySpent();
      res.json(clip);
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

  app.delete('/api/media/artifacts/:topicCode', (req, res) => {
    try {
      const safeCode = assertSafeTopicCode(req.params.topicCode);
      const result = deleteTopicArtifacts(safeCode);
      res.json({ ok: true, topicCode: safeCode, ...result });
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
      const results = await d.publishEpisodeToAll(publishInput);
      markIdempotencySpent();
      const receipts = results.flatMap((outcome) => (outcome.ok && outcome.receipt ? [outcome.receipt] : []));
      const body: { results: typeof results; receiptsRecorded?: boolean } = { results };
      if (topicId !== undefined && receipts.length > 0) {
        body.receiptsRecorded = (await recordReceiptsWithRetry(topicId, receipts)).recorded;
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
      const receipt = await d.publishEpisodeToPlatform(platform, publishInput);
      markIdempotencySpent();
      const body: { receipt: typeof receipt; receiptsRecorded?: boolean } = { receipt };
      if (topicId !== undefined) {
        body.receiptsRecorded = (await recordReceiptsWithRetry(topicId, [receipt])).recorded;
      }
      res.json(body);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });
}
