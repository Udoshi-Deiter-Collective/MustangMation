import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import { convertStoryboard } from './convertStoryboard';

const legacy = SAMPLE_RUN_TOPIC_13.stage3!.scenes;
for (const count of [6, 7, 8]) {
  test('convert the sample to ' + count + ' panels without rewriting its narration', () => {
    const board = convertStoryboard(legacy, count)!;
    assert.equal(board.length, count);
    assert.deepEqual(board.map((s) => s.voiceover).join(' '), legacy.map((s) => s.voiceover).join(' '));
    assert.equal(board.at(-1)!.endSec, legacy.at(-1)!.endSec);
    board.forEach((scene, i) => {
      assert.equal(scene.sceneNumber, i + 1);
      assert.equal(scene.startSec, board[i - 1]?.endSec ?? 0);
      assert.ok(scene.pictorial);
    });
    assert.equal(convertStoryboard(board, 7), null);
  });
}
test('merge long drafts in order and protect locked shots', () => {
  const long = [...legacy, ...legacy.map((s) => ({ ...s, startSec: s.startSec + 30, endSec: s.endSec + 30 }))];
  assert.equal(
    convertStoryboard(long, 8)!
      .map((s) => s.voiceover)
      .join(' '),
    long.map((s) => s.voiceover).join(' '),
  );
  assert.equal(
    convertStoryboard(
      legacy.map((s) => ({ ...s, locked: true })),
      6,
    ),
    null,
  );
});
