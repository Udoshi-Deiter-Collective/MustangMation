/**
 * The one image a presenter video is made from (D-20): checked as a real upright 9:16 picture, stored under a name of our
 * own as a numbered `presenter_image` version, and recorded on the run.
 *
 * The bytes are untrusted, so they are never decoded in this process: @napi-rs/canvas 0.1.100 crashes Node outright on a
 * truncated file, which would let one bad upload stop the studio. FFprobe decodes them in a child process instead, with a
 * pixel limit that is applied before any picture memory is allocated.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { PresenterImage, ProductionRun, Stage4ProducerOutput } from '../src/types/pipeline';
import type { FieldChange } from '../src/types/storage';
import { buildStage4FromStoryboard } from '../src/utils/productionRun';
import { getSql, type Sql } from './db/pool';
import { applyWriteBatch, readItem } from './db/workspaceRepository';
import { logSwallowedError } from './logger';
import { formatApiError } from './pipelineService';
import { activateVersionIn, cancelVersion, completeVersion, reserveVersion, type PresenterImageExt } from './provenance/artifacts';
import { getRequestContext } from './requestContext';
import { assertSafeTopicCode, getTopicRenderDir, resolveArtifactFilePath, resolveConfinedPath } from './storage';

const execFileAsync = promisify(execFile);

export const MAX_PRESENTER_IMAGE_BYTES = 10 * 1024 * 1024;
const MIN_SIDE = 720;
const MAX_SIDE = 6_000;
const ASPECT = 9 / 16;
const ASPECT_TOLERANCE = 0.02;
const PROBE_TIMEOUT_MS = 15_000;
const MAX_WRITE_ATTEMPTS = 3;

const TOO_BIG = 'The image is larger than 10 MB. Export a smaller one and upload it again.';
const NOT_AN_IMAGE = 'Upload a PNG, JPEG or WebP image.';
const UNREADABLE = 'That image could not be opened. It may be damaged, animated, or larger than 6,000 pixels on a side.';
const SIDEWAYS = 'That photo is stored on its side. Save it again upright, then upload it.';
const EMPTY = 'The uploaded image is empty.';
const CONSUMED_BODY = 'Send the image itself as the request body (for example Content-Type: image/png), not JSON.';
const NO_TOPIC = 'No topic with this code was found.';
const NO_STORYBOARD = 'Generate a storyboard for this topic before adding a presenter image.';
const RUN_CHANGED = 'The run changed while the image was being saved. Upload it again.';

const httpError = (statusCode: number, message: string): Error => Object.assign(new Error(message), { statusCode });

export interface PresenterImageInfo { ext: PresenterImageExt; width: number; height: number; sha256: string }
/** Why an image cannot be used, in words for the editor, with the HTTP status that fits. */
export interface PresenterImageRefusal { refused: string; status: 413 | 415 | 422 }

/** The type the bytes say they are; the client's file name and content type are never looked at. */
function sniff(buffer: Buffer): { ext: PresenterImageExt; demuxer: string } | null {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { ext: 'png', demuxer: 'png_pipe' };
  if (buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return { ext: 'jpg', demuxer: 'jpeg_pipe' };
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', demuxer: 'webp_pipe' };
  return null;
}

const probeSchema = z.object({
  frames: z.array(z.object({
    width: z.number(), height: z.number(),
    side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
  })).default([]),
});

/** Decodes the picture in a child process; null when it cannot be decoded. */
async function decode(buffer: Buffer, demuxer: string): Promise<{ width: number; height: number; sideways: boolean } | null> {
  const running = execFileAsync('ffprobe', [
    '-v', 'error', '-err_detect', 'explode', '-max_pixels', String(MAX_SIDE * MAX_SIDE), '-protocol_whitelist', 'pipe',
    '-f', demuxer, '-read_intervals', '%+#1', '-show_entries', 'frame=width,height:frame_side_data=rotation', '-of', 'json', 'pipe:0',
  ], { timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
  // FFprobe can stop reading as soon as it has seen enough; the broken pipe is not an error of ours.
  running.child.stdin?.on('error', () => undefined);
  running.child.stdin?.end(buffer);
  let stdout: string;
  try {
    ({ stdout } = await running);
  } catch (err) {
    const { code, killed } = err as { code?: unknown; killed?: boolean };
    if (killed) throw httpError(503, 'The image could not be checked in time. Upload it again.');
    if (typeof code !== 'number') throw err;
    return null;
  }
  const frame = probeSchema.parse(JSON.parse(stdout)).frames[0];
  if (!frame) return null;
  const sideways = (frame.side_data_list ?? []).some((d) => Math.abs(d.rotation ?? 0) % 180 === 90);
  return { width: frame.width, height: frame.height, sideways };
}

function shapeProblem(width: number, height: number): string | null {
  const size = `The image is ${width} x ${height} pixels.`;
  if (Math.abs(width / height - ASPECT) > ASPECT_TOLERANCE) return `${size} A presenter image must be upright 9:16, for example 1080 x 1920.`;
  if (Math.min(width, height) < MIN_SIDE) return `${size} Each side must be at least ${MIN_SIDE} pixels; 1080 x 1920 works best.`;
  if (Math.max(width, height) > MAX_SIDE) return `${size} No side may be longer than 6,000 pixels.`;
  return null;
}

export async function validatePresenterImage(buffer: Buffer): Promise<PresenterImageInfo | PresenterImageRefusal> {
  if (buffer.length > MAX_PRESENTER_IMAGE_BYTES) return { refused: TOO_BIG, status: 413 };
  const type = sniff(buffer);
  if (!type) return { refused: NOT_AN_IMAGE, status: 415 };
  const picture = await decode(buffer, type.demuxer);
  if (!picture) return { refused: UNREADABLE, status: 422 };
  if (picture.sideways) return { refused: SIDEWAYS, status: 422 };
  const problem = shapeProblem(picture.width, picture.height);
  if (problem) return { refused: problem, status: 422 };
  return { ext: type.ext, width: picture.width, height: picture.height, sha256: createHash('sha256').update(buffer).digest('hex') };
}

function isBodyConsumed(req: Request): boolean {
  return req.readableEnded || (req as Request & { _body?: boolean })._body === true;
}

/** Reads the raw body, giving up as soon as it passes the limit: a chunked upload declares no length. */
function readImageBody(req: Request): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_PRESENTER_IMAGE_BYTES) {
        req.pause();
        req.removeAllListeners('data');
        reject(httpError(413, TOO_BIG));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('aborted', () => reject(httpError(499, 'Upload was cancelled.')));
    req.on('error', reject);
  });
}

