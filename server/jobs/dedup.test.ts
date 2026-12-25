/**
 * JOB-04 / D-07: paid work is never paid twice. A counting fake Runway (injected fetch, instant sleep) proves ten
 * concurrent identical submissions make one provider call, New take makes exactly one more, and neither a retry nor
 * the runtime's automatic retry resubmits after spend. No real provider is reachable from this file.
 *
 * The paid job is a whole video. A stand-in `ffprobe` reads the fake download, so these rules are also checked on
 * machines without FFmpeg.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { NO_VIDEO_PROVIDERS } from '../../src/utils/wholeVideo';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, createdTestDatabaseNames, databaseExists, type TestDatabase } from '../db/testDb';
import { RUNWAY_API } from '../sceneClips';
import { adoptLegacyArtifacts } from '../provenance/adoption';
import { createSeedWorkspace } from '../storage';
import { jobConfig, type JobConfig } from './config';
import { createVideoHandler } from './handlers/video';
import { createJobRuntime } from './runtime';
import { createJobService, type JobService } from './service';
import type { JobPrincipal } from './types';

const searchPath = process.env.PATH;
let toolDir = '';
before(() => {
  toolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dedup-ffprobe-'));
  const answer = JSON.stringify({ format: { duration: '30' }, streams: [{ codec_type: 'video' }] });
  fs.writeFileSync(path.join(toolDir, 'ffprobe'), `#!/bin/sh\necho '${answer}'\n`, { mode: 0o755 });
  process.env.PATH = `${toolDir}${path.delimiter}${searchPath}`;
});

after(async () => {
  process.env.PATH = searchPath;
  fs.rmSync(toolDir, { recursive: true, force: true });
  for (const name of createdTestDatabaseNames()) assert.equal(await databaseExists(name), false, `${name} should have been dropped`);
});

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
const OUT = 'https://cdn.cloudfront.net/film.mp4';
const principal: JobPrincipal = { userId: null, label: 'Ana', role: 'editor', via: 'api' };

type Mode = 'ok' | 'failed' | 'poll502';

function countingRunway() {
  const counts = { post: 0, poll: 0, download: 0 };
  const state = { mode: 'ok' as Mode };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === `${RUNWAY_API}/text_to_video` && method === 'POST') {
      counts.post += 1;
      return Response.json({ id: randomUUID() });
    }
    if (url.startsWith(`${RUNWAY_API}/tasks/`)) {
      counts.poll += 1;
      if (state.mode === 'poll502') return new Response('bad gateway', { status: 502 });
      return Response.json(state.mode === 'failed' ? { status: 'FAILED' } : { status: 'SUCCEEDED', output: [OUT] });
    }
    if (url.startsWith('https://')) {
      counts.download += 1;
      return new Response(MP4);
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { counts, state, fetchImpl };
}

async function setup(): Promise<{ db: TestDatabase; dataDir: string; service: JobService; fake: ReturnType<typeof countingRunway>; stop(): Promise<void> }> {
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, structuredClone(stripView(createSeedWorkspace()))));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dedup-'));
  await adoptLegacyArtifacts(db.sql, { dataDir });
  const config: JobConfig = {
    ...jobConfig({}), pollIntervalMs: 25, clipPollIntervalMs: 1, videoPollTimeoutMs: 600_000,
    retry: { maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 20, totalCapMs: 5000 },
  };
  const fake = countingRunway();
  const handler = createVideoHandler({
    sql: db.sql, dataDir, config, fetchImpl: fake.fetchImpl, routing: () => 'one-pass',
    ready: () => ({ ...NO_VIDEO_PROVIDERS, runway: true }), headers: () => ({ Authorization: 'Bearer test' }),
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const t = setTimeout(resolve, Math.min(ms, 2));
      signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    }),
  });
  const handlers = { video: handler };
  const service = createJobService({ sql: db.sql, handlers, config });
  const rt = createJobRuntime({ sql: db.sql, handlers, config, dataDir });
  rt.start();
  return {
    db, dataDir, service, fake,
    async stop() {
      await rt.stop(200);
      fs.rmSync(dataDir, { recursive: true, force: true });
      await db.drop();
    },
  };
}

const film = { kind: 'video', topicId: 13 };
const done = (service: JobService, id: string) => service.wait(id, 15_000, null);
const newTakes = async (db: TestDatabase): Promise<number> =>
  (await db.sql<{ n: number }[]>`select count(*)::int as n from studio.audit_events where action = 'job.new_take'`)[0].n;

test('ten concurrent identical paid submissions make one provider call; New take makes exactly one more', async () => {
  const env = await setup();
  try {
    const results = await Promise.all(Array.from({ length: 10 }, () => env.service.submit(film, principal)));
    assert.equal(new Set(results.map((r) => r.job.id)).size, 1);
    const finished = await done(env.service, results[0].job.id);
    assert.equal(finished.state, 'succeeded', finished.error?.message ?? '');
    assert.equal(env.fake.counts.post, 1);
    assert.equal(env.fake.counts.download, 1);

    const again = await env.service.submit(film, principal);
    assert.equal(again.deduplicated, 'succeeded');
    assert.equal(again.job.id, results[0].job.id);
    assert.equal(env.fake.counts.post, 1);

    const take = await env.service.submit({ ...film, force: true }, principal);
    assert.notEqual(take.job.id, results[0].job.id);
    assert.equal((await done(env.service, take.job.id)).state, 'succeeded');
    assert.equal(env.fake.counts.post, 2);
    assert.equal(await newTakes(env.db), 1);
  } finally {
    await env.stop();
  }
});

test('a failed task is not auto-retried; retry resumes the same task and never pays again; only force pays', async () => {
  const env = await setup();
  try {
    env.fake.state.mode = 'failed';
    const first = await env.service.submit(film, principal);
    const failed = await done(env.service, first.job.id);
    assert.equal(failed.state, 'failed');
    assert.equal(env.fake.counts.post, 1);

    const retried = await env.service.retry(failed.id, principal, {});
    assert.notEqual(retried.job.id, failed.id);
    const [{ task }] = await env.db.sql<{ task: string | null }[]>`select provider_task_id as task from studio.jobs where id = ${retried.job.id}`;
    const [{ original }] = await env.db.sql<{ original: string | null }[]>`select provider_task_id as original from studio.jobs where id = ${failed.id}`;
    assert.ok(task && task === original, 'the retry carries the original provider task id');
    assert.equal((await done(env.service, retried.job.id)).state, 'failed');
    assert.equal(env.fake.counts.post, 1);

    env.fake.state.mode = 'ok';
    const paid = await env.service.submit({ ...film, force: true }, principal);
    assert.equal((await done(env.service, paid.job.id)).state, 'succeeded');
    assert.equal(env.fake.counts.post, 2);
  } finally {
    await env.stop();
  }
});

test('runtime auto-retry never resubmits after spend when status polls keep failing', async () => {
  const env = await setup();
  try {
    env.fake.state.mode = 'poll502';
    const submitted = await env.service.submit(film, principal);
    const failed = await done(env.service, submitted.job.id);
    assert.equal(failed.state, 'failed');
    assert.equal(env.fake.counts.post, 1);
    assert.ok(env.fake.counts.poll >= 6, `polled ${env.fake.counts.poll} times`);
  } finally {
    await env.stop();
  }
});
