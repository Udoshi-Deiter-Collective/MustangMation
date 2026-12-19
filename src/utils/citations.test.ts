import test from 'node:test';
import assert from 'node:assert/strict';
import type { ResearchStat } from '../types/pipeline';
import {
  addCitation,
  applyCitationEdit,
  citationHref,
  citationRowKeys,
  citationMeta,
  originBadgeText,
  patchStatCitations,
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

test('applyCitationEdit replaces by identity, not position, after the list shifts', () => {
  const a = { ...good, url: 'https://a.org/', origin: 'grounding' as const };
  const b = { ...good, url: 'https://b.org/', origin: 'grounding' as const };
  const c = { ...good, url: 'https://c.org/', origin: 'grounding' as const };
  const replacement = { ...good, url: 'https://new.org/', origin: 'editor' as const, addedByLabel: 'Ana' };
  // Form opened on b (position 1), then a (position 0) was removed: b is now at position 0.
  const removed = applyCitationEdit([a, b, c], { kind: 'remove', target: a });
  assert.ok(removed.ok);
  const saved = applyCitationEdit(removed.citations, { kind: 'replace', target: b, citation: replacement });
  assert.ok(saved.ok);
  assert.deepEqual(saved.citations.map((x) => x.url), ['https://new.org/', 'https://c.org/']);
});

test('applyCitationEdit refuses to replace or remove a source that is gone', () => {
  const a = { ...good, origin: 'grounding' as const };
  const r = applyCitationEdit([], { kind: 'replace', target: a, citation: { ...a, origin: 'editor' } });
  assert.deepEqual(r, { ok: false, error: 'That source no longer exists.' });
  assert.equal(applyCitationEdit([], { kind: 'remove', target: a }).ok, false);
});

test('applyCitationEdit refuses an 11th source and never mutates', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ ...good, url: `https://x.org/${i}`, origin: 'editor' as const }));
  const r = applyCitationEdit(list, { kind: 'add', citation: { ...good, url: 'https://y.org/', origin: 'editor' } });
  assert.equal(r.ok, false);
  assert.equal(list.length, 10);
});

test('applyCitationEdit rejects a URL already listed on the same stat (UI-SPEC copy)', () => {
  const a = { ...good, url: 'https://a.org/', origin: 'grounding' as const };
  const b = { ...good, url: 'https://b.org/', origin: 'editor' as const };
  const dupAdd = applyCitationEdit([a, b], { kind: 'add', citation: { ...b, title: 'Other' } });
  assert.deepEqual(dupAdd, { ok: false, error: 'That source is already listed.', field: 'url' });
  const dupReplace = applyCitationEdit([a, b], { kind: 'replace', target: a, citation: { ...a, url: 'https://b.org/', origin: 'editor' } });
  assert.equal(dupReplace.ok, false);
  // Replacing a source with its own URL (e.g. fixing the title) is not a duplicate.
  const sameUrl = applyCitationEdit([a, b], { kind: 'replace', target: a, citation: { ...a, title: 'Fixed', origin: 'editor' } });
  assert.ok(sameUrl.ok);
});

test('citationRowKeys are unique even when a URL repeats', () => {
  const keys = citationRowKeys([
    { ...good, origin: 'grounding' },
    { ...good, origin: 'editor' },
    { ...good, url: 'https://other.org/', origin: 'editor' },
  ]);
  assert.equal(new Set(keys).size, 3);
});

test('patchStatCitations merges onto the latest stats and keeps concurrent changes', () => {
  const latest: ResearchStat[] = [
    { value: '1', label: 'a', citations: [{ ...good, url: 'https://synced.org/', origin: 'editor', addedByLabel: 'Bo' }] },
    { value: '2', label: 'b', citations: [{ ...good, origin: 'grounding' }] },
    { value: '3', label: 'added by a sync' },
  ];
  const r = patchStatCitations(latest, 1, { value: '2', label: 'b' }, {
    kind: 'add', citation: { ...good, url: 'https://mine.org/', origin: 'editor', addedByLabel: 'Ana' },
  });
  assert.ok(r.ok);
  assert.equal(r.stats.length, 3);
  assert.equal(r.stats[0].citations?.[0].url, 'https://synced.org/');
  assert.deepEqual(r.stats[1].citations?.map((c) => c.url), ['https://example.org/a', 'https://mine.org/']);
  assert.equal(latest[1].citations?.length, 1);
});

test('patchStatCitations refuses when the stat at that index changed', () => {
  const latest: ResearchStat[] = [{ value: '9', label: 'regenerated' }];
  const r = patchStatCitations(latest, 0, { value: '1', label: 'a' }, {
    kind: 'add', citation: { ...good, origin: 'editor' },
  });
  assert.equal(r.ok, false);
  assert.equal(patchStatCitations([], 0, { value: '1', label: 'a' }, { kind: 'add', citation: { ...good, origin: 'editor' } }).ok, false);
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
