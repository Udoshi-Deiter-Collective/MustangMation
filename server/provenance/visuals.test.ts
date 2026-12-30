import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { PictureKind, ProductionRun } from '../../src/types/pipeline';
import { buildStage4FromStoryboard } from '../../src/utils/productionRun';
import { stripView } from '../../src/utils/workspaceDiff';
import { runSchema } from '../../src/utils/workspaceSchema';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createSeedWorkspace } from '../storage';
import { saveVoiceoverTake } from '../testSupport/voiceoverTake';
import { activateVersion, completeVersion, reserveVersion, type ReserveInput } from './artifacts';
import { currentMasterInputs } from './chain';
import { clipContentRevision, videoStylePrompt } from './clips';
import { masterInputRevision, sha256Canonical } from './revisions';
import { visualsBlockedReason, visualsFor, visualsStatus } from './visuals';
import { videoContent, videoContentRevision } from './wholeVideo';

/** Clips and films are stored per topic code, so each situation gets its own. */
const CLIPS_ONLY = '013';
const CLIPS_AND_FILM = '113';
const PARTIAL_CLIPS = '213';
const NO_FILM = '313';
const ILLUSTRATED_FILM = CLIPS_AND_FILM;
const PRESENTER_FILM = '413';
const STALE_FILM = '513';
const PRESENTER_IMAGE = { versionId: 1, filename: 'presenter.png', sha256: 'a'.repeat(64), width: 1080, height: 1920 };

let db: TestDatabase;

const seedRun = (): ProductionRun => {
  const run = structuredClone(createSeedWorkspace().runs[13]) as ProductionRun;
  // These fixtures predate opt-in watermarks. Keep the historical hashes
  // pinned to the choice that was actually saved, independent of new defaults.
  run.stage4!.audioDirection.includeBrandMark = true;
  return run;
};
const withStage4 = (over: Partial<NonNullable<ProductionRun['stage4']>>): ProductionRun => {
  const run = seedRun();
  return { ...run, stage4: { ...run.stage4!, ...over } };
};

