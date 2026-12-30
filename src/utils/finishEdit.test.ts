import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canFinishEdit, editIssue, finishEdit } from './finishEdit';

test('opt-in finishing offers MP4 and WebM under the existing server ceiling', async () => {
  assert.equal(canFinishEdit({ name: 'Export.MP4', size: 192 * 1024 * 1024 }), true);
  assert.equal(canFinishEdit({ name: 'clip.webm', size: 1 }), true);
  for (const name of ['clip.mp4.mov', 'edit.zip', 'manifest.json', 'file.mkv'])
    assert.equal(canFinishEdit({ name, size: 23456 }), false);
  assert.equal(canFinishEdit({ name: 'export.mp4', size: 192 * 1024 * 1024 + 1 }), false);
  assert.equal(canFinishEdit({ name: 'export.mp4', size: 0 }), false);
  await assert.rejects(finishEdit(new File(['a'], 'clip.mp4'), AbortSignal.abort()), { name: 'AbortError' });
});

test('an optimization cannot silently resize, lose an audio stream, or truncate a longer input', () => {
  assert.equal(editIssue(1080, 1920, 30, 1, 1), '');
  assert.match(editIssue(1920, 1080, 30, 1, 1), /Normalize/);
  assert.match(editIssue(1080, 1920, 91, 1, 1), /90 seconds/);
  for (const [pictures, tracks] of [
    [1, 0],
    [1, 2],
    [2, 1],
  ])
    assert.match(editIssue(1080, 1920, 30, pictures, tracks), /one/);
});
