import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../../src/data/sampleRun';
import type { ClaimFlag, ProductionRun } from '../../src/types/pipeline';
import { claimFlagKey } from '../../src/utils/claimLint';
import { claimParts, claimsApprovalCurrent, claimsHaveContent, claimsRevision, evaluateClaims } from './claims';

const HEX = /^[a-f0-9]{64}$/;
const sample = (): ProductionRun => structuredClone(SAMPLE_RUN_TOPIC_13);
function edit(fn: (run: ProductionRun) => void): ProductionRun {
  const run = sample();
  fn(run);
  return run;
}
const base = claimsRevision(sample());

test('claimsRevision is stable hex and independent of key order', () => {
  assert.match(base, HEX);
  assert.equal(claimsRevision(sample()), base);
  const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(sample()).reverse()))) as ProductionRun;
  assert.equal(claimsRevision(reordered), base);
});

const MUST_CHANGE: [string, (r: ProductionRun) => void][] = [
  ['stat value', (r) => { r.stage2!.researchStats[0].value = '99%'; }],
  ['stat citation added', (r) => {
    r.stage2!.researchStats[0].citations = [{ url: 'https://example.com/a', title: 'A', date: '2026-01-01', dateKind: 'published', origin: 'editor' }];
  }],
  ['citation title', (r) => {
    r.stage2!.researchStats[0].citations = [{ url: 'https://example.com/a', title: 'B', date: '2026-01-01', dateKind: 'published', origin: 'editor' }];
  }],
  ['payoff', (r) => { r.stage2!.payoffStatement += ' more'; }],
  ['beat voiceover', (r) => { r.stage2!.beats[0].voiceover += ' more'; }],
  ['scene voiceover', (r) => { r.stage3!.scenes[0].voiceover += ' more'; }],
  ['kineticText', (r) => { r.stage3!.scenes[0].kineticText += ' more'; }],
  ['graphicLabels', (r) => { r.stage3!.scenes[0].graphicLabels = { label: 'Changed' }; }],
  ['youtube description', (r) => { r.stage5!.package.youtubeShorts.description += ' more'; }],
  // WR-02: the YouTube publisher appends "Related: <link>" to the posted description, so it is published copy.
  ['relatedVideoLink', (r) => { r.stage5!.package.youtubeShorts.relatedVideoLink = 'other'; }],
];
for (const [name, fn] of MUST_CHANGE) {
  test(`claims revision changes when ${name} changes`, () => {
    assert.notEqual(claimsRevision(edit(fn)), base);
  });
}

const MUST_NOT_CHANGE: [string, (r: ProductionRun) => void][] = [
  ['visualAction', (r) => { r.stage3!.scenes[0].visualAction += ' x'; }],
  ['assetPrompt', (r) => { r.stage3!.scenes[0].assetPrompt += ' x'; }],
  ['timing', (r) => { r.stage3!.scenes[0].startSec += 1; r.stage3!.scenes[0].endSec += 1; }],
  ['highlightWords', (r) => { r.stage3!.scenes[0].highlightWords = ['zzz']; }],
  ['coverFrameSpec', (r) => { r.stage5!.package.instagramReels.coverFrameSpec = 'other'; }],
  ['fastTrackSlotDay', (r) => { r.stage5!.package.facebookReels.fastTrackSlotDay += 1; }],
  ['generatedAt', (r) => { r.stage2!.generatedAt = 'later'; r.stage3!.generatedAt = 'later'; r.stage5!.generatedAt = 'later'; }],
  ['criticFlags', (r) => { r.stage3!.criticFlags = []; }],
];
for (const [name, fn] of MUST_NOT_CHANGE) {
  test(`claims revision does not change for ${name}`, () => {
    assert.equal(claimsRevision(edit(fn)), base);
  });
}

test('citation origin and addedByLabel do not change the revision', () => {
  const cite = (origin: 'grounding' | 'editor', label?: string) => edit((r) => {
    r.stage2!.researchStats[0].citations = [{ url: 'https://example.com/a', title: 'A', date: '2026-01-01', dateKind: 'published', origin, addedByLabel: label }];
  });
  assert.equal(claimsRevision(cite('editor', 'Ana')), claimsRevision(cite('grounding')));
});

test('postedPackage replaces the stored package', () => {
  const run = sample();
  const posted = structuredClone(run.stage5!.package);
  posted.tiktok.caption = 'A different caption';
  const replaced = edit((r) => { r.stage5!.package = posted; });
  assert.equal(claimsRevision(run, { postedPackage: posted }), claimsRevision(replaced));
  assert.notEqual(claimsRevision(run, { postedPackage: posted }), base);
});

test('claimParts isolates which part changed', () => {
  const before = claimParts(sample());
  const script = claimParts(edit((r) => { r.stage3!.scenes[0].voiceover += ' more'; }));
  assert.notEqual(script.script, before.script);
  assert.equal(script.labels, before.labels);
  assert.equal(script.research, before.research);
  assert.equal(script.package, before.package);
  const labels = claimParts(edit((r) => { r.stage3!.scenes[0].kineticText += ' more'; }));
  assert.notEqual(labels.labels, before.labels);
  assert.equal(labels.script, before.script);
});

