import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request } from 'express';
import type { MasterRenderResult } from '../src/types/media';
import type { PublishReceipt } from '../src/types/pipeline';
import { setSqlForTests } from './db/pool';
import { replaceWorkspaceData } from './db/replaceWorkspace';
import { createTestDatabase, databaseExists, type TestDatabase } from './db/testDb';
import { recordArtifactOrFail, recordArtifactWithRetry, recordReceiptsWithRetry, ttsReplayHooks } from './routeRecording';
import { createSeedWorkspace, resolveArtifactFilePath } from './storage';
import { stripView } from '../src/utils/workspaceDiff';

const receipt: PublishReceipt = {
  id: 'rcpt-rr-1', platform: 'YouTube Shorts', platformId: 'youtube', externalPostId: 'abc',
  status: 'unlisted_checking', publishedAt: new Date().toISOString(),
};
const noSleep = async (): Promise<void> => {};
const reqFor = (body: unknown): Request => ({ body }) as Request;

async function withDb(fn: (db: TestDatabase, dataDir: string) => Promise<void>): Promise<void> {
  const db = await createTestDatabase();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-routerec-'));
  const prevDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  setSqlForTests(db.sql);
  try {
    await db.sql.begin((tx) => replaceWorkspaceData(tx, stripView(createSeedWorkspace())));
    await fn(db, dataDir);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDir;
    setSqlForTests(null);
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('tts compact stores a reference and expand restores identical audio', async () => {
  await withDb(async () => {
    const audioBase64 = Buffer.from('RIFFfakewav').toString('base64');
    fs.writeFileSync(resolveArtifactFilePath('013', 'VID_013_voiceover.wav'), Buffer.from(audioBase64, 'base64'));
    const body = { audioBase64, mimeType: 'audio/wav', savedFilename: 'VID_013_voiceover.wav' };
    const stored = ttsReplayHooks.compact!(body, reqFor({ topicCode: '013' })) as Record<string, unknown>;
    assert.equal('audioBase64' in stored, false);
    assert.deepEqual(stored.audioRef, { topicCode: '013', filename: 'VID_013_voiceover.wav' });
    const restored = await ttsReplayHooks.expand!(stored, reqFor({ topicCode: '013' }));
    assert.deepEqual(restored, body);

    const noFile = { audioBase64, mimeType: 'audio/wav' };
    assert.equal(ttsReplayHooks.compact!(noFile, reqFor({ topicCode: '013' })), noFile);
    fs.rmSync(resolveArtifactFilePath('013', 'VID_013_voiceover.wav'));
    await assert.rejects(
      async () => ttsReplayHooks.expand!(stored, reqFor({})),
      (err: Error & { statusCode?: number }) => err.statusCode === 410 && err.message === 'The saved voiceover file is missing; generate it again.',
    );
  });
});

test('tts expand refuses a traversal audioRef', async () => {
  await withDb(async () => {
    await assert.rejects(async () => ttsReplayHooks.expand!({ audioRef: { topicCode: '013', filename: '../../etc/passwd' } }, reqFor({})));
  });
});

test('receipts are recorded, retried and never throw', async () => {
  await withDb(async (db) => {
    assert.deepEqual(await recordReceiptsWithRetry(13, [receipt], { sleep: noSleep }), { recorded: true });
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.publish_receipts where topic_id = 13`;
    assert.equal(n, 1);

    let calls = 0;
    const flaky = async (): Promise<{ inserted: number; version: number | null }> => {
      calls += 1;
      if (calls < 3) throw new Error('boom');
      return { inserted: 1, version: 2 };
    };
    assert.deepEqual(await recordReceiptsWithRetry(13, [receipt], { store: flaky, sleep: noSleep }), { recorded: true });
    assert.equal(calls, 3);

    let always = 0;
    const failing = async (): Promise<never> => { always += 1; throw new Error('down'); };
    assert.deepEqual(await recordReceiptsWithRetry(13, [receipt], { store: failing, sleep: noSleep }), { recorded: false });
    assert.equal(always, 3);
  });
});

test('recordArtifactOrFail inserts a row and maps DB failure to 503', async () => {
  await withDb(async (db) => {
    const result = {
      filename: 'master_013.mp4', downloadUrl: '/x', narration: 'local-synthesis',
      report: { checks: [], passedAllHardChecks: true },
    } as unknown as MasterRenderResult;
    await recordArtifactOrFail({ topicCode: '013', source: 'studio-render', result });
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.render_artifacts`;
    assert.equal(n, 1);
    await db.sql`drop table studio.render_artifacts`;
    await assert.rejects(
      () => recordArtifactOrFail({ topicCode: '013', source: 'studio-render', result }),
      (err: Error & { statusCode?: number }) => err.statusCode === 503,
    );
  });
});

test('recordArtifactWithRetry records, retries, and reports instead of throwing after a paid render', async () => {
  await withDb(async (db) => {
    const result = {
      filename: 'master_013.mp4', downloadUrl: '/x', narration: 'generated-voiceover',
      report: { checks: [], passedAllHardChecks: true },
    } as unknown as MasterRenderResult;
    assert.deepEqual(await recordArtifactWithRetry({ topicCode: '013', source: 'studio-render', result }, { sleep: noSleep }), { recorded: true });
    const [{ n }] = await db.sql<{ n: number }[]>`select count(*)::int as n from studio.render_artifacts`;
    assert.equal(n, 1);
    let attempts = 0;
    const failing = async (): Promise<never> => { attempts += 1; throw new Error('down'); };
    assert.deepEqual(
      await recordArtifactWithRetry({ topicCode: '013', source: 'studio-render', result }, { store: failing, sleep: noSleep }),
      { recorded: false },
    );
    assert.equal(attempts, 3);
  });
});
