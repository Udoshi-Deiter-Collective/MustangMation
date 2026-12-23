import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTENT_PILLARS, createInitialTopics } from '../data/topics';
import {
  DEFAULT_BAN_LIST,
  INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from '../data/sampleRun';
import type { PlatformTelemetryRow, ProductionRun } from '../types/pipeline';
import {
  buildCatalogueCsv,
  buildCatalogueSummary,
  buildFormatComparison,
  buildPillarPerformance,
  formatCompactNumber,
  formatCurrencyRange,
} from './catalogueMetrics';
import { buildStage4ForExternalUpload, canRecordPublication } from './productionRun';
import { emptyTelemetry, mergeCollected } from './telemetryRows';
import { parseWorkspacePayload } from './workspaceSchema';

test('buildCatalogueSummary aggregates Topic 013 sample run across all four platforms', () => {
  const topics = createInitialTopics();
  const summary = buildCatalogueSummary({
    topics,
    pillars: CONTENT_PILLARS,
    runs: { 13: SAMPLE_RUN_TOPIC_13 },
    monetization: INITIAL_MONETIZATION_PROFILE,
    banList: DEFAULT_BAN_LIST,
  });

  assert.equal(summary.totalGenerated, 1);
  assert.equal(summary.publishedCount, 1);
  assert.equal(summary.totalViews48h, 84200 + 51600 + 38900 + 22400);
  assert.equal(summary.hasSimulatedTelemetry, true);
  assert.equal(summary.platformAggregates.length, 4);

  // Rapid 30s sample does not qualify for TikTok CRP (>60s required) and YT is below 10M cliff
  assert.equal(summary.estRevenueLow, 0);
  assert.equal(summary.estRevenueHigh, 0);
  const tiktok = summary.entries[0].platforms.find((p) => p.platform === 'TikTok');
  assert.equal(tiktok?.monetizationEligible, false);
  assert.equal(tiktok?.monetizationLabel, 'Length < 60s');
});

test('buildCatalogueSummary estimates TikTok CRP and YT Shorts revenue when gates and >60s length pass', () => {
  const topics = createInitialTopics();
  const longRun: ProductionRun = {
    ...SAMPLE_RUN_TOPIC_13,
    topicId: 1,
    format: 'crosspost-65s',
    stage4: {
      ...SAMPLE_RUN_TOPIC_13.stage4!,
      youtubeUnlistedVerified: true,
      manifest: {
        ...SAMPLE_RUN_TOPIC_13.stage4!.manifest,
        duration_sec: 65.0,
        claim_free_audio: true,
        youtube_unlisted_verified: true,
      },
    },
    stage5: {
      ...SAMPLE_RUN_TOPIC_13.stage5!,
      telemetry: [
        {
          platform: 'TikTok',
          views48h: 100000,
          holdRate3sPct: 75,
          passRate5sPct: 50,
          avgViewedPct: 90,
          saves: 2000,
          shares: 1000,
          likes: 5000,
          topCommentTheme: 'Great breakdown',
          simulated: false,
        },
        {
          platform: 'YT Shorts',
          views48h: 100000,
          holdRate3sPct: 80,
          passRate5sPct: 60,
          avgViewedPct: 102,
          saves: null,
          shares: 500,
          likes: 3000,
          topCommentTheme: 'Subscribed',
          simulated: false,
        },
      ],
    },
  };

  const summary = buildCatalogueSummary({
    topics,
    pillars: CONTENT_PILLARS,
    runs: { 1: longRun },
    monetization: {
      tiktokFollowers: 25000,
      tiktokViews30d: 350000,
      tiktokPersonalAccount: true,
      youtubeShortsViews90d: 12_500_000,
      youtubeTermsAccepted: true,
      igAccountStatusChecked: '2026-12-15',
      fbReelsPosted30d: 18,
      fbDistinctDays30d: 12,
    },
    banList: DEFAULT_BAN_LIST,
  });

  // TikTok: 50,000 qualified views -> $20.00 - $100.00; YT Shorts: 100,000 views -> $1.00 - $33.00
  assert.equal(summary.estRevenueLow, 21.0);
  assert.equal(summary.estRevenueHigh, 133.0);
  assert.equal(summary.activeMonetizationGates, 4);
  assert.equal(summary.hasSimulatedTelemetry, false);
});

test('format helpers and CSV export handle edge cases and formula neutralization', () => {
  assert.equal(formatCompactNumber(1_250_000), '1.25M');
  assert.equal(formatCompactNumber(84_200), '84.2K');
  assert.equal(formatCurrencyRange(0, 0), '$0.00');
  assert.equal(formatCurrencyRange(21, 133), '$21.00–$133.00');

  const topics = createInitialTopics().map((t) =>
    t.id === 13 ? { ...t, title: '=HYPERLINK("bad"), Test' } : t,
  );
  const summary = buildCatalogueSummary({
    topics,
    pillars: CONTENT_PILLARS,
    runs: { 13: SAMPLE_RUN_TOPIC_13 },
    monetization: INITIAL_MONETIZATION_PROFILE,
    banList: DEFAULT_BAN_LIST,
  });

  const csv = buildCatalogueCsv(summary.entries);
  assert.ok(csv.includes('"\'=HYPERLINK(""bad""), Test"'));
});

test('buildPillarPerformance and buildFormatComparison roll up multi-episode runs accurately', () => {
  const topics = createInitialTopics();
  const secondRun: ProductionRun = {
    ...SAMPLE_RUN_TOPIC_13,
    topicId: 1, // Pillar 01
    format: 'crosspost-65s',
    stage4: {
      ...SAMPLE_RUN_TOPIC_13.stage4!,
      youtubeUnlistedVerified: true,
      manifest: { ...SAMPLE_RUN_TOPIC_13.stage4!.manifest, duration_sec: 64.5 },
    },
    stage5: {
      ...SAMPLE_RUN_TOPIC_13.stage5!,
      telemetry: [
        {
          platform: 'TikTok',
          views48h: 120000,
          holdRate3sPct: 82,
          passRate5sPct: 62,
          avgViewedPct: 98,
          saves: 5000,
          shares: 3600,
          likes: 9000,
          topCommentTheme: 'Great Rule of 72 visual',
          simulated: false,
        },
      ],
    },
  };

  const summary = buildCatalogueSummary({
    topics,
    pillars: CONTENT_PILLARS,
    runs: { 1: secondRun, 13: SAMPLE_RUN_TOPIC_13 },
    monetization: INITIAL_MONETIZATION_PROFILE,
    banList: DEFAULT_BAN_LIST,
  });

  const pillars = buildPillarPerformance(summary.entries);
  assert.equal(pillars.length, 2);
  assert.equal(pillars[0].pillarCode, '02'); // Topic 13 has 197.1K > 120K
  assert.equal(pillars[1].pillarCode, '01');
  assert.equal(pillars[1].sharesPer1k, 30.0);

  const formats = buildFormatComparison(summary.entries);
  assert.equal(formats.length, 2);
  assert.equal(formats[0].format, 'crosspost-65s');
  assert.equal(formats[0].episodeCount, 1);
  assert.equal(formats[0].avgHold3sPct, 82);
  assert.equal(formats[1].format, 'rapid-30s');
  assert.equal(formats[1].episodeCount, 1);
  assert.equal(formats[1].totalViews48h, 197100);
});

test('external standalone uploads integrate with catalogue summary, CSV, publication gate, and workspace schema', () => {
  const topics = [
    {
      id: 145,
      topicCode: '145',
      pillarId: 2,
      title: 'External CapCut Explainer',
      learningPearl: 'Produced outside MustangMation.',
      status: 'producing' as const,
      priority: 145,
    },
    ...createInitialTopics(),
  ];

  const externalRender = {
    filename: 'VID_145_external_abcd1234.mp4',
    downloadUrl: '/api/media/download/145/VID_145_external_abcd1234.mp4',
    narration: 'external-upload' as const,
    source: 'external-upload' as const,
    originalFilename: 'capcut-final.mp4',
    externalSourceTool: 'CapCut',
    uploadedAt: '2026-12-16T18:30:00Z',
    report: {
      filename: 'VID_145_external_abcd1234.mp4',
      sizeBytes: 42_000_000,
      durationSec: 64.2,
      width: 1080,
      height: 1920,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      videoBitrateMbps: 6.1,
      maxSilenceSec: 0.18,
      qaChecks: [],
      qaSchema: 'measured-1' as const,
      passedAllHardChecks: true,
    },
  };

  const stage4 = buildStage4ForExternalUpload('145', externalRender);
  const externalRun: ProductionRun = {
    topicId: 145,
    format: 'crosspost-65s',
    origin: 'external',
    externalSourceTool: 'CapCut',
    updatedAt: '2026-12-16T18:30:00Z',
    stage4,
  };

  // Blocked until YouTube unlisted verification checkbox is checked
  assert.equal(canRecordPublication(externalRun, DEFAULT_BAN_LIST, { claimsState: 'approved' }), false);
  const verifiedRun: ProductionRun = {
    ...externalRun,
    stage4: { ...stage4, youtubeUnlistedVerified: true },
  };
  assert.equal(canRecordPublication(verifiedRun, DEFAULT_BAN_LIST, { claimsState: 'approved' }), true)
  assert.equal(canRecordPublication(verifiedRun, DEFAULT_BAN_LIST), false);;

  const summary = buildCatalogueSummary({
    topics,
    pillars: CONTENT_PILLARS,
    runs: { 145: verifiedRun },
    monetization: INITIAL_MONETIZATION_PROFILE,
    banList: DEFAULT_BAN_LIST,
  });

  assert.equal(summary.externalCount, 1);
  assert.equal(summary.entries[0].isExternal, true);
  assert.equal(summary.entries[0].externalSourceTool, 'CapCut');
  assert.ok(buildCatalogueCsv(summary.entries).includes('External (CapCut)'));

  const schemaResult = parseWorkspacePayload({
    topics,
    pillars: CONTENT_PILLARS,
    runs: { 145: verifiedRun },
    activeTopicId: 145,
    activeStage: 'catalogue',
    learnedHooks: [],
    learnedTemplates: [],
    banList: DEFAULT_BAN_LIST,
    abHypotheses: [],
    monetization: INITIAL_MONETIZATION_PROFILE,
  });
  assert.equal(schemaResult.ok, true);
});

test('unreported metrics are left out of averages instead of counting as 0', () => {
  const [tt, ig, yt, fb] = SAMPLE_RUN_TOPIC_13.stage5!.telemetry;
  const build = (telemetry: PlatformTelemetryRow[]) =>
    buildCatalogueSummary({
      topics: createInitialTopics(), pillars: CONTENT_PILLARS, monetization: INITIAL_MONETIZATION_PROFILE, banList: DEFAULT_BAN_LIST,
      runs: { 13: { ...SAMPLE_RUN_TOPIC_13, stage5: { ...SAMPLE_RUN_TOPIC_13.stage5!, telemetry } } },
    });
  const some = build([
    { ...tt, views48h: 100, passRate5sPct: 60, shares: 10 }, { ...ig, views48h: 900, passRate5sPct: null, shares: null },
  ]).entries[0];
  assert.equal(some.avgPass5sPct, 60);
  assert.equal(some.sharesPer1k, 100);
  const none = build([yt, fb].map((r) => ({ ...r, passRate5sPct: null, shares: null })));
  assert.equal(none.avgPass5sPct, null);
  assert.equal(none.platformAggregates.find((p) => p.platform === 'YT Shorts')?.sharesPer1k, null);
  assert.equal(none.entries[0].sharesPer1k, null);
  assert.match(buildCatalogueCsv(none.entries), /n\/a/);
  // Instagram collected, the other platforms never published: their starting zeros must not become a 0% average.
  const partial = build(emptyTelemetry().map((r) => (r.platform === 'IG Reels'
    ? mergeCollected(r, { receiptId: 'zn_1', at: '2026-12-22T00:00:00Z', counts: { views48h: 1200, likes: 1, shares: 12, saves: 3 } }) : r)));
  assert.deepEqual([partial.avgHold3sPct, partial.avgPass5sPct, partial.avgViewedPct], [null, null, null]);
  assert.equal(partial.entries[0].sharesPer1k, 10);
});
