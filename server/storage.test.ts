import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  getWorkspaceRevision,
  loadWorkspaceFromDisk,
  resolveArtifactFilePath,
  resolveConfinedPath,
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
