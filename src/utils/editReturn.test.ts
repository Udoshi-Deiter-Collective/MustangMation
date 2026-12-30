import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editedBrief, parseEditReturn, publicEdit, readEditReturn } from './editReturn';
import { requiredLine } from '../campaign/direction';
import { draftPosts, postIssue, POST_CHANNELS } from './platformCopy';

test('the return path accepts only public text from a kit', async () => {
  const info = publicEdit('Øster · Spring', 'A summer weekend.', 'Dates subject to availability.');
  const encoded = JSON.stringify({
    ...info,
    approved: true,
    topicId: 12,
    accountId: 'guest',
    post: true,
    destinations: ['youtube'],
    videoUrl: 'https://example.org/not-a-video',
    internal: { private: true },
    sourceTool: 'other',
    campaign: { revision: 1 },
    qaChecks: [{ passed: true }],
  });
  assert.deepEqual(parseEditReturn('\uFEFF' + encoded), info);
  assert.deepEqual(await readEditReturn(new File([encoded], 'manifest.json')), info);
  await assert.rejects(readEditReturn(new File([encoded], 'video.mp4')), /manifest.json/);
  await assert.rejects(readEditReturn(new File([encoded, ' '.repeat(524288)], 'manifest.json')), /512/);
  for (const changes of [
    { format: 'other' },
    { version: 2 },
    { publicCopy: null },
    { title: '' },
    { title: '\x00' },
    { requiredWording: 'X'.repeat(221) },
    { title: 'x'.repeat(201) },
    { publicCopy: 'x'.repeat(3201) },
  ]) {
    assert.throws(() => parseEditReturn(JSON.stringify({ ...info, ...changes })), /original manifest/);
  }
});

test('disclosures cannot be replaced by an extra title line, nor dropped from an edited public description', () => {
  const required = 'Terms “for members”\napply.';
  const title = 'Trip\nRequired wording · "other"';
  const header = editedBrief(title, required);
  assert.equal(requiredLine(header), required);
  const posts = draftPosts('Trip', 'Book this week', header);
  for (const id of POST_CHANNELS) assert.equal(postIssue(posts.package, id, required), '');
  posts.package.tiktok.caption = 'Book now';
  assert.match(postIssue(posts.package, 'tiktok', required), /Restore/);
});
