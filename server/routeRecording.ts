import fs from 'fs';
import type { MasterRenderResult } from '../src/types/media';
import type { PublishReceipt } from '../src/types/pipeline';
import { toStorageError } from './db/errors';
import { getSql } from './db/pool';
import { recordPublishReceipts, recordRenderArtifact } from './db/workspaceRepository';
import type { IdempotentOptions } from './idempotency';
import { getLogger } from './logger';
import { recordImportedMasterVersion, settleImportedMasterVersion, type ArtifactVersionRecord } from './provenance/artifacts';
import { getCorrelationId, getRequestContext } from './requestContext';
import { assertSafeFilename, assertSafeTopicCode, resolveArtifactFilePath } from './storage';

interface AudioRef { topicCode: string; filename: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// The WAV is already saved on disk, so the idempotency row stores a reference, not megabytes of base64.
export const ttsReplayHooks: IdempotentOptions = {
  compact(body, req) {
    if (!isRecord(body) || typeof body.savedFilename !== 'string') return body;
    const topicCode = isRecord(req.body) ? req.body.topicCode : undefined;
    if (typeof topicCode !== 'string') return body;
    try {
      const safeCode = assertSafeTopicCode(topicCode);
      const filename = assertSafeFilename(body.savedFilename);
      const { audioBase64: _audio, ...rest } = body;
      return { ...rest, audioRef: { topicCode: safeCode, filename } satisfies AudioRef };
    } catch {
      return body;
    }
  },
  expand(stored) {
    if (!isRecord(stored) || !isRecord(stored.audioRef)) return stored;
    const { audioRef, ...rest } = stored;
    const ref = audioRef as Partial<AudioRef>;
    if (typeof ref.topicCode !== 'string' || typeof ref.filename !== 'string') {
      throw Object.assign(new Error('The saved voiceover file is missing; generate it again.'), { statusCode: 410 });
    }
    const filePath = resolveArtifactFilePath(assertSafeTopicCode(ref.topicCode), assertSafeFilename(ref.filename));
    try {
      return { ...rest, audioBase64: fs.readFileSync(filePath).toString('base64') };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw Object.assign(new Error('The saved voiceover file is missing; generate it again.'), { statusCode: 410 });
      }
      throw err;
    }
  },
};

const RETRY_WAITS_MS = [100, 400];

type ArtifactSource = 'studio-render' | 'external-upload' | 'browser-transcode';

/**
 * Uploaded and browser-transcoded masters become versions too (D-16, D-17). Studio renders are versioned by the render
 * job itself. A failure here is logged, never thrown: the master is already on disk.
 */
async function recordImportedVersion(input: { topicCode: string; source: ArtifactSource; result: MasterRenderResult; reserved?: ArtifactVersionRecord }): Promise<void> {
  if (input.source === 'studio-render') return;
  if (input.reserved) {
    // A reserved version (browser transcode, P2 WR-01) is settled or the request fails: never swallowed.
    await settleImportedMasterVersion(getSql(), input.reserved, {
      source: input.source, passed: input.result.report?.passedAllHardChecks === true, filename: input.result.filename,
      details: { qaSchema: input.result.report?.qaSchema ?? null },
    });
    return;
  }
  try {
    const ctx = getRequestContext();
    await recordImportedMasterVersion(getSql(), input.topicCode, input.result.filename, {
      source: input.source,
      passed: input.result.report?.passedAllHardChecks === true,
      createdBy: ctx?.userId ?? null,
      createdByLabel: ctx?.user ?? 'Unknown',
      details: {
        qaSchema: input.result.report?.qaSchema ?? null,
        ...(input.source === 'external-upload' && input.result.report?.campaign ? {campaign:input.result.report.campaign} : {}),
      },
    });
  } catch (err) {
    // A file name another version already owns means this file may have replaced that version's file: report it,
    // never swallow it (P2 WR-01).
    if ((err as { statusCode?: unknown }).statusCode === 409) throw err;
    getLogger().error(
      { correlationId: getCorrelationId(), topicCode: input.topicCode, sqlstate: sqlstateOf(err) },
      'imported master could not be recorded as a version',
    );
  }
}

function sqlstateOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

// A publish that reached the platform must never turn into an error: a retry would post twice.
export async function recordReceiptsWithRetry(
  topicId: number,
  receipts: PublishReceipt[],
  opts: { store?: typeof recordPublishReceipts; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ recorded: boolean }> {
  const store = opts.store ?? recordPublishReceipts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
    try {
      await store(getSql(), topicId, receipts);
      return { recorded: true };
    } catch (err) {
      lastError = err;
      if (attempt < RETRY_WAITS_MS.length) await sleep(RETRY_WAITS_MS[attempt]);
    }
  }
  getLogger().error(
    { correlationId: getCorrelationId(), topicId, receipts: receipts.length, sqlstate: sqlstateOf(lastError) },
    'publish receipts could not be recorded',
  );
  return { recorded: false };
}

/**
 * For artifacts that already cost money (a rendered master that may carry paid narration or captions): retries the
 * metadata row briefly and reports instead of throwing, so the caller can still return the master (B-WR-01).
 */
export async function recordArtifactWithRetry(
  input: { topicCode: string; source: 'studio-render' | 'external-upload' | 'browser-transcode'; result: MasterRenderResult },
  opts: { store?: typeof recordRenderArtifact; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ recorded: boolean }> {
  const store = opts.store ?? recordRenderArtifact;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
    try {
      await store(getSql(), input);
      await recordImportedVersion(input);
      return { recorded: true };
    } catch (err) {
      lastError = err;
      if (attempt < RETRY_WAITS_MS.length) await sleep(RETRY_WAITS_MS[attempt]);
    }
  }
  getLogger().error(
    { correlationId: getCorrelationId(), topicCode: input.topicCode, sqlstate: sqlstateOf(lastError) },
    'render artifact could not be recorded',
  );
  return { recorded: false };
}

export async function recordArtifactOrFail(input: {
  topicCode: string;
  source: ArtifactSource;
  result: MasterRenderResult;
  /** The version reserved before the file was written (browser transcode). */
  reserved?: ArtifactVersionRecord;
}): Promise<void> {
  try {
    await recordRenderArtifact(getSql(), input);
  } catch (err) {
    const storage = toStorageError(err);
    // A recording failure is a retryable outage from the editor's view, never a 500 bug report.
    const status = (storage as { statusCode?: unknown }).statusCode;
    if (status === undefined || status === 500) throw Object.assign(storage, { statusCode: 503 });
    throw storage;
  }
  await recordImportedVersion(input);
}
