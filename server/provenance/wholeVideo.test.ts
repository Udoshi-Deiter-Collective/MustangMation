import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { ProductionRun } from '../../src/types/pipeline';
import { stripView } from '../../src/utils/workspaceDiff';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { createTestDatabase, type TestDatabase } from '../db/testDb';
import { createSeedWorkspace } from '../storage';
import { saveVoiceoverTake } from '../testSupport/voiceoverTake';
import { activateVersion, completeVersion, reserveVersion } from './artifacts';
import { sha256Canonical } from './revisions';
import { legacyVideoContentRevision, takeClock, videoBlockedReason, videoContent, videoContentRevision, wholeVideo } from './wholeVideo';

let db: TestDatabase;
const seedRun = (): ProductionRun => structuredClone(createSeedWorkspace().runs[13]) as ProductionRun;
const RUN = seedRun();
const SCENES = RUN.stage3!.scenes;
/** The seed storyboard's own times, so a take can be moved away from them by a known amount. */
const STARTS = SCENES.map((s) => s.startSec);
const shifted = (by: number) => ({ starts: STARTS.map((s, i) => (i === 2 ? s + by : s)), totalSec: 30 });

const withStage4 = (over: Partial<NonNullable<ProductionRun['stage4']>>, run = seedRun()): ProductionRun => ({ ...run, stage4: { ...run.stage4!, ...over } });
const editScene = (index: number, over: object, run = seedRun()): ProductionRun => ({
  ...run, stage3: { ...run.stage3!, scenes: run.stage3!.scenes.map((s, i) => (i === index ? { ...s, ...over } : s)) },
});

async function addFilm(topicCode: string, revision: string, details: Record<string, unknown>): Promise<number> {
  const version = await reserveVersion(db.sql, {
    topicCode, kind: 'video', sceneNumber: null, fingerprint: null, revisions: { input: revision }, jobId: null, provider: 'runway', model: 'muse_video_2',
    createdBy: null, createdByLabel: 'Test',
  });
  await completeVersion(db.sql, version.id, { details });
  await activateVersion(db.sql, version.id);
  return version.id;
}

/** A film bought for whatever timing is in force now, as the video job saves it. */
async function buyFilm(topicCode: string, filmSec = 30): Promise<number> {
  const { timeline } = await takeClock(db.sql, topicCode, RUN);
  const content = await videoContent(db.sql, RUN, timeline);
  return addFilm(topicCode, videoContentRevision(content), { shots: content.shots, totalSec: content.totalSec, filmSec, durationSec: filmSec });
}

before(async () => {
  db = await createTestDatabase();
  await db.sql.begin((tx) => replaceWorkspaceData(tx, structuredClone(stripView(createSeedWorkspace()))));
});

after(async () => {
  await db?.drop();
});

test('the content revision ignores times and follows everything that is seen', async () => {
  const content = await videoContent(db.sql, RUN);
  const revision = videoContentRevision(content);
  const moved = { ...content, totalSec: 31, shots: content.shots.map((s) => ({ ...s, toSec: s.toSec + 0.5 })) };
  assert.equal(videoContentRevision(moved), revision);
  for (const other of [
    { ...content, style: 'Another style' }, { ...content, characters: 'A new face' }, { ...content, shots: [...content.shots].reverse() },
    { ...content, shots: content.shots.map((s, i) => (i === 0 ? { ...s, action: 'Something else' } : s)) },
  ]) assert.notEqual(videoContentRevision(other), revision);

  // Must stay byte for byte what films were stored under before whole-video-2.
  assert.equal(legacyVideoContentRevision(content), sha256Canonical({
    v: 'whole-video-1', style: content.style, characters: content.characters, shots: content.shots, totalSec: content.totalSec,
  }));
  assert.notEqual(legacyVideoContentRevision(moved), legacyVideoContentRevision(content));
});

