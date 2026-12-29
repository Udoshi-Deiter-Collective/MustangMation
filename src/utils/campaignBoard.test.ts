import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromDirection, catalog } from '../campaign/catalog';
import { campaignRead, narrationLines, planStory, planFrames } from '../campaign/storyPlan';
import { clipRange, clipTime } from '../campaign/clip';
import { applyVariant, assetUsesValid, newShot } from '../campaign/model';
import { guideFile, guides } from '../data/guides';

test('the storyboard draft uses the supplied words in order, with no invented evidence or approval', () => {
  const c = fromDirection(catalog[1], 'video');
  const read = campaignRead(c);
  assert.match(read, /Élan/);
  assert.ok(read.endsWith(c.cta));
  for (const count of [6, 7, 8]) {
    const frames = planFrames(c, count);
    const lines = narrationLines(read, count);
    assert.equal(lines.length, count);
    assert.equal(lines.join(' '), read.replace(/\s+/g, ' '));
    assert.equal(frames[0].scene, 0);
    assert.equal(frames.at(-1)?.scene, c.shots.length - 1);
    for (const format of ['rapid-30s', 'crosspost-65s'] as const) {
      const { script, board } = planStory(c, lines, format, frames);
      assert.equal(board.verificationStatus, 'draft');
      assert.deepEqual(script.researchStats, []);
      assert.equal(script.beats.length, count);
      assert.deepEqual(
        board.scenes.map((s) => s.voiceover),
        lines,
      );
      assert.equal(board.scenes.at(-1)?.endSec, format === 'rapid-30s' ? 30 : 65);
      assert.equal(board.scenes.at(-1)?.kineticText, c.cta);
      assert.equal(board.scenes[0].startSec, 0);
      assert.ok(board.scenes.every((s, i) => !i || board.scenes[i - 1].endSec === s.startSec));
    }
  }
});

test('manual panel breaks and exact advertiser wording remain intact', () => {
  const c = fromDirection(catalog[3]);
  c.brand.disclosure = 'L’offre est valable en magasin.';
  const lines = ['Une idée ?', 'Une couleur.', 'Un souvenir.', 'Un cadeau.', 'Une offre.', 'Visitez la boutique.'];
  assert.deepEqual(narrationLines(lines.join('\n'), 6), lines);
  const frames = planFrames(c, 6);
  assert.ok(frames.every((f, i) => f.scene === 0 && (i === 0 || f.position > frames[i - 1].position)));
  const { script } = planStory(c, lines, 'rapid-30s', frames);
  assert.equal(script.learningPearls[0].text, c.brand.disclosure);
  assert.deepEqual(narrationLines('One word', 6), []);
  assert.throws(() => planStory(c, [], 'rapid-30s', []), /narration/);
});

test('a new catalog picture cannot inherit a clip’s sound or trim and both tracks use the same loop points', () => {
  const c = fromDirection(catalog[0]);
  const id = '5cd2021d-670d-4d2f-ad34-63a47eb6c2c0';
  const scene = { ...newShot('Test', '', id), start: 1.5, clipEnd: 2.5, clipVolume: 0.5 };
  c.shots = [scene];
  assert.equal(clipTime(scene, 6, 3.25), 1.75);
  assert.equal(clipTime(scene, 6, 0), 1.5);
  assert.equal(clipRange(scene, 1).end, 1);
  assert.ok(assetUsesValid(c, [{ id, mime: 'video/webm' }]));
  assert.ok(!assetUsesValid(c, [{ id, mime: 'image/png' }]));
  const changed = applyVariant(c, {
    key: 'Other',
    headline: 'Other',
    body: '',
    cta: 'Learn more',
    locale: '',
    media: 'house',
  });
  assert.equal(changed.shots[0].clipVolume, undefined);
  assert.equal(changed.shots[0].clipEnd, undefined);
  assert.equal(changed.shots[0].start, 0);
});

test('only the three published guide names and their earlier links map to PDF files', () => {
  for (const guide of guides) {
    assert.equal(guideFile(guide.filename), guide.filename);
    assert.equal(guideFile(guide.filename.replace('Verio_', 'Mustangmation_')), guide.filename);
  }
  assert.equal(guideFile('unlisted.pdf'), undefined);
});
