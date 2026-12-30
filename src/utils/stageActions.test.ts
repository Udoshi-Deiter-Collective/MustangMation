import assert from 'node:assert/strict';
import test from 'node:test';
import type { PublishReceipt } from '../types/pipeline';
import { MASTER_CHECK_PENDING, MASTER_NOT_CURRENT } from './productionRun';
import { finishedStages, latestReceipt, NO_VIDEO, platformsLeft, stage3Action, stage4Action, stage5Action, type Stage4ActionInput } from './stageActions';

const three = { hasScript: true, sceneCount: 6, busy: false, approving: false, approved: false, openFlags: 0, generatesVideo: false, videoReady: false };

test('stage 3 walks from script to storyboard to approval to the next stage', () => {
  assert.equal(stage3Action({ ...three, hasScript: false, sceneCount: 0 }).kind, 'write-script');
  assert.equal(stage3Action({ ...three, sceneCount: 0 }).kind, 'create');
  assert.equal(stage3Action(three).kind, 'approve-continue');
  assert.equal(stage3Action({ ...three, approved: true }).kind, 'continue');
  assert.equal(stage3Action({ ...three, busy: true }).disabled, true);
});

test('stage 3 says approving accepts open critic notes', () => {
  assert.match(stage3Action({ ...three, openFlags: 1 }).status, /1 critic note is open/);
  assert.match(stage3Action({ ...three, openFlags: 2 }).status, /2 critic notes are open/);
});

test('stage 3 stays put at approval, then sends the editor on to generate the video', () => {
  assert.equal(stage3Action({ ...three, generatesVideo: true }).kind, 'approve');
  const waiting = stage3Action({ ...three, generatesVideo: true, approved: true });
  assert.equal(waiting.kind, 'continue');
  assert.equal(stage3Action({ ...three, generatesVideo: true, approved: true, videoReady: true }).kind, 'continue');
});

const approvedNode = { state: 'approved' as const, canApprove: false, blockedReason: null };
const four: Stage4ActionInput = {
  busy: null, hasStoryboard: true, lostUpload: false, external: false, readyToPublish: false, storyboardApproved: true,
  storyboard: approvedNode, visualsBlockedReason: null, narrationStale: false, paidVoiceProvider: null, master: null, failedChecks: 0,
};
const good = { passes: true, measured: true, current: true };

test('stage 4 offers the first thing that has to happen next', () => {
  const needs = { state: 'needs_reapproval' as const, canApprove: true, blockedReason: null };
  assert.equal(stage4Action({ ...four, storyboard: needs, narrationStale: true }).kind, 'approve');
  assert.equal(stage4Action({ ...four, narrationStale: true, master: { ...good, current: false } }).kind, 'regenerate-narration');
  assert.equal(stage4Action(four).label, 'Generate video');
  assert.equal(stage4Action({ ...four, master: { ...good, current: false } }).label, 'Render again');
  assert.equal(stage4Action({ ...four, master: { ...good, passes: false } }).kind, 'render');
  assert.equal(stage4Action({ ...four, master: { ...good, measured: false } }).kind, 'recheck');
  assert.equal(stage4Action({ ...four, master: good, failedChecks: 2 }).kind, 'review-checks');
  assert.equal(stage4Action({ ...four, master: good, readyToPublish: true }).kind, 'continue');
});

test('stage 4 never offers a render the server would refuse', () => {
  assert.equal(stage4Action({ ...four, storyboardApproved: false, storyboard: null }).kind, 'open-stage3');
  assert.equal(stage4Action({ ...four, storyboardApproved: false, storyboard: { state: 'not_approved', canApprove: true, blockedReason: null } }).kind, 'approve');
  assert.equal(stage4Action({ ...four, visualsBlockedReason: 'Scene 2 has no clip.' }).status, 'Scene 2 has no clip.');
  assert.equal(stage4Action({ ...four, hasStoryboard: false, storyboard: null }).kind, 'open-stage3');
  const blocked = stage4Action({ ...four, storyboard: { state: 'not_approved', canApprove: false, blockedReason: 'No scenes.' } });
  assert.deepEqual([blocked.disabled, blocked.status], [true, 'No scenes.']);
});

