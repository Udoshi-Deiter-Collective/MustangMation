import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProductionRun } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createSeedWorkspace } from '../storage';
import { PROVENANCE_ADOPTION_LOCK } from '../db/locks';
import { importWorkspaceDocument } from '../db/workspaceImport';
import { adoptLegacyArtifacts, adoptTopicIfNeeded } from './adoption';
import { listVersions } from './artifacts';
import {
  jobFingerprint, masterInputRevision, runRevisions, sceneNarrationHashes, storyboardApprovalRevision, voiceoverFingerprint,
} from './revisions';

const TASK = '123e4567-e89b-12d3-a456-426614174000';
const MASTER = 'VID_013_1080x1920_30fps_master.mp4';

interface Fixture { db: TestDatabase; dataDir: string; run: ProductionRun; title: string }

async function fixture(opts: { approved?: boolean; passed?: boolean; masterFile?: boolean; receipt?: boolean } = {}): Promise<Fixture> {
  const { approved = true, passed = true, masterFile = true, receipt = false } = opts;
  const ws = structuredClone(stripView(createSeedWorkspace()));
  const run = ws.runs[13] as ProductionRun;
  run.stage3!.verificationStatus = approved ? 'approved' : 'draft';
  run.stage4 = {
    ...run.stage4!, ttsGeneratedAt: '2026-01-01T00:00:00Z', ttsProvider: 'studio',
    masterRender: {
      filename: MASTER, downloadUrl: `/api/media/download/013/${MASTER}`, narration: 'saved-voiceover',
      report: { passedAllHardChecks: passed } as never,
    },
  };
  if (receipt) {
    run.stage5 = {
      ...(run.stage5 ?? {}),
      receipts: [{ id: 'r1', platform: 'YouTube Shorts', platformId: 'youtube', externalPostId: 'x', status: 'published', publishedAt: '2026-01-02T00:00:00Z' }],
    } as never;
  }
  const db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, ws));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-'));
  const dir = path.join(dataDir, 'renders', 'topic_013');
  fs.mkdirSync(path.join(dir, '.clips'), { recursive: true });
  if (masterFile) fs.writeFileSync(path.join(dir, MASTER), 'm');
  fs.writeFileSync(path.join(dir, 'VID_013_voiceover.wav'), 'v');
  fs.writeFileSync(path.join(dir, 'VID_013_scene_2_ready.mp4'), 'c');
  fs.writeFileSync(path.join(dir, '.clips', 'scene-2.json'), JSON.stringify({ taskId: 'done', sceneNumber: 2, provider: 'runway', status: 'ready', filename: 'VID_013_scene_2_ready.mp4' }));
  fs.writeFileSync(path.join(dir, '.clips', 'scene-3.json'), JSON.stringify({ taskId: TASK, sceneNumber: 3, provider: 'veo', status: 'pending', filename: `VID_013_scene_3_${TASK}.mp4` }));
  fs.writeFileSync(path.join(dir, '.clips', 'scene-4.json'), '{not json');
  return { db, dataDir, run, title: ws.topics.find((t) => t.id === 13)!.title };
}

async function cleanup(f: Fixture): Promise<void> {
  fs.rmSync(f.dataDir, { recursive: true, force: true });
  await f.db.drop();
}

function snapshotFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(`${p}:${fs.statSync(p).size}`);
    }
  };
  walk(dir);
  return out.sort();
}

test('adoption creates legacy version 1 rows with current-run baselines, a resume job and a migrated approval', async () => {
  const f = await fixture();
  try {
    const before = snapshotFiles(f.dataDir);
    const report = await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir });
    assert.deepEqual(report, { topics: 1, versions: 3, resumeJobs: 1, approvals: 1 });
    assert.deepEqual(snapshotFiles(f.dataDir), before);

    const versions = await listVersions(f.db.sql, '013');
    const vo = versions.find((v) => v.kind === 'voiceover')!;
    const master = versions.find((v) => v.kind === 'master')!;
    const clip = versions.find((v) => v.kind === 'clip')!;
    const scenes = f.run.stage3!.scenes;
    const revs = runRevisions(f.run, f.title)!;
    const fp = voiceoverFingerprint(scenes, {
      provider: 'studio', voice: f.run.stage4!.audioDirection.voiceName, style: f.run.stage4!.audioDirection.voicePersona, model: null, elevenLabsVoiceId: null,
    });
    assert.equal(vo.status, 'active');
    assert.equal(vo.legacy, true);
    assert.equal(vo.version, 1);
    assert.equal(vo.fingerprint, fp);
    assert.deepEqual(vo.details.sceneNarration, sceneNarrationHashes(scenes));
    assert.equal(master.filename, MASTER);
    assert.equal(master.status, 'active');
    assert.equal(master.storyboardRevision, revs.storyboard);
    assert.equal(master.captionRevision, revs.captions);
    assert.equal(master.visualRevision, revs.visuals);
    assert.equal(master.inputRevision, masterInputRevision({
      storyboard: revs.storyboard, captions: revs.captions, visuals: revs.visuals, narration: revs.narration,
      voiceover: { versionId: vo.id, fingerprint: fp }, captionProvider: 'studio',
    }));
    assert.equal(master.publishedAt, null);
    assert.equal(master.createdByLabel, 'Studio upgrade');
    assert.equal(clip.sceneNumber, 2);
    assert.equal(clip.status, 'active');

    const jobs = await f.db.sql<Record<string, unknown>[]>`select * from studio.jobs`;
    assert.equal(jobs.length, 1);
    const job = jobs[0];
    assert.equal(job.kind, 'scene_clip');
    assert.equal(job.scene_number, 3);
    assert.equal(job.state, 'queued');
    assert.equal(job.step, 'processing');
    assert.equal(job.provider_task_id, TASK);
    assert.ok(job.spent_at);
    assert.equal(job.created_via, 'adoption');
    assert.equal(job.created_by_label, 'Studio upgrade');
    assert.deepEqual(job.params, { resumeOnly: true });
    assert.equal(job.fingerprint, jobFingerprint('scene_clip', '013', { scene: 3, taskId: TASK }));
    assert.equal(job.serial_key, 'clip:013:3');

    const approvals = await f.db.sql<Record<string, unknown>[]>`select * from studio.approvals`;
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].stage, 'storyboard');
    assert.equal(approvals[0].source, 'migrated');
    assert.equal(approvals[0].approved_by, null);
    assert.equal(approvals[0].approved_by_label, 'Approved before approvals were tracked');
    assert.equal(approvals[0].revision, storyboardApprovalRevision(f.run.format, scenes));

    assert.equal((await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir })).skipped, 'done');
    assert.equal((await listVersions(f.db.sql, '013')).length, 3);
  } finally { await cleanup(f); }
});

