import fs from 'fs';
import { campaignRequest, verifyFinishedMaster } from './campaign/master';
import { getSql } from './db/pool';
import { requireUserPrincipal } from './auth/context';
import type { Request, Response } from 'express';
import type { VideoFormat } from '../src/types/pipeline';
import { assertAllowedUploadExtension, getMaxVideoUploadBytes, ingestExternalVideo } from './mediaEngine';
import { formatApiError } from './pipelineService';
import { recordArtifactOrFail } from './routeRecording';
import { assertSafeTopicCode, getTopicRenderDir, resolveConfinedPath } from './storage';

const CONSUMED_BODY_MESSAGE = 'The upload body was already read by the server. Send the video as a raw body (for example Content-Type: video/mp4), not JSON.';

function isBodyConsumed(req: Request): boolean {
  // body-parser marks a parsed request with `_body`; `readableEnded` covers any other consumer.
  return req.readableEnded || (req as Request & { _body?: boolean })._body === true;
}

// POST /api/media/upload: streams an external video to a confined temp dir, then ingests it.
export async function handleMediaUpload(req: Request, res: Response): Promise<void> {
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

    // A body parser that already drained the stream means `end` will never fire again; refuse
    // up front instead of waiting forever with an open fd and a temp dir.
    if (isBodyConsumed(req)) {
      res.status(400).json({ error: CONSUMED_BODY_MESSAGE });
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

      if (isBodyConsumed(req)) {
        fail(Object.assign(new Error(CONSUMED_BODY_MESSAGE), { statusCode: 400 }));
        return;
      }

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

    const requested = campaignRequest(req.query);
    const campaign = requested
      ? await verifyFinishedMaster(getSql(), requireUserPrincipal(res).userId, requested, tempFilePath)
      : undefined;
    if (campaign && normalize) {
      res.status(400).json({ error:'Campaign files are already normalized.' });
      return;
    }
    const result = await ingestExternalVideo({
      campaign,
      tempFilePath,
      topicCode: safeCode,
      originalFilename: rawFilename,
      format: formatParam,
      normalize,
      sourceTool,
    });

    await recordArtifactOrFail({ topicCode: safeCode, source: 'external-upload', result: result.masterRender });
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
}
