import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoryboardScene } from '../src/types/pipeline';
import { MAX_CLIP_SPEEDUP, fitClip, sceneFrames, speechSpan } from './clipMedia';
import { clipSeconds, estimateClipCostUsd, formatUsd } from '../src/utils/videoClips';

const RATE = 48000;
const scene = (sceneNumber: number, startSec: number, endSec: number) => ({ sceneNumber, startSec, endSec }) as StoryboardScene;

test('speech is found above continuous background sound', () => {
  const pcm = new Float32Array(RATE * 4);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / RATE;
    pcm[i] = 0.01 * Math.sin(2 * Math.PI * 90 * t) + (t >= 0.5 && t < 3 ? 0.3 * Math.sin(2 * Math.PI * 220 * t) : 0);
  }
  const span = speechSpan(pcm)!;
  assert.ok(Math.abs(span.startSec - 0.5) <= 0.03, String(span.startSec));
  assert.ok(Math.abs(span.endSec - 3) <= 0.03, String(span.endSec));
  assert.equal(speechSpan(new Float32Array(RATE)), null);
});

test('a clip is trimmed first, sped up only when the narrator would overrun, and never past the limit', () => {
  // Spare time covers the quiet start.
  assert.deepEqual(fitClip({ clipSec: 5, slotSec: 4.2, speech: { startSec: 0.5, endSec: 4 }, first: false }), { startSec: 0.4, speed: 1, cutSec: 0 });
  // No spare time: a later scene keeps its start, the opening scene still starts talking on time.
  assert.equal(fitClip({ clipSec: 4, slotSec: 4, speech: { startSec: 0.5, endSec: 3.5 }, first: false }).startSec, 0);
  assert.equal(fitClip({ clipSec: 4, slotSec: 4, speech: { startSec: 0.5, endSec: 3.5 }, first: true }).startSec, 0.3);
  const fast = fitClip({ clipSec: 5, slotSec: 4.5, speech: { startSec: 0, endSec: 4.8 }, first: false });
  assert.ok(fast.speed > 1 && fast.speed < MAX_CLIP_SPEEDUP && fast.cutSec === 0);
  const over = fitClip({ clipSec: 4, slotSec: 3, speech: { startSec: 0, endSec: 4 }, first: false });
  assert.equal(over.speed, MAX_CLIP_SPEEDUP);
  assert.ok(over.cutSec > 0.4);
});

test('scenes fill every frame, gaps included', () => {
  const frames = sceneFrames([scene(2, 3.5, 8), scene(1, 0, 3), scene(3, 8, 10)], 300);
  assert.deepEqual(frames.map((f) => [f.scene.sceneNumber, f.from, f.to]), [[1, 0, 105], [2, 105, 240], [3, 240, 300]]);
});

test('clip length and cost follow the scene', () => {
  assert.equal(clipSeconds(scene(1, 0, 2)), 3);
  assert.equal(clipSeconds(scene(1, 0, 4)), 4);
  assert.equal(clipSeconds(scene(1, 8.1, 12.1)), 4);
  assert.equal(clipSeconds(scene(1, 0, 4.3)), 5);
  assert.equal(clipSeconds(scene(1, 0, 16)), null);
  assert.equal(formatUsd(estimateClipCostUsd([scene(1, 0, 3), scene(2, 3, 11), scene(3, 11, 20), scene(4, 20, 26), scene(5, 26, 30)])), '$3.12');
});
