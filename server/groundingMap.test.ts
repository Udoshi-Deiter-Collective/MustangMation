import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractGrounding, mapAnnotationsToStats, statByteRanges } from './groundingMap';

const fixture: unknown = JSON.parse(
  readFileSync(new URL('./testSupport/fixtures/grounding/interaction-json.json', import.meta.url), 'utf8'),
);

test('extractGrounding reads both index spellings and keeps byte offsets', () => {
  const { rawText, annotations } = extractGrounding(fixture);
  assert.equal(annotations.length, 4);
  assert.ok(Buffer.byteLength(rawText) > rawText.length, 'fixture has multibyte characters');
  assert.equal(annotations[1].title, 'SkyWatch'); // the camelCase one
  assert.equal(Buffer.from(rawText).subarray(annotations[0].start, annotations[0].end).toString(), 'Cloud height in meters');
  assert.equal(annotations[3].title, 'vertexaisearch.cloud.google.com'); // empty title -> hostname
});

test('extractGrounding drops invalid annotations and handles missing output', () => {
  assert.deepEqual(extractGrounding({ steps: [{ type: 'google_search_call' }] }), { rawText: '', annotations: [] });
  assert.deepEqual(extractGrounding(null), { rawText: '', annotations: [] });
  const out = extractGrounding({
    steps: [{ type: 'model_output', content: [{ type: 'text', text: 'hello', annotations: [
      { type: 'url_citation', title: 'no url', start_index: 0, end_index: 2 },
      { type: 'url_citation', url: 'https://a.example', start_index: 'x', end_index: 2 },
      { type: 'url_citation', url: 'https://b.example', start_index: 1, end_index: 999 },
    ] }] }],
  });
  assert.equal(out.annotations.length, 1);
  assert.deepEqual([out.annotations[0].start, out.annotations[0].end], [1, 5]);
});

test('extractGrounding shifts offsets across text blocks by preceding bytes', () => {
  const out = extractGrounding({
    steps: [{ type: 'model_output', content: [
      { type: 'text', text: '€€' },
      { type: 'text', text: 'abc', annotations: [{ type: 'url_citation', url: 'https://a.example', start_index: 0, end_index: 3 }] },
    ] }],
  });
  assert.deepEqual([out.annotations[0].start, out.annotations[0].end], [6, 9]);
});

test('statByteRanges is string/brace/multibyte aware', () => {
  const { rawText } = extractGrounding(fixture);
  const ranges = statByteRanges(rawText);
  assert.equal(ranges.length, 3);
  const buf = Buffer.from(rawText);
  for (const [s, e] of ranges) {
    const parsed: unknown = JSON.parse(buf.subarray(s, e).toString());
    assert.equal(typeof (parsed as { value: unknown }).value, 'string');
  }
  assert.deepEqual(statByteRanges('{"a":1}'), []);
  assert.deepEqual(statByteRanges('not json'), []);
  assert.deepEqual(statByteRanges('{"researchStats":[{"value":"a'), []);
  assert.deepEqual(statByteRanges('{"x":"\\"researchStats\\"","researchStats":[{"v":"}\\"]"}, {"v":2}]}').length, 2);
});

test('mapAnnotationsToStats attributes citations to overlapping stats only', () => {
  const { rawText, annotations } = extractGrounding(fixture);
  const { perStat, sources } = mapAnnotationsToStats(rawText, annotations);
  assert.deepEqual(perStat.map((p) => p.length), [2, 0, 1]);
  assert.equal(sources.length, 4); // includes the payoff citation
});

test('duplicate urls within a stat collapse and sources are capped at 40', () => {
  const rawText = '{"researchStats":[{"value":"a","label":"b"}]}';
  const [[s, e]] = statByteRanges(rawText);
  const dupes = [
    { url: 'https://a.example', title: 'A', start: s, end: e },
    { url: 'https://a.example', title: 'A2', start: s, end: e },
  ];
  assert.equal(mapAnnotationsToStats(rawText, dupes).perStat[0].length, 1);
  const many = Array.from({ length: 60 }, (_, i) => ({ url: `https://s${i}.example`, title: `S${i}`, start: 0, end: 1 }));
  assert.equal(mapAnnotationsToStats(rawText, many).sources.length, 40);
});
