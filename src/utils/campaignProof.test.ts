import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCampaign, formats, newShot, timeline } from '../campaign/model';
import { proofFrames, publicFields, wrapProof } from '../campaign/proof';

test('review sheets carry one snapshot of each selected placement or one frame per timed scene', () => {
  const campaign = emptyCampaign();
  campaign.shots = Array.from({ length: 12 }, (_, i) => ({ ...newShot('Scene ' + (i + 1)), weight: i + 1 }));
  const still = proofFrames(campaign, formats, true, 12);
  assert.equal(still.length, 3);
  assert.deepEqual(
    still.flat().map((frame) => frame.format),
    formats,
  );
  assert.ok(still.flat().every((frame) => frame.at === 0));
  campaign.kind = 'video';
  campaign.duration = 40;
  const video = proofFrames(campaign, ['square', 'story'], true, 12);
  assert.equal(video.length, 4);
  for (const name of ['square', 'story']) {
    const times = video
      .flat()
      .filter((frame) => frame.format === name)
      .map((frame) => frame.at);
    assert.deepEqual(
      times,
      timeline(campaign).map((item) => item.start + item.length / 2),
    );
  }
  assert.deepEqual(
    proofFrames(campaign, ['feed'], false, 16)[0].map((frame) => frame.at),
    [16],
  );
  assert.ok(publicFields(campaign, false, 39).some(([, value]) => value === 'Scene 12'));
});
test('the proof never includes internal notes, creative directions, result metrics or media keys', () => {
  const campaign = emptyCampaign();
  campaign.notes = 'Private';
  campaign.brief = 'Private';
  campaign.shots = [newShot('Spring', 'A new offer', 'plain')];
  campaign.results = [{ key: 'Private', clicks: 100, impressions: 300, conversions: 10, revenue: 2300, spend: 40 }];
  campaign.brand.disclosure = 'At participating stores.';
  const text = JSON.stringify(publicFields(campaign, false));
  assert.match(text, /Spring/);
  assert.match(text, /At participating stores/);
  assert.doesNotMatch(text, /Private|plain|2300/);
});
test('proof copy wraps without losing long links, grapheme clusters and deliberate line breaks', () => {
  const url = 'https://example.test/' + '📍'.repeat(34) + '?ad=summer';
  const lines = wrapProof(url, 9, (text) => Array.from(text).length);
  assert.equal(lines.join(''), url);
  assert.ok(lines.every((line) => Array.from(line).length <= 9));
  assert.deepEqual(
    wrapProof('First line\nNext line', 12, (text) => text.length),
    ['First line', 'Next line'],
  );
  assert.deepEqual(
    wrapProof('áb́', 2, (text) => text.length),
    ['á', 'b́'],
  );
});