/** Records the image on the run and makes its version the current one in a single transaction. */
async function recordOnRun(sql: Sql, topicId: number, topicCode: string, image: PresenterImage): Promise<void> {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
    const stored = await readItem(sql, 'run', topicId);
    const run = stored?.value as ProductionRun | null | undefined;
    if (!stored || !run?.stage3) throw httpError(409, NO_STORYBOARD);
    let change: FieldChange;
    if (run.stage4) {
      change = { field: 'stage4.presenterImage', base: run.stage4.presenterImage, next: image };
    } else {
      const stage4: Stage4ProducerOutput = { ...buildStage4FromStoryboard(topicCode, run.stage3), presenterImage: image };
      change = { field: 'stage4', base: undefined, next: stage4 };
    }
    const { results } = await applyWriteBatch(
      sql, [{ op: 'update', kind: 'run', id: topicId, baseVersion: stored.version, changes: [change] }],
      { atomic: true, onCommit: async (tx) => { await activateVersionIn(tx, image.versionId); } },
    );
    if (results[0].status === 'applied' || results[0].status === 'unchanged') return;
    if (results[0].status === 'rejected') throw httpError(409, results[0].error);
  }
  throw httpError(409, RUN_CHANGED);
}

async function storeImage(sql: Sql, topicId: number, topicCode: string, bytes: Buffer, info: PresenterImageInfo): Promise<PresenterImage> {
  const ctx = getRequestContext();
  const { ext, ...details } = info;
  const version = await reserveVersion(sql, {
    topicCode, kind: 'presenter_image', sceneNumber: null, fingerprint: info.sha256, revisions: {}, jobId: null,
    provider: 'upload', model: null, createdBy: ctx?.userId ?? null, createdByLabel: ctx?.user ?? 'Unknown', ext,
  });
  const temp = resolveConfinedPath(getTopicRenderDir(topicCode), `.presenter-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx' });
    await fs.rename(temp, resolveArtifactFilePath(topicCode, version.filename));
    await completeVersion(sql, version.id, { details: { ...details, sizeBytes: bytes.length } });
    const image: PresenterImage = { versionId: version.id, filename: version.filename, ...details };
    await recordOnRun(sql, topicId, topicCode, image);
    return image;
  } catch (err) {
    await fs.rm(temp, { force: true });
    await cancelVersion(sql, version.id).catch((e: unknown) => logSwallowedError(e, 'an unused presenter image could not be removed', { versionId: version.id }));
    throw err;
  }
}

export interface PresenterImageRouteDeps {
  /** Topic id for a code in the caller's own library, or null. */
  topicIdForCode: (topicCode: string) => Promise<number | null>;
}

/** POST /api/media/presenter-image/:topicCode with the image as the raw body. Everything cheap is checked before reading it. */
export async function handlePresenterImageUpload(req: Request, res: Response, deps: PresenterImageRouteDeps): Promise<void> {
  try {
    const topicCode = assertSafeTopicCode(req.params.topicCode);
    if (Number(req.headers['content-length']) > MAX_PRESENTER_IMAGE_BYTES) throw httpError(413, TOO_BIG);
    if (isBodyConsumed(req)) throw httpError(415, CONSUMED_BODY);
    const sql = getSql();
    const topicId = await deps.topicIdForCode(topicCode);
    if (topicId === null) throw httpError(404, NO_TOPIC);
    if (!((await readItem(sql, 'run', topicId))?.value as ProductionRun | null | undefined)?.stage3) throw httpError(409, NO_STORYBOARD);

    const bytes = await readImageBody(req);
    if (bytes.length === 0) throw httpError(400, EMPTY);
    const checked = await validatePresenterImage(bytes);
    if ('refused' in checked) throw httpError(checked.status, checked.refused);
    const { versionId, filename, width, height } = await storeImage(sql, topicId, topicCode, bytes, checked);
    res.json({ versionId, filename, width, height });
  } catch (err) {
    if (res.headersSent) return;
    const { status, ...body } = formatApiError(err);
    res.status(status).json(body);
  }
}
