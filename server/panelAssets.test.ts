import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixtureScenes } from './testSupport/compositionFixture';
import { panelProblem } from './panelAssets';
import { storyboardApprovalRevision } from './provenance/revisions';
import { resolveArtifactFilePath } from './storage';

test('legacy projects still open, but illustrated boards need 6–8 intact local pictures in order', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'panel-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('example picture');
  const id = createHash('sha256').update(bytes).digest('hex');
  const check = (scenes: typeof fixtureScenes) => panelProblem('013', scenes, dir);
  const board = fixtureScenes.map((s) => ({ ...s, pictorial: true, panel: { id, model: 'test', elapsedMs: 1 } }));
  assert.equal(await check(fixtureScenes.slice(1)), null);
  assert.match((await check(board.slice(1)))!, /six to eight/);
  assert.match((await check([...board, ...board]))!, /six to eight/);
  assert.match((await check(board))!, /missing/);
  const file = resolveArtifactFilePath('013', 'panel-' + id + '.jpg', dir);
  await writeFile(file, bytes);
  assert.equal(await check(board), null);
  assert.match((await panelProblem('014', board, dir))!, /missing/);
  assert.match((await check([...board].reverse()))!, /order/);
  const revision = storyboardApprovalRevision('rapid-30s', board);
  assert.notEqual(
    storyboardApprovalRevision(
      'rapid-30s',
      board.map((s) => ({ ...s, camera: 'still' })),
    ),
    revision,
  );
  assert.notEqual(
    storyboardApprovalRevision(
      'rapid-30s',
      board.map((s) => ({ ...s, voiceover: 'New words' })),
    ),
    revision,
  );
  await writeFile(file, 'replaced');
  assert.match((await check(board))!, /changed/);
});
