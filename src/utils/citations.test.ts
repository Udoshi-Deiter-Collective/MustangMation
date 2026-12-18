import test from 'node:test';
import assert from 'node:assert/strict';
import type { ResearchStat } from '../types/pipeline';
import {
  addCitation,
  citationHref,
  citationMeta,
  originBadgeText,
  removeCitation,
  replaceCitation,
  sourcedSummary,
  validateCitationInput,
} from './citations';

const good = { url: 'https://example.org/a', title: 'Example', date: '2026-12-18', dateKind: 'accessed' as const };
const stats = (): ResearchStat[] => [
  { value: '1', label: 'a' },
  { value: '2', label: 'b', citations: [{ ...good, origin: 'grounding' }] },
];

test('validates input with UI-SPEC copy', () => {
  assert.deepEqual(validateCitationInput(good), {});
  assert.equal(validateCitationInput({ ...good, url: 'ftp://x' }).url, 'Enter a link that starts with http:// or https://.');
  assert.equal(
    validateCitationInput({ ...good, url: `https://x.org/${'a'.repeat(2000)}` }).url,
    'That link is too long. Use a shorter address (2,000 characters max).',
  );
  assert.equal(validateCitationInput({ ...good, title: '  ' }).title, 'Enter the publisher or page title.');
  assert.equal(validateCitationInput({ ...good, date: '' }).date, 'Pick a date.');
});

test('addCitation attributes to editor and is immutable', () => {
  const s = stats();
  const r = addCitation(s, 1, good, { byLabel: 'Ana' });
  assert.equal(r.error, undefined);
  assert.equal(r.stats[1].citations?.length, 2);
  assert.equal(r.stats[1].citations?.[1].origin, 'editor');
  assert.equal(r.stats[1].citations?.[1].addedByLabel, 'Ana');
  assert.equal(s[1].citations?.length, 1);
});

test('addCitation refuses an 11th citation', () => {
  let s: ResearchStat[] = [{ value: '1', label: 'a' }];
  for (let i = 0; i < 10; i++) s = addCitation(s, 0, good, { byLabel: 'Ana' }).stats;
  const r = addCitation(s, 0, good, { byLabel: 'Ana' });
  assert.ok(r.error);
  assert.equal(r.stats, s);
});

test('replaceCitation turns grounding sources into editor sources', () => {
  const r = replaceCitation(stats(), 1, 0, { ...good, title: 'New' }, { byLabel: 'Ana' });
  assert.equal(r.stats[1].citations?.[0].origin, 'editor');
  assert.equal(r.stats[1].citations?.[0].title, 'New');
});

test('removeCitation leaves an empty list', () => {
  assert.deepEqual(removeCitation(stats(), 1, 0)[1].citations, []);
});

test('sourcedSummary', () => {
  assert.deepEqual(sourcedSummary(stats()), { text: '1 of 2 stats have sources.', tone: 'warning' });
  assert.equal(sourcedSummary([stats()[1]]).tone, 'success');
});

test('citationHref only allows http(s)', () => {
  assert.equal(citationHref('https://x.org/a'), 'https://x.org/a');
  assert.equal(citationHref('javascript:alert(1)'), null);
  assert.equal(citationHref('//x.org'), null);
});

test('citationMeta and origin badge', () => {
  assert.equal(citationMeta({ ...good, origin: 'editor' }), 'example.org · Accessed Dec 18, 2026');
  assert.equal(citationMeta({ ...good, origin: 'editor', dateKind: 'published' }), 'example.org · Published Dec 18, 2026');
  assert.equal(originBadgeText({ ...good, origin: 'grounding' }), 'Search result');
  assert.equal(originBadgeText({ ...good, origin: 'editor', addedByLabel: 'Ana' }), 'Added by Ana');
  assert.equal(originBadgeText({ ...good, origin: 'editor' }), 'Added by an editor');
});
