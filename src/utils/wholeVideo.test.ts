import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoryboardScene } from '../types/pipeline';
import {
  MAX_VIDEO_STRETCH, NO_VIDEO_PROVIDERS, VIDEO_MODELS, VIDEO_MODEL_IDS, VIDEO_PROVIDER_IDS, buildVideoPrompt, defaultVideoModel, estimateVideoCostUsd,
  isVideoModelId, promptOverrun, videoModelName, videoProblem as problemWith, videoSeconds, videoShots, type VideoContent, type VideoModelId, type VideoProviderId,
} from './wholeVideo';

const scene = (sceneNumber: number, startSec: number, endSec: number, visualAction = `Action ${sceneNumber}`): StoryboardScene => ({
  sceneNumber, startSec, endSec, visualAction, voiceover: `Line ${sceneNumber}`, kineticText: '', highlightWords: [],
  visualTemplate: 'metric-callout', hasFace: false, assetPrompt: '', audioSfx: '',
} as unknown as StoryboardScene);
const only = (...ids: VideoProviderId[]) => ({ ...NO_VIDEO_PROVIDERS, ...Object.fromEntries(ids.map((id) => [id, true])) });
const videoProblem = (model: VideoModelId, c: VideoContent, ready = only('runway')) => problemWith(model, c, ready);
const film = (total: number, action = 'A coin rolls.') => [scene(1, 0, total / 2, action), scene(2, total / 2, total, action)];
const content = (scenes: StoryboardScene[], over: Partial<{ style: string; characters: string }> = {}) => ({ style: 'Ink wash.', characters: '', ...videoShots(scenes), ...over });

test('a video is requested in whole seconds, and stretched only within the limit', () => {
  assert.equal(videoSeconds('muse_video_2', 30), 30);
  assert.equal(videoSeconds('muse_video_2', 27.4), 28);
  assert.equal(videoSeconds('muse_video_2', 32), 30, 'slowed 7% to fill 32 s');
  assert.equal(videoSeconds('muse_video_2', 65), null);
  assert.equal(videoSeconds('happywan', 65), null);
  assert.equal(videoSeconds('pixverse_v7', 31.8), 32);
  assert.equal(videoSeconds('pixverse_v7', 65), 60);
  assert.equal(videoSeconds('pixverse_v7', 68), 60);
  assert.ok(68 / 60 <= MAX_VIDEO_STRETCH);
  assert.equal(videoSeconds('pixverse_v7', 0), null);
  assert.equal(videoSeconds('pixverse_v7', Number.NaN), null);
});

test('both formats have a model that makes them in one pass', () => {
  for (const total of [27, 30, 32]) assert.equal(defaultVideoModel(content(film(total)), only('runway')), 'muse_video_2');
  for (const total of [62, 65, 68]) assert.equal(defaultVideoModel(content(film(total)), only('runway')), 'pixverse_v7');
});

test('the default is a model of a connected provider, and one whose prompt limit fits', () => {
  const pick = (total: number, ...ids: VideoProviderId[]) => defaultVideoModel(content(film(total)), only(...ids));
  assert.equal(pick(30, 'omni'), 'google_omni');
  assert.equal(pick(30, 'higgsfield', 'openart'), 'higgsfield_muse_video_2');
  assert.equal(pick(65, 'fal', 'higgsfield'), 'fal_pixverse_v7');
  assert.equal(pick(65, 'openart'), 'openart_pixverse_v7');
  assert.equal(pick(30), 'muse_video_2', 'nothing connected: still shows a choice');
  const long = content(film(65, 'x'.repeat(1200)));
  assert.equal(defaultVideoModel(long, only('runway', 'fal')), 'fal_pixverse_v7', 'Runway takes only short prompts for PixVerse');
  assert.equal(defaultVideoModel(long, only('runway')), 'pixverse_v7');
});

test('every provider can film the short format, and is named when it is not connected', () => {
  for (const provider of VIDEO_PROVIDER_IDS) {
    const model = defaultVideoModel(content(film(30)), only(provider));
    assert.equal(VIDEO_MODELS[model].provider, provider);
    assert.equal(videoProblem(model, content(film(30)), only(provider)), null, model);
  }
  assert.match(videoProblem('fal_kling_4_5', content(film(30)))!, /^fal\.ai is not connected\./);
  assert.match(videoProblem('muse_video_2', content(film(30)), only())!, /^No video provider is connected yet\./);
  assert.match(videoProblem('google_omni', content(film(65)), only('omni'))!, /at most 30 seconds.*No connected provider makes one this long\.$/);
  assert.equal(videoModelName('fal_pixverse_v7'), 'PixVerse V7 on fal.ai');
  assert.equal(videoModelName('google_omni'), 'Google Omni 1.2');
});