test('claimsHaveContent', () => {
  assert.equal(claimsHaveContent({ topicId: 1, format: 'rapid-30s', updatedAt: 'x' }), false);
  assert.equal(claimsHaveContent(sample()), true);
  const onlyPackage = edit((r) => { delete r.stage2; });
  assert.equal(claimsHaveContent(onlyPackage), true);
  assert.equal(evaluateClaims({ topicId: 1, format: 'rapid-30s', updatedAt: 'x' }).revision, null);
});

test('evaluateClaims: lint flag open, then acknowledged with its reason', () => {
  const open = evaluateClaims(sample());
  const flag = open.flags.find((f) => f.location.ref === 'sendTrigger');
  assert.ok(flag);
  assert.equal(flag.state, 'open');
  assert.equal(open.openFlagCount, 1);
  const run = edit((r) => { r.claimAcknowledgements = { [flag.key]: {
    reason: 'Common phrasing for a share prompt.', quote: flag.quote, locationLabel: flag.locationLabel, byUserId: 'u1', byLabel: 'Ana', at: '2026-12-18T00:00:00Z',
  } }; });
  const ack = evaluateClaims(run).flags.find((f) => f.key === flag.key);
  assert.equal(ack?.state, 'acknowledged');
  assert.equal(ack?.acknowledgement?.reason, 'Common phrasing for a share prompt.');
  assert.equal(ack?.acknowledgement?.byLabel, 'Ana');
  assert.equal(evaluateClaims(run).openFlagCount, 0);
});

test('evaluateClaims: model flags are fixed when their quote or location is gone', () => {
  const stale = (ref: string, quote: string): ClaimFlag => {
    const location = { kind: 'script' as const, ref };
    return { key: claimFlagKey('critic', location, quote), source: 'critic', location, quote, issue: 'Unsupported.' };
  };
  const present = stale('payoff', sample().stage2!.payoffStatement.split(' ')[0]);
  const gone = stale('payoff', 'text that is not there');
  const noLocation = stale('bullet:99', 'anything');
  const run = edit((r) => { r.stage3!.claimFlags = [present, gone, noLocation]; });
  const byKey = new Map(evaluateClaims(run).flags.map((f) => [f.key, f.state]));
  assert.equal(byKey.get(present.key), 'open');
  assert.equal(byKey.get(gone.key), 'fixed');
  assert.equal(byKey.get(noLocation.key), 'fixed');
});

test('evaluateClaims: duplicates collapse and the model flag wins', () => {
  const lint = evaluateClaims(sample()).flags[0];
  const model: ClaimFlag = { key: lint.key, source: 'critic', location: lint.location, quote: lint.quote, issue: 'Model explanation.' };
  const run = edit((r) => { r.stage3!.claimFlags = [model]; });
  const flags = evaluateClaims(run).flags.filter((f) => f.key === lint.key);
  assert.equal(flags.length, 1);
  assert.equal(flags[0].issue, 'Model explanation.');
});

test('evaluateClaims: stats with no citations are unsourced and the run is not mutated', () => {
  const run = sample();
  const frozen = JSON.stringify(run);
  const result = evaluateClaims(run);
  assert.equal(result.unsourcedCount, run.stage2!.researchStats.length);
  assert.ok(result.stats.every((s) => s.unsourced));
  assert.equal(JSON.stringify(run), frozen);
});

// WR-03: flags are not in the revision, so "current" also needs no open flag and every acknowledgement in the record.
test('claimsApprovalCurrent needs a matching revision, no open flag and every acknowledgement recorded (WR-03, D-08)', () => {
  const run = sample();
  run.stage2!.sendTriggerLine = run.stage2!.sendTriggerLine.replace(/always/gi, 'often');
  const clean = evaluateClaims(run);
  assert.equal(clean.openFlagCount, 0);
  assert.equal(claimsApprovalCurrent(clean, null), false);
  assert.equal(claimsApprovalCurrent(clean, { revision: 'other', details: {} }), false);
  assert.equal(claimsApprovalCurrent(clean, { revision: clean.revision!, details: {} }), true);

  const scene = run.stage3!.scenes[0];
  const quote = scene.voiceover.trim().split(/\s+/).slice(0, 3).join(' ');
  const location = { kind: 'scene' as const, ref: `scene:${scene.sceneNumber}:voiceover` };
  const key = claimFlagKey('critic', location, quote);
  run.stage3!.claimFlags = [{ key, source: 'critic', location, quote, issue: 'x' }];
  const flagged = evaluateClaims(run);
  assert.equal(flagged.revision, clean.revision);
  assert.equal(claimsApprovalCurrent(flagged, { revision: clean.revision!, details: {} }), false, 'open flag');

  run.claimAcknowledgements = { [key]: { reason: 'Rounded figure, stated as such.', quote, locationLabel: 'x', byUserId: 'u', byLabel: 'Ana', at: '2026-12-18T00:00:00Z' } };
  const acked = evaluateClaims(run);
  assert.equal(acked.openFlagCount, 0);
  assert.equal(claimsApprovalCurrent(acked, { revision: clean.revision!, details: { acknowledgements: [] } }), false, 'ack not in the record');
  assert.equal(claimsApprovalCurrent(acked, { revision: clean.revision!, details: { acknowledgements: [{ key }] } }), true);
});
