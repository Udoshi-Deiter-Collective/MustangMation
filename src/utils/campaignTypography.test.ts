import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breakRun, splitCaptions, textDirection } from '../campaign/typography';
import { emptyCampaign } from '../campaign/model';
import { captionsFor } from '../campaign/paint';
import { subtitleFile } from '../campaign/export';

test('the first strong letter sets the reading direction, including headlines starting with a price', () => {
  assert.equal(textDirection('$31 – يُطلّ على البحر'), 'rtl');
  assert.equal(textDirection('١٢ ₪ “בוקר טוב!”'), 'rtl');
  assert.equal(textDirection('£5.99 — Morning'), 'ltr');
  assert.equal(textDirection('١٢ AED'), 'ltr');
  assert.equal(textDirection('🌄 海の家'), 'ltr');
});
test('a wrapped word keeps its graphemes and sentence punctuation together', () => {
  const width = (s: string) => Array.from(new Intl.Segmenter().segment(s)).length;
  assert.deepEqual(breakRun('新しい朝。', 4, width), ['新しい', '朝。']);
  assert.deepEqual(breakRun('A👨‍👩‍👧‍👦é🇯🇵', 2, width), ['A👨‍👩‍👧‍👦', 'é🇯🇵']);
});
test('captions with no whitespace are divided into timed cues in preview and exported SRT', () => {
  const c = emptyCampaign();
  c.narration = '朝の光に包まれた小さな海辺で大切な人と過ごす特別な時間。のんびりとくつろげる海辺の宿をご案内します。';
  c.duration = 9;
  const cues = captionsFor(c);
  assert.ok(cues.length >= 3);
  assert.equal(cues.map((cue) => cue.text).join(''), c.narration);
  assert.equal(cues[0].start, 0);
  for (const [index, cue] of cues.entries()) {
    assert.ok(cue.text.length <= 18);
    assert.ok(cue.end > cue.start);
    if (index) assert.equal(cues[index - 1].end, cue.start);
    assert.ok(subtitleFile(c).includes(cue.text));
  }
  assert.equal(cues.at(-1)!.end, 9);
  c.duration = 12;
  assert.equal(captionsFor(c).at(-1)!.end, 12);
  c.narration = '';
  assert.deepEqual(captionsFor(c), []);
  const explicit = splitCaptions('One two three four five six seven eight', 8);
  assert.deepEqual(explicit, [
    { text: 'One two three four five six seven', start: 0, end: 7 },
    { text: 'eight', start: 7, end: 8 },
  ]);
});
