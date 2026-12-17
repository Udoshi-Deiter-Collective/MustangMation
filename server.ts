import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import type { PublishingPackage, VideoFormat } from './src/types/pipeline';
import type { PublishPlatformId } from './src/types/admin';
import { registerAdminRoutes, requireSession, sameOriginMutation, sessionUser } from './server/adminAuth';
import { apiErrorHandler } from './server/errorHandler';
import { getLogger } from './server/logger';
import { correlationMiddleware, rebindRequestContext, setContextUser } from './server/requestContext';
import { isPublishPlatformId, publishEpisodeToAll, publishEpisodeToPlatform, type PublishMode } from './server/publishers';
import { resolveTrustProxy } from './server/trustProxy';
import { getCredential } from './server/adminSettings';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  deleteTopicArtifacts,
  getTopicRenderDir,
  getWorkspaceRevision,
  listAllTopicArtifacts,
  listTopicArtifacts,
  loadWorkspaceFromDisk,
  resolveArtifactFilePath,
  resolveConfinedPath,
  saveWorkspaceFromClient,
} from './server/storage';
import {
  assertAllowedUploadExtension,
  detectMediaBinaries,
  getMaxVideoUploadBytes,
  ingestExternalVideo,
  probeMediaFile,
  transcodeMasterMp4,
} from './server/mediaEngine';
import {
  formatApiError,
  hasConfiguredGeminiKey,
  runStage2ScriptGeneration,
  runStage3CriticAudit,
  runStage3StoryboardGeneration,
  runStage4TtsSynthesis,
  runStage5FeedbackGeneration,
  runStage5PackageGeneration,
} from './server/pipelineService';
import { getSceneClip, startSceneClip } from './server/sceneClips';
import { renderHeadlessMaster, renderWorkspaceMaster } from './server/headlessRenderer';
import { handleMcpJsonRpc, type JsonRpcRequest } from './server/mcpServer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function isValidMcpAuth(req: express.Request): boolean {
  const configuredToken = getCredential('mcp');
  if (!configuredToken) return false;
  const authHeader = req.headers.authorization ?? '';
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) return false;
  const provided = authHeader.slice(prefix.length).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(configuredToken);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  const studioOrigin = process.env.STUDIO_ORIGIN ? new URL(process.env.STUDIO_ORIGIN) : undefined;
  const configuredHost = studioOrigin?.host;
  const remoteOrigin = studioOrigin && !['localhost', '127.0.0.1', '[::1]'].includes(studioOrigin.hostname);
  const defaultPassword = !process.env.STUDIO_ADMIN_PASSWORD || process.env.STUDIO_ADMIN_PASSWORD === 'admin';
  const behindDevelopmentGate = process.env.STUDIO_DEV_PROXY_AUTH === 'true' &&
    (process.env.STUDIO_BIND_HOST ?? '127.0.0.1') === '127.0.0.1';
  if (remoteOrigin && (process.env.NODE_ENV !== 'production' ||
      studioOrigin.protocol !== 'https:' || process.env.STUDIO_SECURE_COOKIES !== 'true' ||
      (defaultPassword && !behindDevelopmentGate))) {
    throw new Error('A non-local studio origin requires the production build, HTTPS and secure cookies. A default password also requires the development proxy gate and a loopback backend.');
  }
  // The studio serves plain HTTP, so an HTTPS origin always sits behind a reverse proxy. Without trust proxy every
  // client would share the proxy's address, and 8 bad sign-ins from anyone would lock everyone out.
  if (remoteOrigin && !process.env.STUDIO_TRUST_PROXY?.trim()) {
    throw new Error('A non-local studio origin requires STUDIO_TRUST_PROXY (usually 1) so sign-in limits apply per client.');
  }
  app.set('trust proxy', resolveTrustProxy(process.env.STUDIO_TRUST_PROXY));
  app.use(correlationMiddleware);
  app.use((req, _res, next) => {
    setContextUser(sessionUser(req));
    next();
  });
  app.use((req, res, next) => {
    const host = req.get('host');
    if (host !== configuredHost && (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host))) {
      res.status(400).send('Unrecognized studio host.');
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    }
    next();
  });
  app.use(['/api/workspace', '/api/pipeline', '/api/media', '/api/publish'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  }, requireSession, sameOriginMutation);

  const standardJson = express.json({ limit: '10mb' });
  const mediaJson = express.json({ limit: '50mb' });

  const accountJson = express.json({ limit: '16kb' });
  app.use((req, res, next) => {
    if (req.path === '/api/media/upload') {
      next();
    } else if (/^\/api\/(auth|admin)(?:\/|$)/.test(req.path)) {
      accountJson(req, res, next);
    } else if (req.path === '/api/media/transcode') {
      mediaJson(req, res, next);
    } else {
      standardJson(req, res, next);
    }
  });
  app.use(rebindRequestContext);

  registerAdminRoutes(app);
  // Health & runtime capability probe (used by Docker HEALTHCHECK and Studio UI)
  app.get('/api/health', async (_req, res) => {
    const media = await detectMediaBinaries();
    res.json({
      ok: true,
      hasGeminiKey: hasConfiguredGeminiKey(),
      ffmpegAvailable: media.ffmpegAvailable,
      ffprobeAvailable: media.ffprobeAvailable,
      ffmpegVersion: media.ffmpegVersion,
      mcpEndpoint: '/api/mcp',
      mcpAuthProtected: true,
    });
  });

  // Local Disk Workspace Persistence
  app.get('/api/workspace', (_req, res) => {
    try {
      const workspace = loadWorkspaceFromDisk();
      res.setHeader('ETag', getWorkspaceRevision(workspace));
      res.json(workspace);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.put('/api/workspace', (req, res) => {
    try {
      const saved = saveWorkspaceFromClient(req.body, req.get('If-Match'));
      res.setHeader('ETag', getWorkspaceRevision(loadWorkspaceFromDisk()));
      res.json({ ok: true, topicCount: saved.topics.length });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 2: AI Script Writer
  app.post('/api/pipeline/script', async (req, res) => {
    try {
      const { topic, pillarName, format = 'crosspost-65s', learnedHooks = [], banList = [] } =
        req.body ?? {};
      if (!topic?.title || !topic?.learningPearl) {
        res.status(400).json({ error: 'Missing required topic title or learningPearl.' });
        return;
      }
      const result = await runStage2ScriptGeneration({
        topic,
        pillarName: String(pillarName ?? ''),
        format,
        learnedHooks,
        banList,
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 3A: AI Animator Storyboard Generator
  app.post('/api/pipeline/storyboard', async (req, res) => {
    try {
      const { topic, script, learnedTemplates = [] } = req.body ?? {};
      if (!topic || !script?.beats?.length) {
        res.status(400).json({ error: 'Missing topic or Stage 2 script beats.' });
        return;
      }
      const result = await runStage3StoryboardGeneration({
        topic,
        script,
        learnedTemplates,
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 3B: Critic Verification & Refinement Gate
  app.post('/api/pipeline/critic', async (req, res) => {
    try {
      const { topic, scenes, format = 'crosspost-65s', banList = [] } = req.body ?? {};
      if (!scenes?.length) {
        res.status(400).json({ error: 'Missing storyboard scenes to audit.' });
        return;
      }
      const result = await runStage3CriticAudit({
        topic,
        scenes,
        format,
        banList,
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 4: Gemini TTS Voiceover Synthesis (also saves WAV to disk when topicCode is provided)
  app.post('/api/pipeline/tts', async (req, res) => {
    try {
      const { text, voice = 'Kore', style, topicCode } = req.body ?? {};
      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Missing voiceover script text for TTS.' });
        return;
      }
      const result = await runStage4TtsSynthesis({ text, voice, style });

      let savedFilename: string | undefined;
      if (typeof topicCode === 'string' && topicCode.trim()) {
        const safeCode = assertSafeTopicCode(topicCode);
        savedFilename = `VID_${safeCode}_voiceover.wav`;
        const wavPath = resolveArtifactFilePath(safeCode, savedFilename);
        fs.writeFileSync(wavPath, Buffer.from(result.audioBase64, 'base64'));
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
  app.post('/api/media/upload', async (req, res) => {
    let workDir: string | null = null;
    try {
      const rawTopicCode = typeof req.query.topicCode === 'string' ? req.query.topicCode : '';
      const rawFilename = typeof req.query.filename === 'string' ? req.query.filename : '';
      const rawFormat = typeof req.query.format === 'string' ? req.query.format : 'auto';
      const normalize = req.query.normalize === 'true';
      const sourceTool = typeof req.query.sourceTool === 'string' ? req.query.sourceTool : undefined;

      if (!rawTopicCode || !rawFilename) {
        res.status(400).json({ error: 'topicCode and filename query parameters are required.' });
        return;
      }

      let safeCode: string;
      try {
        safeCode = assertSafeTopicCode(rawTopicCode);
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
        return;
      }
      const ext = assertAllowedUploadExtension(rawFilename);
      const maxBytes = getMaxVideoUploadBytes();
      const maxMb = Math.round(maxBytes / (1024 * 1024));

      const declaredLength = Number(req.headers['content-length']);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        res.status(413).json({ error: `Video exceeds the ${maxMb} MB upload limit.` });
        return;
      }

      const topicDir = getTopicRenderDir(safeCode);
      workDir = fs.mkdtempSync(resolveConfinedPath(topicDir, '.upload-'));
      const tempFilePath = resolveConfinedPath(workDir, `source${ext}`);

      const bytesWritten = await new Promise<number>((resolve, reject) => {
        const out = fs.createWriteStream(tempFilePath);
        let total = 0;
        let settled = false;

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          out.destroy();
          reject(err);
        };

        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.pause();
            fail(
              Object.assign(new Error(`Video exceeds the ${maxMb} MB upload limit.`), {
                statusCode: 413,
              }),
            );
            return;
          }
          if (!out.write(chunk)) {
            req.pause();
            out.once('drain', () => req.resume());
          }
        });

        req.on('end', () => {
          if (!settled) out.end();
        });
        req.on('aborted', () => fail(Object.assign(new Error('Upload was cancelled.'), { statusCode: 499 })));
        req.on('error', (err) => fail(err));
        out.on('error', (err) => fail(err));
        out.on('finish', () => {
          if (!settled) {
            settled = true;
            resolve(total);
          }
        });
      });

      if (bytesWritten === 0) {
        res.status(400).json({ error: 'Uploaded video file is empty.' });
        return;
      }

      const formatParam: VideoFormat | 'auto' =
        rawFormat === 'crosspost-65s' || rawFormat === 'rapid-30s' ? rawFormat : 'auto';

      const result = await ingestExternalVideo({
        tempFilePath,
        topicCode: safeCode,
        originalFilename: rawFilename,
        format: formatParam,
        normalize,
        sourceTool,
      });

      res.json(result);
    } catch (err) {
      if (!res.headersSent) {
        const { status, ...body } = formatApiError(err);
        res.status(status).json(body);
      }
    } finally {
      if (workDir) {
        fs.rmSync(workDir, { force: true, recursive: true });
      }
    }
  });

  app.post('/api/media/transcode', async (req, res) => {
    try {
      const { topicCode, videoBase64, audioWavBase64, format = 'crosspost-65s' } = req.body ?? {};
      if (typeof topicCode !== 'string' || typeof videoBase64 !== 'string' || !videoBase64) {
        res.status(400).json({ error: 'topicCode and videoBase64 are required.' });
        return;
      }
      const safeFormat: VideoFormat = format === 'rapid-30s' ? 'rapid-30s' : 'crosspost-65s';
      const result = await transcodeMasterMp4({
        topicCode,
        videoBase64,
        audioWavBase64: typeof audioWavBase64 === 'string' ? audioWavBase64 : undefined,
        format: safeFormat,
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/render-headless', async (req, res) => {
    try {
      const { topicId, topicCode, title, storyboard, format, includeBrandMark, useSavedVoiceover, voiceoverProvider } = req.body ?? {};
      if (Number.isInteger(topicId)) {
        const workspace = loadWorkspaceFromDisk();
        const topic = workspace.topics.find((candidate) => candidate.id === topicId);
        const run = workspace.runs[topicId];
        if (!topic || !run) {
          res.status(404).json({ error: 'No production run found for this topic.' });
          return;
        }
        res.json(await renderWorkspaceMaster(topic, run));
        return;
      }
      if (typeof topicCode !== 'string' || typeof title !== 'string' ||
          (format !== 'rapid-30s' && format !== 'crosspost-65s')) {
        res.status(400).json({ error: 'A topic ID or topic code, title, and video format is required.' });
        return;
      }
      res.json(await renderHeadlessMaster({
        topicCode, title, storyboard, format,
        includeBrandMark: includeBrandMark === true,
        useSavedVoiceover: useSavedVoiceover === true,
        voiceoverProvider: ['studio', 'gemini', 'elevenlabs'].includes(voiceoverProvider) ? voiceoverProvider : undefined,
      }));
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.get('/api/media/scene-clips/:topicCode/:sceneNumber', async (req, res) => {
    try {
      res.json(await getSceneClip(req.params.topicCode, Number(req.params.sceneNumber)));
    } catch (error) {
      const { status, ...body } = formatApiError(error);
      res.status(status).json(body);
    }
  });

  app.post('/api/media/scene-clips/:topicCode/:sceneNumber', async (req, res) => {
    try {
      const { topicCode, sceneNumber } = req.params;
      const clip = req.body?.refresh === true
        ? await getSceneClip(topicCode, Number(sceneNumber), true)
        : await startSceneClip(topicCode, Number(sceneNumber), req.body?.prompt);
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
      const report = await probeMediaFile({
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
  app.post('/api/pipeline/publish-package', async (req, res) => {
    try {
      const { topic, pillarName, script } = req.body ?? {};
      if (!topic || !script) {
        res.status(400).json({ error: 'Missing topic or script for publishing package.' });
        return;
      }
      const result = await runStage5PackageGeneration({
        topic,
        pillarName: String(pillarName ?? ''),
        script,
      });
      res.json(result);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // STAGE 5C: Automated Telemetry Feedback Loop Generator
  app.post('/api/pipeline/feedback', async (req, res) => {
    try {
      const { topic, telemetry, candidateTopics = [] } = req.body ?? {};
      if (!topic || !telemetry?.length) {
        res.status(400).json({ error: 'Missing topic or telemetry rows.' });
        return;
      }
      const result = await runStage5FeedbackGeneration({
        topic,
        telemetry,
        candidateTopics,
      });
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

    return { topicCode: safeCode, filename: safeName, filePath, pkg, durationSec, mode, platforms };
  }

  app.post('/api/publish/all', async (req, res) => {
    try {
      const input = parsePublishBody(req.body);
      const results = await publishEpisodeToAll(input);
      res.json({ results });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  app.post('/api/publish/:platform', async (req, res) => {
    try {
      const platform = req.params.platform;
      if (!isPublishPlatformId(platform)) {
        res.status(404).json({ error: 'Unknown publishing platform.' });
        return;
      }
      const input = parsePublishBody(req.body);
      const receipt = await publishEpisodeToPlatform(platform, input);
      res.json({ receipt });
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  });

  // MODEL CONTEXT PROTOCOL (MCP) Streamable HTTP JSON-RPC 2.0 Endpoint
  app.post('/api/mcp', async (req, res) => {
    let tokenValid: boolean;
    try {
      tokenValid = isValidMcpAuth(req);
    } catch {
      res.status(503).json({ error: 'MCP access settings are unavailable.' });
      return;
    }
    if (!tokenValid) {
      res.status(401).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: invalid or missing MCP Bearer token.' },
      });
      return;
    }

    setContextUser('mcp-bearer');
    const body = req.body as JsonRpcRequest;
    let response: Awaited<ReturnType<typeof handleMcpJsonRpc>>;
    try {
      response = await handleMcpJsonRpc(body);
    } catch (err) {
      const { status, ...errBody } = formatApiError(err);
      res.status(status).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: errBody.error } });
      return;
    }
    if (response === null) {
      res.status(204).end();
      return;
    }
    res.json(response);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use(apiErrorHandler);
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: studioOrigin ? [studioOrigin.hostname] : [],
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  const bindHost = process.env.STUDIO_BIND_HOST || '127.0.0.1';
  httpServer.listen(port, bindHost, () => {
    getLogger().info({ port, bindHost }, 'Mustangmation Studio server listening');
  });
}

createApp().catch((err) => {
  getLogger().fatal({ err }, 'Failed to start Mustangmation Studio server');
  process.exit(1);
});
