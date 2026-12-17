import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  deleteTopicArtifacts,
  getWorkspaceRevision,
  listAllTopicArtifacts,
  loadWorkspaceFromDisk,
  resolveArtifactFilePath,
  resolveConfinedPath,
  saveWorkspaceFromClient,
  saveWorkspaceToDisk,
} from './storage';

test('resolveConfinedPath blocks directory traversal attempts', () => {
  const base = path.join(os.tmpdir(), 'mm-test-base');
  assert.throws(() => resolveConfinedPath(base, '..', 'etc', 'passwd'), /Path traversal/);
  assert.throws(() => assertSafeTopicCode('../013'), /Invalid topic code/);
  assert.throws(() => assertSafeFilename('../../secret.env'), /Invalid filename/);
  assert.throws(() => assertSafeFilename('.hidden'), /Invalid filename/);
});

test('workspace disk save/load roundtrip seeds 144 topics and strips inline audio base64', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-storage-'));
  try {
    const seeded = loadWorkspaceFromDisk(tempDir);
    assert.equal(seeded.topics.length, 144);
    assert.equal(seeded.activeTopicId, 13);

    const mutated = {
      ...seeded,
      activeTopicId: 17,
      runs: {
        ...seeded.runs,
        13: {
          ...seeded.runs[13],
          stage4: {
            ...seeded.runs[13].stage4!,
            ttsAudioBase64: 'AAAA_LARGE_AUDIO_PAYLOAD',
          },
        },
      },
    };
    saveWorkspaceToDisk(mutated, tempDir);

    const reloaded = loadWorkspaceFromDisk(tempDir);
    assert.equal(reloaded.activeTopicId, 17);
    assert.equal(reloaded.runs[13]?.stage4?.ttsAudioBase64, undefined);

    const artifactPath = resolveArtifactFilePath('013', 'VID_013_master.mp4', tempDir);
    assert.ok(artifactPath.startsWith(path.resolve(tempDir) + path.sep));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('stale workspace save preserves a newer committed change', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mustangmation-revision-'));
  try {
    const original = loadWorkspaceFromDisk(tempDir);
    const revision = getWorkspaceRevision(original);
    saveWorkspaceToDisk({ ...original, activeTopicId: 17 }, tempDir, revision);

    assert.throws(
      () => saveWorkspaceToDisk({ ...original, activeTopicId: 18 }, tempDir, revision),
      { statusCode: 412 },
    );
    assert.equal(loadWorkspaceFromDisk(tempDir).activeTopicId, 17);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

function withTempDataDir(prefix: string, run: (dir: string) => void) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    run(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function withBackupPolicy(intervalSeconds: string, limit: string, run: () => void) {
  const previous = [process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS, process.env.WORKSPACE_BACKUP_LIMIT];
  process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS = intervalSeconds;
  process.env.WORKSPACE_BACKUP_LIMIT = limit;
  try {
    run();
  } finally {
    const [interval, max] = previous;
    if (interval === undefined) delete process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS;
    else process.env.WORKSPACE_BACKUP_INTERVAL_SECONDS = interval;
    if (max === undefined) delete process.env.WORKSPACE_BACKUP_LIMIT;
    else process.env.WORKSPACE_BACKUP_LIMIT = max;
  }
}

const backupFiles = (dir: string) =>
  fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')).sort() : [];

test('an unreadable workspace fails loudly instead of reseeding, and is never overwritten by a revisioned save', () => {
  withTempDataDir('mustangmation-corrupt-', (dir) => {
    const seed = loadWorkspaceFromDisk(dir);
    const seedRevision = getWorkspaceRevision(seed);
    const workspacePath = path.join(dir, 'workspace.json');
    fs.writeFileSync(workspacePath, '{"topics": [ {"id": 1, "title": "truncated');

    assert.throws(() => loadWorkspaceFromDisk(dir), { statusCode: 503 });
    assert.throws(() => saveWorkspaceToDisk(seed, dir, seedRevision), { statusCode: 503 });
    assert.equal(fs.readFileSync(workspacePath, 'utf-8'), '{"topics": [ {"id": 1, "title": "truncated');
  });
});

test('a workspace with no topics fails loudly instead of reseeding', () => {
  withTempDataDir('mustangmation-empty-', (dir) => {
    fs.writeFileSync(path.join(dir, 'workspace.json'), JSON.stringify({ topics: [] }));
    assert.throws(() => loadWorkspaceFromDisk(dir), { statusCode: 503 });
  });
});

test('an unrevisioned save over an unreadable workspace keeps a backup of the damaged file', () => {
  withBackupPolicy('3600', '5', () => {
    withTempDataDir('mustangmation-corrupt-backup-', (dir) => {
      const seed = loadWorkspaceFromDisk(dir);
      saveWorkspaceToDisk({ ...seed, activeTopicId: 20 }, dir);
      fs.writeFileSync(path.join(dir, 'workspace.json'), 'not json');

      saveWorkspaceToDisk(seed, dir);

      const copies = backupFiles(dir).map((name) => fs.readFileSync(path.join(dir, 'backups', name), 'utf-8'));
      assert.ok(copies.includes('not json'), 'damaged workspace must be preserved in backups/');
    });
  });
});

test('workspace saves keep rolling backups of the previous file up to the configured limit', () => {
  withBackupPolicy('0', '3', () => {
    withTempDataDir('mustangmation-backups-', (dir) => {
      const seed = loadWorkspaceFromDisk(dir);
      for (const topicId of [21, 22, 23, 24, 25]) {
        saveWorkspaceToDisk({ ...seed, activeTopicId: topicId }, dir);
      }
      const backups = backupFiles(dir);
      assert.equal(backups.length, 3);
      const newest = JSON.parse(fs.readFileSync(path.join(dir, 'backups', backups.at(-1)!), 'utf-8'));
      assert.equal(newest.activeTopicId, 24);
      assert.equal(loadWorkspaceFromDisk(dir).activeTopicId, 25);
    });
  });
});

test('workspace backups are throttled to the configured interval', () => {
  withBackupPolicy('3600', '10', () => {
    withTempDataDir('mustangmation-throttle-', (dir) => {
      const seed = loadWorkspaceFromDisk(dir);
      saveWorkspaceToDisk({ ...seed, activeTopicId: 30 }, dir);
      saveWorkspaceToDisk({ ...seed, activeTopicId: 31 }, dir);
      saveWorkspaceToDisk({ ...seed, activeTopicId: 32 }, dir);
      assert.equal(backupFiles(dir).length, 1);
    });
  });
});

test('workspaces saved before on-screen labels existed get the Topic 013 sample labels back, and only those', () => {
  withTempDataDir('mustangmation-labels-', (dir) => {
    const seed = loadWorkspaceFromDisk(dir);
    const strip = (scenes: NonNullable<typeof seed.runs[13]['stage3']>['scenes']) =>
      scenes.map(({ graphicLabels: _removed, ...scene }) => scene);
    const sampleStoryboard = seed.runs[13].stage3!;
    const otherTopic = { ...seed.runs[13], topicId: 1, stage3: { ...sampleStoryboard, scenes: strip(sampleStoryboard.scenes).map((scene) => ({ ...scene, kineticText: 'RULE OF 72' })) } };
    fs.writeFileSync(path.join(dir, 'workspace.json'), JSON.stringify({
      ...seed,
      runs: { 13: { ...seed.runs[13], stage3: { ...sampleStoryboard, scenes: strip(sampleStoryboard.scenes) } }, 1: otherTopic },
    }));

    const loaded = loadWorkspaceFromDisk(dir);
    assert.deepEqual(loaded.runs[13].stage3!.scenes.map((scene) => scene.graphicLabels), sampleStoryboard.scenes.map((scene) => scene.graphicLabels));
    assert.ok(loaded.runs[1].stage3!.scenes.every((scene) => scene.graphicLabels === undefined), 'other topics must not inherit sample figures');
    assert.doesNotThrow(() => saveWorkspaceToDisk(loaded, dir, getWorkspaceRevision(loadWorkspaceFromDisk(dir))));
  });
});

test('studio workspace writes need the current revision and a valid workspace', () => {
  withTempDataDir('mustangmation-client-write-', (dir) => {
    const current = loadWorkspaceFromDisk(dir);
    const revision = getWorkspaceRevision(current);
    const before = fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8');
    const statusOf = (run: () => unknown) => {
      try { run(); return 200; } catch (error) { return (error as { statusCode?: number }).statusCode; }
    };

    assert.equal(statusOf(() => saveWorkspaceFromClient(current, undefined, dir)), 428, 'missing If-Match');
    assert.equal(statusOf(() => saveWorkspaceFromClient(current, '"stale"', dir)), 412, 'stale If-Match');
    assert.equal(statusOf(() => saveWorkspaceFromClient({ topics: 'everything' }, revision, dir)), 400);
    assert.equal(statusOf(() => saveWorkspaceFromClient({ ...current, topics: [{ ...current.topics[0], status: 'deleted' }] }, revision, dir)), 400);
    const runKey = Object.keys(current.runs)[0];
    assert.equal(statusOf(() => saveWorkspaceFromClient({ ...current, runs: { 999: current.runs[Number(runKey)] } }, revision, dir)), 400, 'run key must match topicId');
    assert.equal(fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8'), before, 'rejected writes leave the file untouched');

    try {
      saveWorkspaceFromClient({ ...current, topics: [{ ...current.topics[0], title: '' }] }, revision, dir);
      assert.fail('expected a validation error');
    } catch (error) {
      assert.match((error as Error).message, /topics\.0\.title/);
    }

    const renamed = { ...current, topics: current.topics.map((t, i) => (i === 0 ? { ...t, title: 'Renamed' } : t)), legacyField: true };
    saveWorkspaceFromClient(renamed, revision, dir);
    const saved = loadWorkspaceFromDisk(dir);
    assert.equal(saved.topics[0].title, 'Renamed');
    assert.ok(!('legacyField' in saved), 'unknown top-level keys are dropped');
  });
});

test('listAllTopicArtifacts indexes valid topic render directories in one pass', () => {
  withTempDataDir('mustangmation-all-artifacts-', (dir) => {
    assert.deepEqual(listAllTopicArtifacts(dir), {});

    const p13 = resolveArtifactFilePath('013', 'VID_013_master.mp4', dir);
    const p01 = resolveArtifactFilePath('001', 'VID_001_voiceover.wav', dir);
    fs.writeFileSync(p13, 'mp4-bytes');
    fs.writeFileSync(p01, 'wav-bytes');
    // Ignored: hidden file inside topic_013 and unrelated folder inside renders/
    fs.writeFileSync(path.join(path.dirname(p13), '.hidden'), 'skip');
    fs.mkdirSync(path.join(dir, 'renders', 'not_a_topic'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'renders', 'not_a_topic', 'stray.mp4'), 'skip');

    const indexed = listAllTopicArtifacts(dir);
    assert.deepEqual(Object.keys(indexed).sort(), ['001', '013']);
    assert.equal(indexed['013'].length, 1);
    assert.equal(indexed['013'][0].filename, 'VID_013_master.mp4');
    assert.equal(indexed['001'][0].filename, 'VID_001_voiceover.wav');
  });
});

test('saveWorkspaceFromClient accepts activeStage catalogue and stage5 publish receipts', () => {
  withTempDataDir('mustangmation-catalogue-stage-', (dir) => {
    const current = loadWorkspaceFromDisk(dir);
    const revision = getWorkspaceRevision(current);
    const run13 = current.runs[13];
    assert.ok(run13?.stage5, 'seeded Topic 13 run includes stage5');

    const receipt = {
      id: 'yt_abc12345',
      platform: 'YouTube Shorts' as const,
      platformId: 'youtube' as const,
      externalPostId: 'dQw4w9WgXcQ',
      status: 'unlisted_checking' as const,
      url: 'https://youtube.com/shorts/dQw4w9WgXcQ',
      message: 'Uploaded as Unlisted for copyright check.',
      publishedAt: new Date().toISOString(),
    };

    const next = {
      ...current,
      activeStage: 'catalogue' as const,
      runs: {
        ...current.runs,
        13: {
          ...run13,
          stage5: {
            ...run13.stage5,
            receipts: [receipt],
          },
        },
      },
    };

    const saved = saveWorkspaceFromClient(next, revision, dir);
    assert.equal(saved.activeStage, 'catalogue');
    assert.equal(saved.runs[13].stage5?.receipts?.length, 1);
    assert.equal(saved.runs[13].stage5?.receipts?.[0].externalPostId, 'dQw4w9WgXcQ');
  });
});

test('deleteTopicArtifacts removes only the confined topic render folder and blocks traversal', () => {
  withTempDataDir('mustangmation-delete-artifacts-', (dir) => {
    const p13 = resolveArtifactFilePath('013', 'VID_013_master.mp4', dir);
    const p13Wav = resolveArtifactFilePath('013', 'VID_013_voiceover.wav', dir);
    const p01 = resolveArtifactFilePath('001', 'VID_001_voiceover.wav', dir);
    fs.writeFileSync(p13, 'mp4-bytes');
    fs.writeFileSync(p13Wav, 'wav-bytes');
    fs.writeFileSync(p01, 'keep-bytes');

    assert.throws(() => deleteTopicArtifacts('../013', dir), /Invalid topic code/);

    const removed = deleteTopicArtifacts('013', dir);
    assert.equal(removed.removedFiles, 2);
    assert.equal(fs.existsSync(path.dirname(p13)), false);
    assert.equal(fs.existsSync(p01), true, 'sibling topic artifacts must remain untouched');
    assert.equal(deleteTopicArtifacts('013', dir).removedFiles, 0);
  });
});

test('saveWorkspaceFromClient persists archived pillars and topics and rejects duplicate pillar IDs', () => {
  withTempDataDir('mustangmation-archive-schema-', (dir) => {
    const current = loadWorkspaceFromDisk(dir);
    const revision = getWorkspaceRevision(current);
    const now = '2026-12-16T21:00:00.000Z';

    const archivedPayload = {
      ...current,
      pillars: current.pillars.map((p) =>
        p.id === 12 ? { ...p, archived: true, archivedAt: now } : p,
      ),
      topics: current.topics.map((t) =>
        t.pillarId === 12 ? { ...t, archived: true, archivedAt: now } : t,
      ),
    };

    const saved = saveWorkspaceFromClient(archivedPayload, revision, dir);
    assert.equal(saved.pillars.find((p) => p.id === 12)?.archived, true);
    assert.equal(saved.topics.filter((t) => t.archived).length, 12);

    const nextRev = getWorkspaceRevision(loadWorkspaceFromDisk(dir));
    assert.throws(
      () =>
        saveWorkspaceFromClient(
          { ...saved, pillars: [...saved.pillars, { ...saved.pillars[0] }] },
          nextRev,
          dir,
        ),
      /duplicate pillar id/,
    );
  });
});