test('a film bought before shot times were recorded keeps its state, whatever the voiceover does', async () => {
  const code = '101';
  await addFilm(code, legacyVideoContentRevision(await videoContent(db.sql, RUN)), { durationSec: 30, hasAudio: false, requestedSec: 30 });
  const check = async (run: ProductionRun) => wholeVideo(db.sql, code, run);
  assert.deepEqual([(await check(RUN)).current, (await check(RUN)).sync], [true, null]);
  assert.equal((await check(editScene(0, { visualAction: 'Something else' }))).current, false);
  assert.equal((await check(editScene(4, { endSec: 31 }))).current, false, 'as before, its storyboard times are part of it');

  await saveVoiceoverTake(db.sql, code, SCENES, shifted(4));
  const later = await check(RUN);
  assert.equal(later.current, true);
  assert.equal(videoBlockedReason(later), null);
  assert.deepEqual(later.takes.map((t) => t.state), ['current']);
});

test('a new voiceover take keeps the film while shots move at most 1.5 s, and says so when they move further', async () => {
  const code = '102';
  const first = await saveVoiceoverTake(db.sql, code, SCENES, shifted(0));
  const film = await buyFilm(code);
  assert.deepEqual((await wholeVideo(db.sql, code, RUN)).sync, { inSync: true, reason: null });

  for (const by of [0.8, 1.4, 1.5]) {
    await saveVoiceoverTake(db.sql, code, SCENES, shifted(by));
    const near = await wholeVideo(db.sql, code, RUN);
    assert.deepEqual([near.current, near.sync, videoBlockedReason(near)], [true, { inSync: true, reason: null }, null], `${by} s`);
  }
  for (const by of [1.6, 2.5]) {
    const take = await saveVoiceoverTake(db.sql, code, SCENES, shifted(by));
    const far = await wholeVideo(db.sql, code, RUN);
    assert.equal(far.current, false, `${by} s`);
    assert.equal(far.sync!.inSync, false);
    assert.match(far.sync!.reason!, new RegExp(`${by} seconds`));
    assert.match(videoBlockedReason(far)!, /current timing\. Generate the video again/);
    assert.deepEqual(far.takes.map((t) => t.state), ['stale']);

    const accept = (videoVersionId: number, voiceoverVersionId: number) => withStage4({ videoSyncAccepted: { videoVersionId, voiceoverVersionId } });
    const accepted = await wholeVideo(db.sql, code, accept(film, take));
    assert.deepEqual([accepted.current, accepted.sync!.inSync, videoBlockedReason(accepted)], [true, false, null]);
    assert.equal((await wholeVideo(db.sql, code, accept(film, first))).current, false, 'accepted for another take');
    assert.equal((await wholeVideo(db.sql, code, accept(film + 1000, take))).current, false, 'another film was accepted');
    const edited = await wholeVideo(db.sql, code, editScene(0, { visualAction: 'Something else' }, accept(film, take)));
    assert.equal(edited.current, false, 'accepting the timing does not accept other scenes');
    assert.match(videoBlockedReason(edited)!, /scenes, style or characters changed/);
  }
});

test('the film may be stretched to 1.15x to fill the narration, and no further', async () => {
  for (const [code, ratio, current] of [['103', 1.14, true], ['104', 1.16, false]] as const) {
    await saveVoiceoverTake(db.sql, code, SCENES, shifted(0));
    await buyFilm(code, 30 / ratio);
    const film = await wholeVideo(db.sql, code, RUN);
    assert.equal(film.current, current, String(ratio));
    if (!current) assert.match(film.sync!.reason!, /too far to stretch/);
  }
});

test('a voiceover that cannot time the video never puts a paid film out of date', async () => {
  const code = '105';
  await saveVoiceoverTake(db.sql, code, SCENES, shifted(0));
  await buyFilm(code);
  // Reworded with the same number of words: the old word times would fit, but describe other text.
  const reworded = editScene(1, { voiceover: SCENES[1].voiceover.replace(/^\S+/, 'Suddenly') });
  assert.match((await takeClock(db.sql, code, reworded)).problem!, /scene 2 changed\. Generate the voiceover again\.$/);
  assert.deepEqual((await wholeVideo(db.sql, code, reworded)).sync, null);
  assert.equal((await wholeVideo(db.sql, code, reworded)).current, true);
  // Skipping that voiceover puts the storyboard's times back in charge.
  assert.deepEqual(await takeClock(db.sql, code, withStage4({ voiceoverSkipped: true }, reworded)), { voiceover: null, timeline: null, problem: null, changedScenes: [] });

  await saveVoiceoverTake(db.sql, code, SCENES, { starts: STARTS.map((s) => s / 2), totalSec: 15 });
  assert.match((await takeClock(db.sql, code, RUN)).problem!, /needs at least 27/);
  assert.equal((await wholeVideo(db.sql, code, RUN)).current, true);
});

