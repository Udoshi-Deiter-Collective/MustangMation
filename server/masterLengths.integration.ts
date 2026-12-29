/** Full-length masters from both engines, made by the real render job. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { MasterRenderResult } from '../src/types/media';
import { SERVICE_PRINCIPAL } from './auth/context';
import { bootstrapFixture } from './testSupport/fixtureStart';
import { setSqlForTests } from './db/pool';
import { createTestDatabase } from './db/testDb';
import { applyWriteBatch, readSnapshot } from './db/workspaceRepository';
import { synthesizeLocalSpeech } from './headlessAudio';
import { jobConfig } from './jobs/config';
import { createJobHandlers } from './jobs/handlers';
import { createJobRuntime, setCurrentJobRuntime } from './jobs/runtime';
import { createJobService } from './jobs/service';
import { registerMediaQaRoutes } from './mediaQaRoutes';
import { adoptLegacyArtifacts } from './provenance/adoption';
import { grantApproval } from './provenance/approvals';
import { activeVersion } from './provenance/artifacts';
import { computeProvenance } from './provenance/chain';
import { assertMasterPublishable } from './provenance/publishGate';
import { storyboardApprovalRevision } from './provenance/revisions';
import { resolveArtifactFilePath } from './storage';
import { createTestUser, principalFor, withPrincipal } from './testSupport/authHarness';
import { saveVoiceoverTake } from './testSupport/voiceoverTake';

for (const seconds of [30, 65, 'static'] as const)
  test(`a ${seconds === 'static' ? 'low-motion' : `${seconds}-second`} master through the job system meets the file limits`, async (t) => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'verio-master-lengths-'));
    const db = await createTestDatabase();
    setSqlForTests(db.sql);
    t.after(async () => {
      setSqlForTests(null);
      await db.drop();
      await rm(dataDir, { recursive: true, force: true });
    });
    await bootstrapFixture(db.sql, { dataDir });
    await adoptLegacyArtifacts(db.sql, { dataDir });
    const { workspace } = await readSnapshot(db.sql);
    const seed = workspace.runs[13]!;
    const format = seconds === 65 ? 'crosspost-65s' : 'rapid-30s';
    const totalSec = seconds === 'static' ? 30 : seconds;
    const source = seed.stage3!.scenes;
    const n = seconds === 'static' ? 1 : seconds === 65 ? 15 : source.length;
    const scenes = Array.from({ length: n }, (_, i) => ({
      ...source[seconds === 'static' ? 1 : i % source.length]!,
      sceneNumber: i + 1,
      startSec: seconds === 30 ? source[i]!.startSec : (i * totalSec) / n,
      endSec: seconds === 30 ? source[i]!.endSec : ((i + 1) * totalSec) / n,
      ...(seconds === 'static' ? { voiceover: source.map((s) => s.voiceover).join(' '), kineticText: '100 mL' } : {}),
    }));
    const topicId = 145,
      topicCode = '145';
    const created = await applyWriteBatch(
      db.sql,
      [
        {
          op: 'create',
          kind: 'topic',
          id: topicId,
          value: { ...workspace.topics.find((x) => x.id === 13)!, id: topicId, topicCode },
        },
        {
          op: 'create',
          kind: 'run',
          id: topicId,
          value: { ...seed, topicId, format, stage3: { ...seed.stage3!, scenes } },
        },
      ],
      { atomic: true },
    );
    assert.ok(
      created.results.every((r) => r.status === 'applied'),
      JSON.stringify(created.results),
    );
    const { user } = await createTestUser(db.sql, { role: 'editor' });
    await grantApproval(db.sql, {
      topicId,
      topicCode,
      stage: 'storyboard',
      revision: storyboardApprovalRevision(format, scenes),
      artifactVersionId: null,
      details: {},
      principal: principalFor(user),
      source: 'user',
      correlationId: null,
    });
    await saveVoiceoverTake(db.sql, topicCode, scenes, { starts: scenes.map((s) => s.startSec), totalSec });
    const voice = (await activeVersion(db.sql, topicCode, 'voiceover'))!;
    await writeFile(
      resolveArtifactFilePath(topicCode, voice.filename, dataDir),
      await synthesizeLocalSpeech(scenes.map((s) => s.voiceover).join(' ')),
    );
    for (const engine of ['canvas', 'compositor'] as const) {
      if (engine === 'canvas' && seconds === 'static') continue;
      const config = { ...jobConfig({ RENDER_ENGINE: engine }), pollIntervalMs: 100 };
      const handlers = createJobHandlers({ sql: db.sql, dataDir, config });
      const runtime = createJobRuntime({ sql: db.sql, dataDir, handlers, config });
      const service = createJobService({ sql: db.sql, handlers, config });
      setCurrentJobRuntime(runtime);
      runtime.start();
      const principal = { userId: null, label: 'Test', role: 'service', via: 'api' } as const;
      const start = Date.now();
      try {
        let { job } = await service.submit({ kind: 'render', topicId, force: true }, principal);
        while (!['failed', 'cancelled', 'interrupted', 'succeeded'].includes(job.state)) {
          assert.ok(Date.now() - start < 610000);
          await new Promise((resolve) => setTimeout(resolve, 250));
          job = await service.get(job.id, principal);
        }
        t.diagnostic(`${engine} ${Date.now() - start}ms`);
        assert.equal(job.state, 'succeeded', JSON.stringify(job.error));
        const { master } = job.result as { master: MasterRenderResult };
        assert.equal(master.report.qaChecks.length, 11);
        if (seconds !== 'static')
          assert.deepEqual(
            master.report.qaChecks.filter((c) => !c.passed),
            [],
          );
        const file = resolveArtifactFilePath(topicCode, master.filename, dataDir);
        const {
          streams: [v, a],
          format: info,
        } = JSON.parse(
          execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {
            encoding: 'utf8',
          }),
        );
        assert.deepEqual(
          [v.codec_name, v.width, v.height, v.pix_fmt, v.r_frame_rate, a.codec_name, a.sample_rate],
          ['h264', 1080, 1920, 'yuv420p', '30/1', 'aac', '48000'],
        );
        assert.ok(Number(v.bit_rate) >= 5000000);
        assert.ok(Math.abs(Number(info.duration) - totalSec) <= 1 / 30);
        if (engine !== 'canvas' && seconds !== 'static') {
          const { details } = (await activeVersion(db.sql, topicCode, 'master'))!;
          assert.deepEqual([details.engine, details.clock], [engine, 'narration-1']);
          assert.ok((await computeProvenance(db.sql, topicId, { dataDir }))?.masterCurrent);
          await assertMasterPublishable(db.sql, { topicCode, topicId, filename: master.filename, dataDir });
          const app = express().use(express.json()).use(withPrincipal(SERVICE_PRINCIPAL));
          registerMediaQaRoutes(app, { sql: db.sql, dataDir });
          const server = app.listen(0);
          try {
            const res = await fetch(
              `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/topics/145/master/requalify`,
              { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
            );
            const body = await res.json();
            assert.equal(res.status, 200, JSON.stringify(body));
            assert.ok(body.report.passedAllHardChecks);
          } finally {
            await new Promise((r) => server.close(r));
          }
        }
      } finally {
        await runtime.stop(2000);
        setCurrentJobRuntime(null);
      }
    }
  });