test('concurrent adoption is skipped while another process holds the lock', async () => {
  const f = await fixture();
  try {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let ready!: () => void;
    const locked = new Promise<void>((r) => { ready = r; });
    const holder = f.db.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${PROVENANCE_ADOPTION_LOCK})`;
      ready();
      await held;
    });
    await locked;
    assert.equal((await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir })).skipped, 'locked');
    release();
    await holder;
  } finally { await cleanup(f); }
});

test('missing master file gets no master; failed QA is adopted as failed; unapproved run gets no approval', async () => {
  const a = await fixture({ masterFile: false, approved: false });
  try {
    const report = await adoptLegacyArtifacts(a.db.sql, { dataDir: a.dataDir });
    assert.equal(report.approvals, 0);
    assert.equal((await listVersions(a.db.sql, '013')).some((v) => v.kind === 'master'), false);
  } finally { await cleanup(a); }
  const b = await fixture({ passed: false });
  try {
    await adoptLegacyArtifacts(b.db.sql, { dataDir: b.dataDir });
    assert.equal((await listVersions(b.db.sql, '013', { kind: 'master' }))[0].status, 'failed');
  } finally { await cleanup(b); }
});

test('a live publish receipt stamps the adopted master as published', async () => {
  const f = await fixture({ receipt: true });
  try {
    await adoptLegacyArtifacts(f.db.sql, { dataDir: f.dataDir });
    assert.ok((await listVersions(f.db.sql, '013', { kind: 'master' }))[0].publishedAt);
  } finally { await cleanup(f); }
});

test('adoptTopicIfNeeded adopts once and is a no-op when versions exist', async () => {
  const f = await fixture();
  try {
    const first = await adoptTopicIfNeeded(f.db.sql, 13, { dataDir: f.dataDir });
    assert.equal(first.versions, 3);
    const second = await adoptTopicIfNeeded(f.db.sql, 13, { dataDir: f.dataDir });
    assert.deepEqual(second, { topics: 0, versions: 0, resumeJobs: 0, approvals: 0 });
    assert.equal((await adoptTopicIfNeeded(f.db.sql, 999, { dataDir: f.dataDir })).versions, 0);
  } finally { await cleanup(f); }
});

test('per-topic adoption never mints a storyboard approval, even for an approved run (P2 CR-01)', async () => {
  const f = await fixture();
  try {
    const report = await adoptTopicIfNeeded(f.db.sql, 13, { dataDir: f.dataDir });
    assert.equal(report.versions, 3);
    assert.equal(report.approvals, 0);
    const [{ n }] = await f.db.sql<{ n: number }[]>`select count(*)::int as n from studio.approvals`;
    assert.equal(n, 0);
  } finally { await cleanup(f); }
});

test('an admin workspace import carries approved storyboards into the ledger once (compatibility, P2 CR-01)', async () => {
  const f = await fixture();
  try {
    const doc = { ...stripView(createSeedWorkspace()), runs: { ...stripView(createSeedWorkspace()).runs, 13: f.run } };
    await importWorkspaceDocument(f.db.sql, f.dataDir, doc, { source: 'cli' });
    const rows = await f.db.sql<{ revision: string; source: string; approved_by: string | null; approved_by_label: string }[]>`
      select revision, source, approved_by, approved_by_label from studio.approvals where topic_id = 13`;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      revision: storyboardApprovalRevision(f.run.format, f.run.stage3!.scenes), source: 'migrated', approved_by: null,
      approved_by_label: 'Approved in an imported workspace',
    });
    // Re-importing the same file adds nothing; a draft run in the file gets nothing.
    await importWorkspaceDocument(f.db.sql, f.dataDir, doc, { source: 'import' });
    const [{ n, drafts }] = await f.db.sql<{ n: number; drafts: number }[]>`select
      (select count(*)::int from studio.approvals where topic_id = 13) as n,
      (select count(*)::int from studio.approvals where topic_id <> 13) as drafts`;
    assert.equal(n, 1);
    const seedApproved = Object.values(stripView(createSeedWorkspace()).runs)
      .filter((r) => r && (r as ProductionRun).stage3?.verificationStatus === 'approved' && (r as ProductionRun).topicId !== 13).length;
    assert.equal(drafts, seedApproved);
  } finally { await cleanup(f); }
});
