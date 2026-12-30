import test from 'node:test';
import assert from 'node:assert/strict';
import { AD_BRIEF_PREFIX, REQUIRED_LINE } from '../campaign/direction';
import {
  captionFor,
  draftPosts,
  postIssue,
  publishText,
  setCaption,
  sharedCaption,
  POST_CHANNELS,
} from './platformCopy';

const required = 'Subject to availability.';
const brief =
  AD_BRIEF_PREFIX + 'Room service\n' + REQUIRED_LINE + JSON.stringify(required) + '\nPrivate notes about the buyer.';

test('every local post starts with public copy and the required line, without a house brand, playlist or private notes', () => {
  const result = draftPosts('Landing', 'Book now.', brief);
  const all = JSON.stringify(result);
  assert.doesNotMatch(all, /Verio|Private|Playlist|Advertising brief/);
  for (const id of POST_CHANNELS) {
    assert.equal(captionFor(result.package, id), 'Book now.\n' + required);
    assert.equal(postIssue(result.package, id, required), '');
  }
});

test('changing one caption leaves the others untouched and a shared edit preserves the channel extras', () => {
  const original = draftPosts('Landing', 'Visit the coast.').package;
  original.youtubeShorts.relatedVideoLink = 'https://example.test/weekend';
  original.tiktok.pinnedComment = 'After the screening';
  for (const id of POST_CHANNELS) {
    const next = setCaption(original, id, 'Dinner is at eight.');
    assert.equal(captionFor(next, id), 'Dinner is at eight.');
    for (const other of POST_CHANNELS) if (other !== id) assert.equal(captionFor(next, other), 'Visit the coast.');
    const shared = sharedCaption(next, 'Doors at seven.');
    for (const other of POST_CHANNELS) assert.equal(captionFor(shared, other), 'Doors at seven.');
    assert.equal(shared.tiktok.pinnedComment, original.tiktok.pinnedComment);
    assert.equal(publishText(shared, 'youtube'), 'Doors at seven.\n\nRelated: https://example.test/weekend');
    assert.equal(captionFor(original, id), 'Visit the coast.');
  }
});

test('title, appended related video, caption and literal disclosure get checked before adapter trimming', () => {
  const pkg = draftPosts('A'.repeat(100), required).package;
  for (const id of POST_CHANNELS) {
    const limit = id === 'youtube' ? 5000 : 2200;
    const atLimit = setCaption(pkg, id, 'x'.repeat(limit - required.length) + required);
    assert.equal(postIssue(atLimit, id, required), '');
    assert.match(postIssue(setCaption(pkg, id, 'x'.repeat(limit + 1)), id, required), /Shorten/);
    assert.match(postIssue(setCaption(pkg, id, 'Just book'), id, required), /Restore/);
    if (id === 'youtube') {
      atLimit.youtubeShorts.relatedVideoLink = 'See this';
      assert.match(postIssue(atLimit, 'youtube'), /Shorten/);
    }
  }
  pkg.youtubeShorts.title += '!';
  assert.match(postIssue(pkg, 'youtube'), /title/);
  assert.equal(postIssue(pkg, 'instagram'), '');
});