test('cost follows the published per-second price, rounded up to a whole cent', () => {
  assert.equal(estimateVideoCostUsd('muse_video_2', 30), 2.4);
  assert.equal(estimateVideoCostUsd('happywan', 30), 6);
  assert.equal(estimateVideoCostUsd('pixverse_v7', 60), 8.53);
  assert.equal(estimateVideoCostUsd('google_omni', 30), 2.09);
  assert.equal(estimateVideoCostUsd('fal_seedance_2_6', 30), 15.17);
  assert.equal(estimateVideoCostUsd('openart_muse_video_2', 30), null, 'OpenArt charges plan credits');
});

test('shots cover the whole film, including gaps between scenes', () => {
  const { shots, totalSec } = videoShots([scene(2, 6, 10), scene(1, 0.5, 4)]);
  assert.equal(totalSec, 10);
  assert.deepEqual(shots.map((s) => [s.sceneNumber, s.fromSec, s.toSec]), [[1, 0, 6], [2, 6, 10]]);
});

test('the prompt is one film with a timed shot list, on the clock of the video that is made', () => {
  const scenes = [scene(1, 0, 13, 'Marcus lifts a brass gyroscope.'), scene(2, 13, 65, 'The same gyroscope spins on a "desk".')];
  const prompt = buildVideoPrompt(content(scenes, { characters: 'Marcus, 24, green hoodie.' }), 60);
  assert.match(prompt, /60-second vertical 9:16 film in 2 shots/);
  assert.ok(prompt.includes('Ink wash.'));
  assert.ok(prompt.includes('Marcus, 24, green hoodie.'));
  assert.match(prompt, /Anyone else looks clearly different/);
  assert.ok(prompt.includes('[0-12s] Marcus lifts a brass gyroscope.'), prompt);
  assert.ok(prompt.includes('[12-60s] The same gyroscope'), prompt);
  assert.match(prompt, /identical every time/);
  assert.match(prompt, /No text/);
  assert.ok(!prompt.includes('Line 1'), 'narration is added in Stage 4, so it is not sent');
});

test('colour codes and reference tags never reach the model', () => {
  const prompt = buildVideoPrompt(content([scene(1, 0, 30, 'A Mint Green (#00F5A0) arrow @hero rises.')]), 30);
  assert.ok(prompt.includes('A mint green arrow hero rises.'), prompt);
  assert.ok(!/[#@]/.test(prompt));
});

test('a prompt over the model limit is measured the way the model counts it', () => {
  const long = content(film(65, 'x'.repeat(1200)));
  assert.ok(promptOverrun('pixverse_v7', buildVideoPrompt(long, 60)) > 0);
  assert.equal(promptOverrun('muse_video_2', buildVideoPrompt(long, 30)), 0);
  assert.equal(promptOverrun('pixverse_v7', 'é'.repeat(1025)), 2, 'PixVerse counts UTF-8 bytes');
  assert.equal(promptOverrun('pixverse_v7', 'é'.repeat(1024)), 0);
});

test('problems are named before anything is paid for', () => {
  assert.equal(videoProblem('muse_video_2', content(film(30))), null);
  assert.equal(videoProblem('pixverse_v7', content(film(65))), null);
  assert.match(videoProblem('muse_video_2', content(film(65)))!, /Muse Video 2 makes at most 30 seconds.*65/);
  assert.match(videoProblem('pixverse_v7', content(film(65, 'x'.repeat(1200))))!, /about \d+ characters too long for PixVerse V7 on Runway\. Shorten the visual actions\.$/);
  assert.match(videoProblem('pixverse_v7', content(film(30, 'x'.repeat(1200))))!, /or choose Muse Video 2 on Runway\.$/);
  assert.match(videoProblem('muse_video_2', content([scene(1, 0, 15), scene(2, 15, 30, '  ')]))!, /Describe the visual action for scene 2/);
  assert.match(videoProblem('muse_video_2', content([]))!, /no scenes/);
});

test('model ids are checked against the list', () => {
  assert.deepEqual([...VIDEO_MODEL_IDS].sort(), Object.keys(VIDEO_MODELS).sort());
  assert.equal(isVideoModelId('muse_video_2'), true);
  for (const bad of ['toString', 'gen4.5', '', null, 5]) assert.equal(isVideoModelId(bad), false);
});
