import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import { BUILTIN_STYLES } from '../src/data/visualStyles';
import { artDirection, panelDirection, animationDirection } from '../src/utils/artDirection';
import { videoShots } from '../src/utils/wholeVideo';
import { motionPlan, missingSeconds, billableSeconds } from './panelMotion';
import { resolveArtifactFilePath } from './storage';

test('every theme supplies movement and excludes legacy image directions', () => {
  const scene = {
    ...SAMPLE_RUN_TOPIC_13.stage3!.scenes[0]!,
    assetPrompt: 'Old palette',
    motionDirection: 'Spin the wheel',
  };
  for (const style of BUILTIN_STYLES) {
    const brief = artDirection(style);
    assert.ok(brief.includes(style.prompt));
    assert.ok(!brief.includes('Show continuous physical action in this medium'));
    assert.ok(!panelDirection(brief, scene).includes(scene.assetPrompt));
    const animation = animationDirection(brief, scene);
    assert.ok(animation.includes('Spin the wheel'));
    assert.ok(animation.includes(style.prompt));
  }
});

test('motion respects shot order, rounds to whole frames and only charges for changed clips', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-test-'));
  try {
    const run = structuredClone(SAMPLE_RUN_TOPIC_13);
    const scenes = run.stage3!.scenes;
    for (const scene of scenes)
      scene.panel = { id: String(scene.sceneNumber).padStart(64, '0'), model: 'upload', elapsedMs: 0 };
    const content = { style: 'clay', characters: 'pilot', ...videoShots(scenes) };
    const original = motionPlan(run, content)!;
    assert.equal(
      original.reduce((n, s) => n + s.frames, 0),
      content.totalSec * 30,
    );
    assert.equal(await missingSeconds('013', original, dir), billableSeconds(original));
    for (const shot of original)
      await writeFile(resolveArtifactFilePath('013', 'motion-' + shot.key + '.mp4', dir), 'cached');
    assert.equal(await missingSeconds('013', original, dir), 0);
    scenes[1]!.motionDirection = 'Raise a hand';
    const changed = motionPlan(run, content)!;
    assert.equal(await missingSeconds('013', changed, dir), original[1]!.seconds);
    scenes[1]!.motionVersion = 1;
    assert.notEqual(motionPlan(run, content)![1]!.key, changed[1]!.key);
    scenes.reverse();
    assert.equal(motionPlan(run, content)![0]!.key, original[0]!.key);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
