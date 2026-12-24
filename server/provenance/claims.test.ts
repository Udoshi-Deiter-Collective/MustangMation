import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClaimFlag, ProductionRun } from '../../src/types/pipeline';
import { claimFlagKey } from '../../src/utils/claimLint';
import { createSeedWorkspace } from '../storage';
import { claimWarnings, claimsDecisionHolds, claimsWarningsRevision, coveredWarnings } from './claims';

const seedRun = (): ProductionRun => structuredClone(createSeedWorkspace().runs[13]) as ProductionRun;

function flagOn(scene: number, quote: string): ClaimFlag {
  const location = { kind: 'scene' as const, ref: `scene:${scene}:voiceover` };
  return { key: claimFlagKey('critic', location, quote), source: 'critic', location, quote, issue: 'Too certain.' };
}

function withFlags(run: ProductionRun, claimFlags: ClaimFlag[]): ProductionRun {
  return { ...run, stage3: { ...run.stage3!, claimFlags } };
}

function withNarration(run: ProductionRun, scene: number, voiceover: string): ProductionRun {
  return { ...run, stage3: { ...run.stage3!, scenes: run.stage3!.scenes.map((s) => (s.sceneNumber === scene ? { ...s, voiceover } : s)) } };
}

test('only warnings whose quote is still in the text are listed', () => {
  const run = withNarration(seedRun(), 1, 'You will always win.');
  const flagged = withFlags(run, [flagOn(1, 'always win'), flagOn(1, 'guaranteed')]);
  const warnings = claimWarnings(flagged);
  assert.deepEqual(warnings.map((w) => w.quote), ['always win']);
  assert.equal(warnings[0].locationLabel, 'Scene 1 narration');
  assert.equal(claimsWarningsRevision(withFlags(run, [])), null);
});

test('a decision holds until flagged text changes or a new warning appears', () => {
  const base = withNarration(withNarration(seedRun(), 1, 'You will always win.'), 2, 'It never fails.');
  const one = withFlags(base, [flagOn(1, 'always win')]);
  const covered = coveredWarnings(one);
  assert.equal(claimsDecisionHolds(one, { warnings: covered }), true);
  assert.equal(claimsDecisionHolds(withNarration(one, 2, 'Something else.'), { warnings: covered }), true, 'unflagged text does not matter');
  assert.equal(claimsDecisionHolds(withNarration(one, 1, 'You will always win big.'), { warnings: covered }), false, 'flagged text changed');
  assert.equal(claimsDecisionHolds(withFlags(base, [flagOn(1, 'always win'), flagOn(2, 'never fails')]), { warnings: covered }), false, 'new warning');
});

test('a decision that names no warnings, such as an old claims sign-off, does not hold', () => {
  const run = withFlags(withNarration(seedRun(), 1, 'You will always win.'), [flagOn(1, 'always win')]);
  assert.equal(claimsDecisionHolds(run, {}), false);
  assert.equal(claimsDecisionHolds(run, { warnings: 'x' }), false);
});
