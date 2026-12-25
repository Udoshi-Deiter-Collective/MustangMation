import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { ProductionRun } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createSeedWorkspace } from '../storage';
import { activateVersion, completeVersion, reserveVersion, type ReserveInput } from './artifacts';
import { clipContentRevision, videoStylePrompt } from './clips';
import { visualsBlockedReason, visualsFor, visualsStatus } from './visuals';
import { videoContent, videoContentRevision } from './wholeVideo';

/** Clips and films are stored per topic code, so each situation gets its own. */
const CLIPS_ONLY = '013';
const CLIPS_AND_FILM = '113';
const PARTIAL_CLIPS = '213';

let db: TestDatabase;

const seedRun = (): ProductionRun => structuredClone(createSeedWorkspace().runs[13]) as ProductionRun;
const withStage4 = (over: Partial<NonNullable<ProductionRun['stage4']>>): ProductionRun => {
  const run = seedRun();
  return { ...run, stage4: { ...run.stage4!, ...over } };
};

async function add(over: Pick<ReserveInput, 'topicCode' | 'kind' | 'sceneNumber' | 'provider' | 'revisions'>): Promise<void> {
  const version = await reserveVersion(db.sql, { fingerprint: null, jobId: null, model: null, createdBy: null, createdByLabel: 'Test', ...over });
  await completeVersion(db.sql, version.id, { details: {} });
  await activateVersion(db.sql, version.id);
}

async function addClips(topicCode: string, count?: number): Promise<void> {
  const run = seedRun();
  const style = await videoStylePrompt(db.sql, run);
  for (const scene of run.stage3!.scenes.slice(0, count)) {
    await add({
      topicCode, kind: 'clip', sceneNumber: scene.sceneNumber, provider: 'omni',
      revisions: { input: clipContentRevision(run, scene, style) },
    });
  }
}

const addFilm = async (topicCode: string): Promise<void> => add({
  topicCode, kind: 'video', sceneNumber: null, provider: 'runway',
  revisions: { input: videoContentRevision(await videoContent(db.sql, seedRun())) },
});

before(async () => {
  db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, structuredClone(stripView(createSeedWorkspace()))));
  await addClips(CLIPS_ONLY);
  await addClips(CLIPS_AND_FILM);
  await addFilm(CLIPS_AND_FILM);
  await addClips(PARTIAL_CLIPS, 1);
});

after(async () => {
  await db?.drop();
});

test('a current one-pass film is the picture, and drawn graphics can be chosen instead', async () => {
  const film = await visualsFor(db.sql, CLIPS_AND_FILM, seedRun());
  assert.equal(film.mode, 'video');
  assert.equal(film.video.current, true);
  assert.equal(visualsBlockedReason(film), null);

  const drawn = await visualsFor(db.sql, CLIPS_AND_FILM, withStage4({ visualSource: 'studio' }));
  assert.equal(drawn.mode, 'studio');
  assert.equal(visualsBlockedReason(drawn), null);
});

test('scene clips never replace the film, whatever an earlier version saved on the run', async () => {
  for (const saved of [{ useSceneClips: true }, { visualSource: 'clips' as const }, { useSceneClips: true, visualSource: 'clips' as const }]) {
    const visuals = await visualsFor(db.sql, CLIPS_AND_FILM, withStage4(saved));
    assert.equal(visuals.mode, 'video', JSON.stringify(saved));
    assert.equal(visualsBlockedReason(visuals), null);
  }
});

test('without a film, scene clips are not joined: the drawn graphics are used', async () => {
  for (const topicCode of [CLIPS_ONLY, PARTIAL_CLIPS]) {
    for (const saved of [{}, { visualSource: 'clips' as const }, { useSceneClips: true }, { useSceneClips: true, visualSource: 'clips' as const }]) {
      const visuals = await visualsFor(db.sql, topicCode, withStage4(saved));
      assert.equal(visuals.mode, 'studio', `${topicCode} ${JSON.stringify(saved)}`);
      assert.equal(visualsBlockedReason(visuals), null, 'missing clips never block a master');
    }
  }
});

test('earlier scene clips are still listed with their download links', async () => {
  const status = visualsStatus(await visualsFor(db.sql, CLIPS_ONLY, seedRun()));
  const scenes = seedRun().stage3!.scenes;
  assert.deepEqual(status.clips.map((c) => [c.sceneNumber, c.state]), scenes.map((s) => [s.sceneNumber, 'current']));
  assert.ok(status.clips.every((c) => c.downloadUrl?.startsWith(`/api/media/download/${CLIPS_ONLY}/`)));
  assert.equal(status.blockedReason, null);
});
