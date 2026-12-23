import assert from 'node:assert/strict';
import test from 'node:test';
import type { PublishReceipt } from '../types/pipeline';
import { notPublicWhenUploaded, publishDestination, publishSummary, receiptNextStep } from './publishOutcome';

const NAMES = { youtube: 'YouTube Shorts', tiktok: 'TikTok', instagram: 'Instagram Reels', facebook: 'Facebook Reels' } as const;
const receipt = (platformId: keyof typeof NAMES, status: PublishReceipt['status'], over: Partial<PublishReceipt> = {}): PublishReceipt => ({
  id: `${platformId}-${status}`, platform: NAMES[platformId], platformId, externalPostId: 'abcdefghijk', status, publishedAt: '2026-12-23T03:04:00Z', ...over,
});

test('the summary separates live posts from uploads nobody can see yet', () => {
  const all = [receipt('youtube', 'unlisted_checking'), receipt('tiktok', 'draft'), receipt('instagram', 'published'), receipt('facebook', 'published')];
  const { message, pending } = publishSummary(all);
  assert.equal(message, 'Live on Instagram Reels and Facebook Reels. Not public yet: YouTube Shorts (unlisted) and TikTok (in drafts).');
  assert.deepEqual(pending.map((r) => r.platformId), ['youtube', 'tiktok']);
  assert.equal(publishSummary([receipt('tiktok', 'published')]).message, 'Live on TikTok.');
});

test('next steps link to YouTube Studio only for a real video id', () => {
  assert.equal(receiptNextStep(receipt('youtube', 'unlisted_checking'))?.link?.href, 'https://studio.youtube.com/video/abcdefghijk/edit');
  assert.equal(receiptNextStep(receipt('youtube', 'unlisted_checking', { externalPostId: '../../evil' }))?.link, undefined);
  assert.match(receiptNextStep(receipt('tiktok', 'draft'))?.text ?? '', /Inbox/);
  assert.equal(receiptNextStep(receipt('instagram', 'published')), null);
  assert.equal(receiptNextStep(receipt('youtube', 'failed')), null);
});

test('only the newest upload per platform counts as not public', () => {
  const old = receipt('tiktok', 'draft', { publishedAt: '2026-12-22T00:00:00Z' });
  assert.deepEqual(notPublicWhenUploaded([receipt('tiktok', 'published'), old]), []);
  assert.deepEqual(notPublicWhenUploaded([old]).map((r) => r.platformId), ['tiktok']);
  assert.deepEqual(notPublicWhenUploaded(undefined), []);
});

test('destinations follow the publishing defaults', () => {
  const defaults = { youtube: 'unlisted', tiktok: 'inbox_draft' } as const;
  assert.equal(publishDestination('instagram', defaults, 'zernio')?.isPublic, true);
  assert.match(publishDestination('youtube', defaults, 'zernio')?.label ?? '', /Unlisted/);
  assert.match(publishDestination('tiktok', defaults, 'zernio')?.label ?? '', /drafts/);
  // Zernio cannot post privately to TikTok, so that setting ends in drafts there.
  assert.match(publishDestination('tiktok', { ...defaults, tiktok: 'direct_private' }, 'zernio')?.label ?? '', /drafts/);
  assert.match(publishDestination('tiktok', { ...defaults, tiktok: 'direct_private' }, 'direct')?.label ?? '', /Private/);
  assert.equal(publishDestination('tiktok', { ...defaults, tiktok: 'direct_public' }, 'zernio')?.isPublic, true);
  assert.equal(publishDestination('youtube', undefined, undefined), null, 'unknown settings make no promise');
});
