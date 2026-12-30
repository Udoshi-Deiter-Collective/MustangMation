import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countWords,
  estimateScriptMetrics,
  evaluateMonetizationReadiness,
  evaluateQAGate,
  findBannedTerms,
} from './qaValidator';
import { DEFAULT_BAN_LIST, SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import type { ProductionRun } from '../types/pipeline';

test('countWords handles extra whitespace cleanly', () => {
  assert.equal(countWords('  Simple: the store   pays them. '), 5);
  assert.equal(countWords(''), 0);
});

test('estimateScriptMetrics computes Topic 13 duration and word count accurately', () => {
  const metrics = estimateScriptMetrics(SAMPLE_RUN_TOPIC_13.stage2!.beats, 165);
  assert.equal(metrics.timelineDurationSec, 30);
  assert.ok(metrics.totalWords >= 70 && metrics.totalWords <= 90);
});

test('findBannedTerms detects negative-prompt violations case-insensitively', () => {
  const hits = findBannedTerms(
    ['Hey guys, welcome back! Smash that button!'],
    DEFAULT_BAN_LIST,
  );
  assert.deepEqual(hits, ['hey guys', 'welcome back', 'smash that button']);
});

test('evaluateQAGate passes complete Topic 13 sample run', () => {
  const result = evaluateQAGate(SAMPLE_RUN_TOPIC_13, DEFAULT_BAN_LIST);
  assert.equal(result.hardFailedCount, 0);
  assert.equal(result.readyToPublish, true);
});

test('evaluateQAGate fails 62-68s master when duration is exactly 60.0s or shot count < 13', () => {
  const badRun: ProductionRun = {
    ...SAMPLE_RUN_TOPIC_13,
    format: 'crosspost-65s',
    stage4: {
      ...SAMPLE_RUN_TOPIC_13.stage4!,
      manifest: {
        ...SAMPLE_RUN_TOPIC_13.stage4!.manifest,
        duration_sec: 60.0,
      },
    },
  };
  const result = evaluateQAGate(badRun, DEFAULT_BAN_LIST);
  assert.equal(result.readyToPublish, false);
  const durationCheck = result.checks.find((c) => c.id === 'qa-duration');
  const shotCheck = result.checks.find((c) => c.id === 'qa-shots');
  assert.equal(durationCheck?.passed, false);
  assert.equal(shotCheck?.passed, false);
});

test('evaluateMonetizationReadiness checks TikTok CRP, YouTube Feb 2027 10M cliff, and FB Fast Track', () => {
  const res = evaluateMonetizationReadiness({
    tiktokFollowers: 12000,
    tiktokViews30d: 150000,
    tiktokPersonalAccount: true,
    youtubeShortsViews90d: 6000000,
    youtubeTermsAccepted: false,
    igAccountStatusChecked: '2026-12-01',
    fbReelsPosted30d: 15,
    fbDistinctDays30d: 10,
  });
  assert.equal(res.tiktokEligible, true);
  assert.equal(res.ytCliffReady, false);
  assert.equal(res.ytGap, 4000000);
  assert.equal(res.fbFastTrackEligible, true);
});

test('only an actual early campaign panel can satisfy the visual check without a number or proof flag',()=>{
  const run:ProductionRun=structuredClone(SAMPLE_RUN_TOPIC_13);
  for (const beat of run.stage2!.beats) {
    beat.voiceover='A weekend away.';
    beat.isProofShot=false;
    beat.onScreenHeadline='';
  }
  for (const s of run.stage3!.scenes) {
    s.voiceover='A weekend away.';
    s.kineticText='Maré';
    delete s.panel;
    s.pictorial=true;
  }
  const check=()=>evaluateQAGate(run,[]).checks.find(c=>c.id==='qa-proof-5s')!;
  run.videoStyle={id:'campaign-artwork',name:'Art',prompt:'Campaign'};
  assert.equal(check().passed,false);
  run.stage3!.scenes.at(-1)!.panel={id:'late',model:'upload',elapsedMs:0};
  assert.equal(check().passed,false);
  run.stage3!.scenes[0].panel={id:'coast',model:'upload',elapsedMs:0};
  assert.equal(check().passed,true);
  assert.match(check().requirement,/Check the offer/);
  delete run.videoStyle;
  assert.equal(check().passed,false);
});