async function add(over: Pick<ReserveInput, 'topicCode' | 'kind' | 'sceneNumber' | 'provider' | 'revisions'>, details: Record<string, unknown> = {}): Promise<void> {
  const version = await reserveVersion(db.sql, { fingerprint: null, jobId: null, model: null, createdBy: null, createdByLabel: 'Test', ...over });
  await completeVersion(db.sql, version.id, { details });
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

const addFilm = async (topicCode: string, details: Record<string, unknown> = {}, run = seedRun()): Promise<void> => add({
  topicCode, kind: 'video', sceneNumber: null, provider: 'runway',
  revisions: { input: videoContentRevision(await videoContent(db.sql, run)) },
}, details);

before(async () => {
  db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, structuredClone(stripView(createSeedWorkspace()))));
  await addClips(CLIPS_ONLY);
  await addClips(CLIPS_AND_FILM);
  await addFilm(CLIPS_AND_FILM);
  await addClips(PARTIAL_CLIPS, 1);
  const scenes = seedRun().stage3!.scenes;
  const take = await saveVoiceoverTake(db.sql, PRESENTER_FILM, scenes, { starts: scenes.map((s) => s.startSec), totalSec: 30 });
  await addFilm(PRESENTER_FILM, { pictureKind: 'presenter', voiceoverVersionId: take, imageHash: PRESENTER_IMAGE.sha256 });
  const other = seedRun();
  await addFilm(STALE_FILM, {}, { ...other, stage3: { ...other.stage3!, characters: 'Somebody else' } });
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

const NOT_ILLUSTRATED = 'The picture is set to Illustrated, but the current film is a presenter video. Generate the video again, or choose Presenter.';
const NOT_PRESENTER = 'The picture is set to Presenter, but the current film is an illustrated video. Generate the video again, or choose Illustrated.';

test('the picture follows the chosen kind, and a film of the other kind is refused', async () => {
  const table: [PictureKind | undefined, topicCode: string, mode: 'studio' | 'video', blocked: string | null][] = [
    ['drawn', NO_FILM, 'studio', null],
    ['drawn', ILLUSTRATED_FILM, 'studio', null],
    ['drawn', PRESENTER_FILM, 'studio', null],
    ['illustrated', NO_FILM, 'studio', 'Generate the selected video before rendering. Choose Slideshow explicitly to use still images.'],
    ['illustrated', ILLUSTRATED_FILM, 'video', null],
    ['illustrated', PRESENTER_FILM, 'video', NOT_ILLUSTRATED],
    ['presenter', NO_FILM, 'studio', 'Generate the selected video before rendering. Choose Slideshow explicitly to use still images.'],
    ['presenter', ILLUSTRATED_FILM, 'video', NOT_PRESENTER],
    ['presenter', PRESENTER_FILM, 'video', null],
    [undefined, NO_FILM, 'studio', null],
    [undefined, ILLUSTRATED_FILM, 'video', null],
    [undefined, PRESENTER_FILM, 'video', null],
  ];
  for (const [pictureKind, topicCode, mode, blocked] of table) {
    const visuals = await visualsFor(db.sql, topicCode, withStage4({ ...(pictureKind ? { pictureKind } : {}), ...(topicCode === PRESENTER_FILM ? { presenterImage: PRESENTER_IMAGE } : {}) }));
    assert.deepEqual([visuals.mode, visualsBlockedReason(visuals)], [mode, blocked], `${pictureKind} ${topicCode}`);
    assert.equal(visualsStatus(visuals).blockedReason, blocked);
    assert.equal(visualsStatus(visuals).videoTakes.length, topicCode === NO_FILM ? 0 : 1);
  }
});

test('the chosen kind wins over the earlier picture setting, which only decides runs without a kind', async () => {
  const modeOf = async (over: Partial<NonNullable<ProductionRun['stage4']>>) => (await visualsFor(db.sql, ILLUSTRATED_FILM, withStage4(over))).mode;
  assert.equal(await modeOf({ pictureKind: 'illustrated', visualSource: 'studio' }), 'video');
  assert.equal(await modeOf({ pictureKind: 'drawn', visualSource: 'clips' }), 'studio');
  assert.equal(await modeOf({ visualSource: 'studio' }), 'studio');
  assert.equal(await modeOf({ visualSource: 'clips' }), 'video');
});

test('a film of a storyboard that changed since keeps its reason, unless the drawings were chosen', async () => {
  for (const over of [{}, { pictureKind: 'illustrated' as const }]) {
    assert.match(visualsBlockedReason(await visualsFor(db.sql, STALE_FILM, withStage4(over))) ?? '', /^The scenes, style or characters changed after the video was made\./);
  }
  assert.equal(visualsBlockedReason(await visualsFor(db.sql, STALE_FILM, withStage4({ pictureKind: 'drawn' }))), null);
});

/** Hashes of saved runs from before `pictureKind` existed, retaken when the sample ending changed (the loop was removed). If one moves, masters saved earlier go out of date. */
const BEFORE_PICTURE_KIND = {
  drawnMaster: '0d6c09f14e233cdad4c70d45cbd10dff07a7cb6216c69ec8b8f41add7e48cbdd',
  filmMaster: '18884691d67bc93f476dca003daad7f360235403ac12a98bbbea94a5d0333796',
  savedRun: 'f5260390a5fe139af33b613698b2bbf8161288a7181200b515fe42dde05a1be1',
  editedStage4: 'bcc62e0b013291cd62c1e6f80344a959918177662ac29bda043ba07a64935f5a',
};

test('runs saved before the picture kind keep the exact inputs of their masters', async () => {
  const saved = [{}, { visualSource: 'clips' as const }, { visualSource: 'studio' as const }, { useSceneClips: true }];
  for (const topicCode of [NO_FILM, ILLUSTRATED_FILM]) {
    for (const over of saved) {
      const run = withStage4(over);
      const picture = await visualsFor(db.sql, topicCode, run);
      const inputs = currentMasterInputs(run, 'Saved before', null, 'studio', 'studio', picture);
      // The row id depends on the order of this file's fixtures, so the take number stands in for it.
      const stable = inputs.video ? { ...inputs, video: picture.video.selected!.version } : inputs;
      const film = topicCode === ILLUSTRATED_FILM && over.visualSource !== 'studio';
      assert.equal(masterInputRevision(stable), film ? BEFORE_PICTURE_KIND.filmMaster : BEFORE_PICTURE_KIND.drawnMaster, `${topicCode} ${JSON.stringify(over)}`);
    }
  }
  const run = seedRun();
  assert.equal(sha256Canonical(runSchema.parse(run)), BEFORE_PICTURE_KIND.savedRun);
  const stage4 = { ...run.stage4!, visualSource: 'studio' as const, videoSyncAccepted: { videoVersionId: 1, voiceoverVersionId: 2 } };
  assert.equal(sha256Canonical(buildStage4FromStoryboard('013', run.stage3!, stage4)), BEFORE_PICTURE_KIND.editedStage4);
});