test('stage 4 says when regenerating the narration uses provider credits', () => {
  assert.match(stage4Action({ ...four, narrationStale: true, paidVoiceProvider: 'ElevenLabs' }).status, /uses ElevenLabs credits/);
  assert.doesNotMatch(stage4Action({ ...four, narrationStale: true }).status, /credits/);
});

test('stage 4 handles uploads without asking for a storyboard', () => {
  const upload = { ...four, external: true, hasStoryboard: false, storyboard: null, storyboardApproved: false };
  assert.equal(stage4Action({ ...upload, master: { ...good, passes: false } }).kind, 'replace-upload');
  assert.equal(stage4Action({ ...upload, master: { ...good, measured: false } }).kind, 'recheck');
  assert.equal(stage4Action({ ...upload, master: good, readyToPublish: true }).kind, 'continue');
  assert.equal(stage4Action({ ...four, lostUpload: true, narrationStale: true }).kind, 'restore');
});

const receipt = (over: Partial<PublishReceipt>): PublishReceipt =>
  ({ id: 'r', platform: 'TikTok', platformId: 'tiktok', status: 'published', externalPostId: '1', publishedAt: '2026-12-24T00:00:00Z', ...over }) as PublishReceipt;

test('platforms that already have the video are left out, failed ones are not', () => {
  assert.deepEqual(platformsLeft(['youtube', 'tiktok'], [receipt({})]), ['youtube']);
  assert.deepEqual(platformsLeft(['youtube', 'tiktok'], [receipt({ status: 'failed' })]), ['youtube', 'tiktok']);
  assert.deepEqual(platformsLeft(['tiktok'], [receipt({ status: 'failed' }), receipt({ status: 'draft' })]), []);
  assert.deepEqual(platformsLeft(['tiktok'], undefined), ['tiktok']);
  assert.equal(latestReceipt([receipt({ platformId: undefined, platform: 'YouTube Shorts' })], 'youtube')?.platform, 'YouTube Shorts');
});

const five = {
  busy: null, hasPackage: true, hasScript: true, published: false, master: { publishable: true, reason: null },
  hasFile: true, canConnect: true, ready: ['youtube', 'tiktok'] as const, left: ['youtube', 'tiktok'] as const,
};

test('stage 5 names what publishing will do', () => {
  assert.equal(stage5Action(five).label, 'Publish to 2 platforms');
  assert.equal(stage5Action({ ...five, left: ['tiktok'] }).label, 'Publish to TikTok');
  assert.equal(stage5Action({ ...five, left: [] }).kind, 'done');
  const deselected = stage5Action({ ...five, left: [], available: ['youtube'] });
  assert.equal(deselected.disabled, true);
  assert.equal(deselected.status, 'Select a destination to continue.');
});

test('stage 5 always says why publishing is blocked, also after a first post', () => {
  const stale = { publishable: false, reason: MASTER_NOT_CURRENT };
  for (const published of [false, true]) {
    const action = stage5Action({ ...five, left: ['tiktok'], published, master: stale });
    assert.deepEqual([action.kind, action.status, action.quiet], ['open-stage4', MASTER_NOT_CURRENT, published]);
  }
  assert.equal(stage5Action({ ...five, master: { publishable: false, reason: MASTER_CHECK_PENDING } }).kind, 'busy');
  assert.equal(stage5Action({ ...five, hasFile: false }).kind, 'open-stage4');
  assert.equal(stage5Action({ ...five, ready: [], left: [] }).kind, 'connect');
  assert.equal(stage5Action({ ...five, ready: [], left: [], canConnect: false }).disabled, true);
  assert.equal(stage5Action({ ...five, hasFile: false, master: stale }).status, NO_VIDEO);
  assert.equal(stage5Action({ ...five, hasPackage: false }).kind, 'create-package');
  assert.equal(stage5Action({ ...five, hasPackage: false, hasScript: false }).kind, 'set-up');
});

test('a stage with unfinished work is not finished', () => {
  assert.deepEqual(finishedStages({ hasScript: true, storyboardApproved: true, videoReady: false, published: false }), { 1: true, 2: true, 3: true, 4: false, 5: false });
});
