import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  assertSafeFilename,
  assertSafeTopicCode,
  createSeedWorkspace,
  createStarterWorkspace,
  deleteTopicArtifacts,
  listAllTopicArtifacts,
  normalizeWorkspaceDocument,
  readWorkspaceDocument,
  resolveArtifactFilePath,
  resolveConfinedPath,
} from './storage';

test('new accounts have an empty production brief with independent defaults and no generated work', () => {
  const starter = createStarterWorkspace();
  assert.equal(starter.pillars.length, 1);
  assert.equal(starter.topics.length, 1);
  assert.ok(!starter.topics[0].isSampleRun);
  assert.equal(starter.topics[0].learningPearl, '');
  assert.equal(starter.topics[0].pillarId, starter.pillars[0].id);
  assert.deepEqual(Object.keys(starter.runs), []);
  assert.equal(starter.monetization.tiktokFollowers, 0);
  assert.equal(starter.learnedHooks.length, 0);
  assert.deepEqual(starter.abHypotheses, []);
  assert.ok(normalizeWorkspaceDocument(starter).ok);
  starter.topics[0].title = 'Changed';
  assert.notEqual(createStarterWorkspace().topics[0].title, 'Changed');
  assert.equal(createSeedWorkspace().topics.length, 144);
});

test('resolveConfinedPath blocks directory traversal attempts', () => {
  const base = path.join(os.tmpdir(), 'mm-test-base');
  assert.throws(() => resolveConfinedPath(base, '..', 'etc', 'passwd'), /Path traversal/);
  assert.throws(() => assertSafeTopicCode('../013'), /Invalid topic code/);
  assert.throws(() => assertSafeFilename('../../secret.env'), /Invalid filename/);
  assert.throws(() => assertSafeFilename('.hidden'), /Invalid filename/);
});


function withTempDataDir(prefix: string, run: (dir: string) => void) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    run(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}


test('readWorkspaceDocument reports missing, non-JSON and topic-less files without touching them', () => {
  withTempDataDir('mustangmation-read-doc-', (dir) => {
    const file = path.join(dir, 'workspace.json');
    assert.deepEqual(readWorkspaceDocument(file), { status: 'missing' });

    fs.writeFileSync(file, '{not json');
    assert.deepEqual(readWorkspaceDocument(file), { status: 'unreadable', reason: 'not valid JSON' });

    fs.writeFileSync(file, JSON.stringify({ topics: [] }));
    assert.deepEqual(readWorkspaceDocument(file), { status: 'unreadable', reason: 'has no topics' });

    const body = JSON.stringify(createSeedWorkspace());
    fs.writeFileSync(file, body);
    const ok = readWorkspaceDocument(file);
    assert.equal(ok.status, 'ok');
    if (ok.status === 'ok') {
      assert.match(ok.sha256, /^[a-f0-9]{64}$/);
      assert.equal(ok.bytes, Buffer.byteLength(body));
    }
    assert.equal(fs.readFileSync(file, 'utf-8'), body, 'reading must never modify the file');
  });
});

test('normalizeWorkspaceDocument fills older documents from the seed and captures unknown keys', () => {
  const seed = createSeedWorkspace();
  const { banList: _banList, ...older } = seed;
  const result = normalizeWorkspaceDocument({ ...older, futureFeature: { enabled: true } });
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(result.workspace.banList, seed.banList, 'missing sections take seed defaults');
  assert.deepEqual(result.extras, { futureFeature: { enabled: true } });
  assert.equal(result.workspace.topics.length, 144);

  assert.equal(normalizeWorkspaceDocument([]).ok, false);
  assert.equal(normalizeWorkspaceDocument(null).ok, false);
});

test('normalizeWorkspaceDocument restores Topic 013 sample labels only for matching scenes and strips inline audio', () => {
  const seed = createSeedWorkspace();
  const sample = seed.runs[13];
  const strip = (scenes: NonNullable<typeof sample.stage3>['scenes']) =>
    scenes.map(({ graphicLabels: _removed, ...scene }) => scene);
  const sampleScenes = sample.stage3!.scenes;
  const otherTopic = {
    ...sample,
    topicId: 1,
    stage3: { ...sample.stage3!, scenes: strip(sampleScenes).map((scene) => ({ ...scene, kineticText: 'HOW RAINBOWS FORM' })) },
  };
  const result = normalizeWorkspaceDocument({
    ...seed,
    runs: {
      13: {
        ...sample,
        stage3: { ...sample.stage3!, scenes: strip(sampleScenes) },
        stage4: { ...sample.stage4!, ttsAudioBase64: 'AAAA' },
      },
      1: otherTopic,
    },
  });
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(result.workspace.runs[13].stage3!.scenes.map((s) => s.graphicLabels), sampleScenes.map((s) => s.graphicLabels));
  assert.ok(result.workspace.runs[1].stage3!.scenes.every((s) => s.graphicLabels === undefined), 'other topics must not inherit sample figures');
  assert.equal('ttsAudioBase64' in (result.workspace.runs[13].stage4 ?? {}), false);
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
