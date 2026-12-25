import test from 'node:test';
import assert from 'node:assert/strict';
import type { CriticFlag, StoryboardScene } from '../types/pipeline';
import { computeCriticSceneDiffs } from './criticDiff';

function makeScene(sceneNumber: number, overrides: Partial<StoryboardScene> = {}): StoryboardScene {
  return {
    sceneNumber,
    startSec: (sceneNumber - 1) * 5,
    endSec: sceneNumber * 5,
    voiceover: `Original voiceover ${sceneNumber}`,
    kineticText: `ORIGINAL TEXT ${sceneNumber}`,
    visualAction: `Original action ${sceneNumber}`,
    visualTemplate: 'metric-callout',
    assetPrompt: `Original prompt ${sceneNumber}`,
    audioSfx: 'subtle whoosh',
    hasFace: false,
    highlightWords: [],
    ...overrides,
  };
}

test('computeCriticSceneDiffs returns only scenes with trimmed field changes and attaches matching flags', () => {
  const orig = [makeScene(1), makeScene(2), makeScene(3)];
  const refined = [
    makeScene(1, { voiceover: 'Refined opening line', kineticText: 'REFINED HOOK' }),
    // Whitespace-only change should be ignored
    makeScene(2, { voiceover: '  Original voiceover 2  ' }),
    makeScene(3, { audioSfx: 'camera shutter click' }),
  ];
  const flags: CriticFlag[] = [
    {
      id: 'f1',
      sceneNumber: 1,
      category: 'Safe Zone',
      issue: 'Caption too long',
      refinement: 'Trimmed to 2 words',
      resolved: false,
    },
    {
      id: 'f2',
      sceneNumber: 2,
      category: 'Pacing & Clutter',
      issue: 'No-op flag on unchanged scene',
      refinement: 'None',
      resolved: false,
    },
  ];

  const diffs = computeCriticSceneDiffs(orig, refined, flags);
  assert.equal(diffs.length, 2);
  assert.equal(diffs[0].sceneNumber, 1);
  assert.deepEqual(
    diffs[0].changes.map((c) => c.field),
    ['voiceover', 'kineticText'],
  );
  assert.equal(diffs[0].flags.length, 1);
  assert.equal(diffs[0].flags[0].id, 'f1');

  assert.equal(diffs[1].sceneNumber, 3);
  assert.deepEqual(diffs[1].changes, [
    {
      field: 'audioSfx',
      label: 'Audio / SFX',
      before: 'subtle whoosh',
      after: 'camera shutter click',
    },
  ]);
  assert.equal(diffs[1].flags.length, 0);
});

test('computeCriticSceneDiffs returns empty array when no scene fields changed', () => {
  const scenes = [makeScene(1), makeScene(2)];
  assert.deepEqual(computeCriticSceneDiffs(scenes, scenes, []), []);
});