test('without a take, a film is judged against the storyboard, and a short delivery is still usable', async () => {
  const code = '106';
  await buyFilm(code, 20);
  assert.equal((await wholeVideo(db.sql, code, RUN)).current, true, 'nothing moved since it was bought');
  await buyFilm(code);
  const cut = (by: number) => editScene(1, { startSec: STARTS[1] + by });
  assert.equal((await wholeVideo(db.sql, code, cut(1))).current, true);
  assert.equal((await wholeVideo(db.sql, code, cut(2))).current, false);
  // A take without word timings cannot move anything either.
  const version = await reserveVersion(db.sql, {
    topicCode: code, kind: 'voiceover', sceneNumber: null, fingerprint: null, revisions: {}, jobId: null, provider: 'studio', model: null, createdBy: null, createdByLabel: 'Test',
  });
  await activateVersion(db.sql, version.id);
  assert.equal((await wholeVideo(db.sql, code, RUN)).current, true);
});

test('no film is no film', async () => {
  const none = await wholeVideo(db.sql, '107', RUN);
  assert.deepEqual(none, { selected: null, current: false, sync: null, takes: [] });
  assert.equal(videoBlockedReason(none), null);
});

test('a presenter film is current for its own take and image only, whatever the storyboard does', async () => {
  const code = '108';
  const image = (sha: string) => ({ versionId: 1, filename: 'p.png', sha256: sha.repeat(64), width: 1080, height: 1920 });
  const chosen = (sha: string, run = seedRun()) => withStage4({ presenterImage: image(sha) }, run);
  const take = await saveVoiceoverTake(db.sql, code, SCENES, shifted(0));
  const film = await addFilm(code, 'c'.repeat(64), {
    pictureKind: 'presenter', voiceoverVersionId: take, imageHash: 'a'.repeat(64), shots: [{ sceneNumber: 1, fromSec: 0, toSec: 30 }], totalSec: 30, filmSec: 30,
  });
  const state = async (run: ProductionRun) => {
    const video = await wholeVideo(db.sql, code, run);
    assert.equal(video.sync, null);
    assert.equal(video.takes[0].state, video.current ? 'current' : 'stale');
    assert.equal(videoBlockedReason(video) === null, video.current);
    return video;
  };
  assert.equal((await state(chosen('a'))).current, true);
  assert.equal((await state(editScene(0, { visualAction: 'Something else' }, chosen('a')))).current, true, 'the storyboard is not in the picture');
  assert.match(videoBlockedReason(await state(chosen('b')))!, /presenter image changed/);
  assert.equal((await state(RUN)).current, false, 'the image was removed');

  // The same timing in another recording is another voice.
  const again = await saveVoiceoverTake(db.sql, code, SCENES, shifted(0));
  assert.equal((await state(chosen('a'))).current, false);
  const accepted = withStage4({ presenterImage: image('a'), videoSyncAccepted: { videoVersionId: film, voiceoverVersionId: again } });
  assert.equal((await state(accepted)).current, false, 'lips cannot be accepted into another take');
  await activateVersion(db.sql, take);
  assert.equal((await state(chosen('a'))).current, true, 'choosing the earlier take again brings its film back');
  const reworded = editScene(1, { voiceover: SCENES[1].voiceover.replace(/^\S+/, 'Suddenly') }, chosen('a'));
  assert.equal((await state(withStage4({ voiceoverSkipped: true }, reworded))).current, false, 'the master would not use that take');
});
