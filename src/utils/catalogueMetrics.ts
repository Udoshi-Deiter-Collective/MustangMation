import type {
  ContentPillar,
  MonetizationProfile,
  PlatformTelemetryRow,
  ProductionRun,
  TopicItem,
  VideoFormat,
} from '../types/pipeline';
import { computeTelemetryRates } from './feedbackEngine';
import { measuredRow } from './telemetryRows';
import { isExternalRun } from './productionRun';
import { evaluateMonetizationReadiness, evaluateQAGate } from './qaValidator';

export const CANONICAL_PLATFORMS: PlatformTelemetryRow['platform'][] = [
  'TikTok',
  'IG Reels',
  'YT Shorts',
  'FB Reels',
];

// Playbook §4 (M1b / M2c / M4) benchmark ranges
export const TIKTOK_CRP_RPM_LOW = 0.4;
export const TIKTOK_CRP_RPM_HIGH = 2.0;
export const YT_SHORTS_RPM_LOW = 0.01;
export const YT_SHORTS_RPM_HIGH = 0.33;
export const FB_FAST_TRACK_MONTHLY_LOW = 1000;
export const FB_FAST_TRACK_MONTHLY_HIGH = 3000;

export interface PlatformVideoPerformance {
  platform: PlatformTelemetryRow['platform'];
  views48h: number;
  holdRate3sPct: number | null;
  passRate5sPct: number | null;
  avgViewedPct: number | null;
  saves: number | null;
  shares: number | null;
  likes: number;
  savesPer1k: number | null;
  sharesPer1k: number | null;
  sendsPerReachPct: number | null;
  likesPerReachPct: number;
  topCommentTheme: string;
  simulated: boolean;
  monetizationEligible: boolean;
  monetizationLabel: string;
  monetizationDetail: string;
  estRevenueLow: number;
  estRevenueHigh: number;
}

export interface CatalogueEntry {
  topic: TopicItem;
  pillar: ContentPillar | undefined;
  run: ProductionRun;
  durationSec: number;
  hasScript: boolean;
  hasStoryboard: boolean;
  storyboardApproved: boolean;
  hasVoiceover: boolean;
  hasMasterMp4: boolean;
  masterQaPassed: boolean;
  hasPublishPackage: boolean;
  isPublished: boolean;
  isExternal: boolean;
  externalSourceTool?: string;
  qaPassedCount: number;
  qaTotalCount: number;
  qaReadyToPublish: boolean;
  totalViews48h: number;
  totalLikes: number;
  totalShares: number;
  /** Views on the platforms that reported shares: the base for shares per 1K. */
  sharesViews: number;
  totalSaves: number;
  avgHold3sPct: number | null;
  avgPass5sPct: number | null;
  avgViewedPct: number | null;
  sharesPer1k: number | null;
  savesPer1k: number | null;
  hasSimulatedTelemetry: boolean;
  estRevenueLow: number;
  estRevenueHigh: number;
  platforms: PlatformVideoPerformance[];
}

export interface PlatformAggregate {
  platform: PlatformTelemetryRow['platform'];
  videosTracked: number;
  totalViews48h: number;
  shareOfViewsPct: number;
  avgHold3sPct: number | null;
  avgPass5sPct: number | null;
  avgViewedPct: number | null;
  totalLikes: number;
  totalShares: number;
  totalSaves: number | null;
  sharesPer1k: number | null;
  savesPer1k: number | null;
  estRevenueLow: number;
  estRevenueHigh: number;
  gateStatus: 'eligible' | 'partial' | 'blocked';
  gateLabel: string;
  gateDetail: string;
}

export interface CatalogueSummary {
  entries: CatalogueEntry[];
  totalGenerated: number;
  publishedCount: number;
  renderedMp4Count: number;
  externalCount: number;
  inProgressCount: number;
  totalViews48h: number;
  totalLikes: number;
  totalShares: number;
  totalSaves: number;
  avgHold3sPct: number | null;
  avgPass5sPct: number | null;
  avgViewedPct: number | null;
  estRevenueLow: number;
  estRevenueHigh: number;
  hasSimulatedTelemetry: boolean;
  activeMonetizationGates: number;
  platformAggregates: PlatformAggregate[];
}

function resolveDurationSec(run: ProductionRun): number {
  if (run.stage4?.masterRender?.report.durationSec) {
    return Number(run.stage4.masterRender.report.durationSec.toFixed(1));
  }
  if (run.stage4?.manifest.duration_sec) {
    return Number(run.stage4.manifest.duration_sec.toFixed(1));
  }
  const scenes = run.stage3?.scenes ?? [];
  if (scenes.length > 0) {
    return Number(scenes.reduce((max, s) => Math.max(max, s.endSec), 0).toFixed(1));
  }
  const beats = run.stage2?.beats ?? [];
  if (beats.length > 0) {
    return Number(beats.reduce((max, b) => Math.max(max, b.endSec), 0).toFixed(1));
  }
  return 0;
}

/** Unreported values are left out; the result is null only when nothing was reported. */
function weightedOrMean(all: { value: number | null; weight: number }[]): number | null {
  const items = all.filter((item): item is { value: number; weight: number } => item.value !== null);
  if (!items.length) return null;
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight > 0) {
    const weighted = items.reduce((sum, item) => sum + item.value * item.weight, 0) / totalWeight;
    return Number(weighted.toFixed(1));
  }
  const nonZero = items.filter((item) => item.value > 0);
  if (!nonZero.length) return 0;
  return Number((nonZero.reduce((sum, item) => sum + item.value, 0) / nonZero.length).toFixed(1));
}

function evaluatePlatformMonetization(
  row: PlatformTelemetryRow,
  run: ProductionRun,
  durationSec: number,
  profile: MonetizationProfile,
  readiness: ReturnType<typeof evaluateMonetizationReadiness>,
): {
  eligible: boolean;
  label: string;
  detail: string;
  low: number;
  high: number;
} {
  const claimFree = run.stage4?.manifest.claim_free_audio ?? true;
  const unlistedVerified = Boolean(run.stage4?.youtubeUnlistedVerified);

  if (row.platform === 'TikTok') {
    const meetsLength = durationSec > 60;
    if (!meetsLength) {
      return {
        eligible: false,
        label: 'Length < 60s',
        detail: 'CRP pays only on >1:00 videos',
        low: 0,
        high: 0,
      };
    }
    if (!readiness.tiktokEligible) {
      return {
        eligible: false,
        label: 'Below CRP gate',
        detail: 'Requires 10K followers & 100K 30d views',
        low: 0,
        high: 0,
      };
    }
    // No 5s figure means no estimate, not an estimate of $0.
    if (row.passRate5sPct === null) {
      return { eligible: false, label: 'Needs 5s pass rate', detail: 'CRP pays on >5s views; not measured yet', low: 0, high: 0 };
    }
    const qualifiedViews = Math.round(row.views48h * (row.passRate5sPct / 100));
    return {
      eligible: true,
      label: 'CRP eligible',
      detail: `${formatCompactNumber(qualifiedViews)} est. >5s qualified views`,
      low: Number(((qualifiedViews / 1000) * TIKTOK_CRP_RPM_LOW).toFixed(2)),
      high: Number(((qualifiedViews / 1000) * TIKTOK_CRP_RPM_HIGH).toFixed(2)),
    };
  }

  if (row.platform === 'YT Shorts') {
    if (!readiness.ytCliffReady) {
      return {
        eligible: false,
        label: profile.youtubeTermsAccepted ? 'Below 10M cliff' : 'Accept YPP terms',
        detail: 'Feb 2027 gate: 10M engaged views / 90d',
        low: 0,
        high: 0,
      };
    }
    if (!claimFree || (durationSec > 60 && !unlistedVerified)) {
      return {
        eligible: false,
        label: 'Needs claim check',
        detail: '>60s Shorts require 0 Content ID claims',
        low: 0,
        high: 0,
      };
    }
    return {
      eligible: true,
      label: 'YPP pool active',
      detail: '45% creator pool · zero music dilution',
      low: Number(((row.views48h / 1000) * YT_SHORTS_RPM_LOW).toFixed(2)),
      high: Number(((row.views48h / 1000) * YT_SHORTS_RPM_HIGH).toFixed(2)),
    };
  }

  if (row.platform === 'IG Reels') {
    return {
      eligible: true,
      label: 'Brand funnel',
      detail: 'No direct RPM; ranked on Sends ÷ Reach',
      low: 0,
      high: 0,
    };
  }

  // FB Reels
  if (readiness.fbFastTrackEligible) {
    return {
      eligible: true,
      label: 'Fast Track ready',
      detail: 'Counts toward $1K–$3K/mo cadence bonus',
      low: 0,
      high: 0,
    };
  }
  return {
    eligible: false,
    label: 'Cadence building',
    detail: `${profile.fbReelsPosted30d}/15 Reels · ${profile.fbDistinctDays30d}/10 days`,
    low: 0,
    high: 0,
  };
}

export function buildCatalogueSummary(params: {
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  monetization: MonetizationProfile;
  banList: string[];
}): CatalogueSummary {
  const { topics, pillars, runs, monetization, banList } = params;
  const pillarMap = new Map(pillars.map((p) => [p.id, p]));
  const readiness = evaluateMonetizationReadiness(monetization);

  const entries: CatalogueEntry[] = [];

  for (const topic of topics) {
    const run = runs[topic.id];
    if (!run) continue;

    const durationSec = resolveDurationSec(run);
    const hasScript = Boolean(run.stage2);
    const hasStoryboard = Boolean(run.stage3?.scenes?.length);
    const storyboardApproved = run.stage3?.verificationStatus === 'approved';
    const hasVoiceover = Boolean(run.stage4?.ttsGeneratedAt || run.stage4?.ttsAudioBase64);
    const hasMasterMp4 = Boolean(run.stage4?.masterRender?.downloadUrl);
    const masterQaPassed = Boolean(run.stage4?.masterRender?.report.passedAllHardChecks);
    const hasPublishPackage = Boolean(run.stage5);
    const isPublished = topic.status === 'published' || Boolean(run.stage5?.publishedAt);
    const isExternal = isExternalRun(run);
    const externalSourceTool =
      run.externalSourceTool || run.stage4?.masterRender?.externalSourceTool;

    const qa = hasStoryboard ? evaluateQAGate(run, banList) : null;
    const telemetryRows = (run.stage5?.telemetry ?? []).map(measuredRow);
    const derivedRates = computeTelemetryRates(telemetryRows);

    const platforms: PlatformVideoPerformance[] = telemetryRows.map((row) => {
      const derived = derivedRates.find((d) => d.platform === row.platform);
      const mon = evaluatePlatformMonetization(row, run, durationSec, monetization, readiness);
      return {
        platform: row.platform,
        views48h: row.views48h,
        holdRate3sPct: row.holdRate3sPct,
        passRate5sPct: row.passRate5sPct,
        avgViewedPct: row.avgViewedPct,
        saves: row.saves,
        shares: row.shares,
        likes: row.likes,
        savesPer1k: derived?.savesPer1k ?? null,
        sharesPer1k: derived?.sharesPer1k ?? null,
        sendsPerReachPct: derived?.sendsPerReachPct ?? null,
        likesPerReachPct: derived?.likesPerReachPct ?? 0,
        topCommentTheme: row.topCommentTheme,
        simulated: Boolean(row.simulated),
        monetizationEligible: mon.eligible,
        monetizationLabel: mon.label,
        monetizationDetail: mon.detail,
        estRevenueLow: mon.low,
        estRevenueHigh: mon.high,
      };
    });

    const totalViews48h = platforms.reduce((sum, p) => sum + p.views48h, 0);
    const totalLikes = platforms.reduce((sum, p) => sum + p.likes, 0);
    const totalShares = platforms.reduce((sum, p) => sum + (p.shares ?? 0), 0);
    const sharesViews = platforms.filter((p) => p.shares !== null).reduce((sum, p) => sum + p.views48h, 0);
    const savesEligible = platforms.filter((p) => p.saves !== null);
    const totalSaves = savesEligible.reduce((sum, p) => sum + (p.saves ?? 0), 0);
    const savesViews = savesEligible.reduce((sum, p) => sum + p.views48h, 0);

    const avgHold3sPct = weightedOrMean(
      platforms.map((p) => ({ value: p.holdRate3sPct, weight: p.views48h })),
    );
    const avgPass5sPct = weightedOrMean(
      platforms.map((p) => ({ value: p.passRate5sPct, weight: p.views48h })),
    );
    const avgViewedPct = weightedOrMean(
      platforms.map((p) => ({ value: p.avgViewedPct, weight: p.views48h })),
    );

    const estRevenueLow = Number(
      platforms.reduce((sum, p) => sum + p.estRevenueLow, 0).toFixed(2),
    );
    const estRevenueHigh = Number(
      platforms.reduce((sum, p) => sum + p.estRevenueHigh, 0).toFixed(2),
    );

    entries.push({
      topic,
      pillar: pillarMap.get(topic.pillarId),
      run,
      durationSec,
      hasScript,
      hasStoryboard,
      storyboardApproved,
      hasVoiceover,
      hasMasterMp4,
      masterQaPassed,
      hasPublishPackage,
      isPublished,
      isExternal,
      externalSourceTool,
      qaPassedCount: qa?.passedCount ?? 0,
      qaTotalCount: qa?.checks.length ?? 0,
      qaReadyToPublish: qa?.readyToPublish ?? false,
      totalViews48h,
      totalLikes,
      totalShares,
      totalSaves,
      avgHold3sPct,
      avgPass5sPct,
      avgViewedPct,
      sharesViews,
      sharesPer1k: sharesViews > 0 ? Number(((totalShares / sharesViews) * 1000).toFixed(1)) : null,
      savesPer1k: savesViews > 0 ? Number(((totalSaves / savesViews) * 1000).toFixed(1)) : null,
      hasSimulatedTelemetry: platforms.some((p) => p.simulated),
      estRevenueLow,
      estRevenueHigh,
      platforms,
    });
  }

  // Sort default: most recently updated first
  entries.sort((a, b) => (b.run.updatedAt || '').localeCompare(a.run.updatedAt || ''));

  const totalViews48h = entries.reduce((sum, e) => sum + e.totalViews48h, 0);
  const totalLikes = entries.reduce((sum, e) => sum + e.totalLikes, 0);
  const totalShares = entries.reduce((sum, e) => sum + e.totalShares, 0);
  const totalSaves = entries.reduce((sum, e) => sum + e.totalSaves, 0);

  const avgHold3sPct = weightedOrMean(
    entries.map((e) => ({ value: e.avgHold3sPct, weight: e.totalViews48h })),
  );
  const avgPass5sPct = weightedOrMean(
    entries.map((e) => ({ value: e.avgPass5sPct, weight: e.totalViews48h })),
  );
  const avgViewedPct = weightedOrMean(
    entries.map((e) => ({ value: e.avgViewedPct, weight: e.totalViews48h })),
  );

  const estRevenueLow = Number(entries.reduce((sum, e) => sum + e.estRevenueLow, 0).toFixed(2));
  const estRevenueHigh = Number(entries.reduce((sum, e) => sum + e.estRevenueHigh, 0).toFixed(2));

  const platformAggregates: PlatformAggregate[] = CANONICAL_PLATFORMS.map((platform) => {
    const rows = entries
      .map((entry) => entry.platforms.find((p) => p.platform === platform))
      .filter((row): row is PlatformVideoPerformance => Boolean(row));

    const views = rows.reduce((sum, r) => sum + r.views48h, 0);
    const likes = rows.reduce((sum, r) => sum + r.likes, 0);
    const shares = rows.reduce((sum, r) => sum + (r.shares ?? 0), 0);
    const sharesViews = rows.filter((r) => r.shares !== null).reduce((sum, r) => sum + r.views48h, 0);
    const hasSaves = rows.some((r) => r.saves !== null);
    const saves = hasSaves ? rows.reduce((sum, r) => sum + (r.saves ?? 0), 0) : null;
    const savesViews = rows.filter((r) => r.saves !== null).reduce((sum, r) => sum + r.views48h, 0);
    const low = Number(rows.reduce((sum, r) => sum + r.estRevenueLow, 0).toFixed(2));
    const high = Number(rows.reduce((sum, r) => sum + r.estRevenueHigh, 0).toFixed(2));

    let gateStatus: PlatformAggregate['gateStatus'] = 'partial';
    let gateLabel = '';
    let gateDetail = '';

    if (platform === 'TikTok') {
      gateStatus = readiness.tiktokEligible ? 'eligible' : 'partial';
      gateLabel = readiness.tiktokEligible ? 'CRP Eligible' : 'Below CRP Gate';
      gateDetail = `${(monetization.tiktokFollowers / 1000).toFixed(1)}K/10K followers · ${(monetization.tiktokViews30d / 1000).toFixed(0)}K/100K 30d views`;
    } else if (platform === 'YT Shorts') {
      gateStatus = readiness.ytCliffReady ? 'eligible' : 'blocked';
      gateLabel = readiness.ytCliffReady ? 'YPP Cleared' : 'Below 10M Cliff';
      gateDetail = `${(monetization.youtubeShortsViews90d / 1_000_000).toFixed(2)}M / 10M 90d views · ${formatCompactNumber(readiness.ytDailyAvg)}/day`;
    } else if (platform === 'IG Reels') {
      gateStatus = 'eligible';
      gateLabel = 'Originality OK';
      gateDetail = `Checked ${monetization.igAccountStatusChecked} · Funnel & brand deals`;
    } else {
      gateStatus = readiness.fbFastTrackEligible ? 'eligible' : 'partial';
      gateLabel = readiness.fbFastTrackEligible ? '$1K–$3K Ready' : 'In Progress';
      gateDetail = `${monetization.fbReelsPosted30d}/15 Reels · ${monetization.fbDistinctDays30d}/10 distinct days`;
    }

    return {
      platform,
      videosTracked: rows.length,
      totalViews48h: views,
      shareOfViewsPct: totalViews48h > 0 ? Number(((views / totalViews48h) * 100).toFixed(1)) : 0,
      avgHold3sPct: weightedOrMean(rows.map((r) => ({ value: r.holdRate3sPct, weight: r.views48h }))),
      avgPass5sPct: weightedOrMean(rows.map((r) => ({ value: r.passRate5sPct, weight: r.views48h }))),
      avgViewedPct: weightedOrMean(rows.map((r) => ({ value: r.avgViewedPct, weight: r.views48h }))),
      totalLikes: likes,
      totalShares: shares,
      totalSaves: saves,
      sharesPer1k: sharesViews > 0 ? Number(((shares / sharesViews) * 1000).toFixed(1)) : null,
      savesPer1k: saves !== null && savesViews > 0 ? Number(((saves / savesViews) * 1000).toFixed(1)) : null,
      estRevenueLow: low,
      estRevenueHigh: high,
      gateStatus,
      gateLabel,
      gateDetail,
    };
  });

  const activeMonetizationGates = platformAggregates.filter((p) => p.gateStatus === 'eligible').length;
  const publishedCount = entries.filter((e) => e.isPublished).length;
  const renderedMp4Count = entries.filter((e) => e.hasMasterMp4).length;
  const externalCount = entries.filter((e) => e.isExternal).length;

  return {
    entries,
    totalGenerated: entries.length,
    publishedCount,
    renderedMp4Count,
    externalCount,
    inProgressCount: entries.length - publishedCount,
    totalViews48h,
    totalLikes,
    totalShares,
    totalSaves,
    avgHold3sPct,
    avgPass5sPct,
    avgViewedPct,
    estRevenueLow,
    estRevenueHigh,
    hasSimulatedTelemetry: entries.some((e) => e.hasSimulatedTelemetry),
    activeMonetizationGates,
    platformAggregates,
  };
}

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return String(Math.round(value));
}

export function formatCurrencyRange(low: number, high: number): string {
  if (low <= 0 && high <= 0) return '$0.00';
  if (low === high) return `$${low.toFixed(2)}`;
  return `$${low.toFixed(2)}–$${high.toFixed(2)}`;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export interface PillarPerformanceRow {
  pillarId: number;
  pillarCode: string;
  pillarName: string;
  episodeCount: number;
  totalViews48h: number;
  avgViewsPerEpisode: number;
  avgHold3sPct: number | null;
  avgViewedPct: number | null;
  sharesPer1k: number | null;
}

export interface FormatComparisonRow {
  format: VideoFormat;
  label: string;
  episodeCount: number;
  totalViews48h: number;
  avgViewsPerEpisode: number;
  avgHold3sPct: number | null;
  avgPass5sPct: number | null;
  avgViewedPct: number | null;
  sharesPer1k: number | null;
  estRevenueLow: number;
  estRevenueHigh: number;
}

export function buildPillarPerformance(entries: CatalogueEntry[]): PillarPerformanceRow[] {
  const grouped = new Map<number, CatalogueEntry[]>();
  for (const entry of entries) {
    const list = grouped.get(entry.topic.pillarId) ?? [];
    list.push(entry);
    grouped.set(entry.topic.pillarId, list);
  }

  const rows: PillarPerformanceRow[] = [];
  for (const [pillarId, list] of grouped.entries()) {
    const pillar = list[0]?.pillar;
    const totalViews48h = list.reduce((sum, e) => sum + e.totalViews48h, 0);
    const totalShares = list.reduce((sum, e) => sum + e.totalShares, 0);
    const sharesViews = list.reduce((sum, e) => sum + e.sharesViews, 0);
    rows.push({
      pillarId,
      pillarCode: pillar?.code ?? String(pillarId).padStart(2, '0'),
      pillarName: pillar?.name ?? `Pillar ${pillarId}`,
      episodeCount: list.length,
      totalViews48h,
      avgViewsPerEpisode: Math.round(totalViews48h / Math.max(list.length, 1)),
      avgHold3sPct: weightedOrMean(list.map((e) => ({ value: e.avgHold3sPct, weight: e.totalViews48h }))),
      avgViewedPct: weightedOrMean(list.map((e) => ({ value: e.avgViewedPct, weight: e.totalViews48h }))),
      sharesPer1k: sharesViews > 0 ? Number(((totalShares / sharesViews) * 1000).toFixed(1)) : null,
    });
  }

  return rows.sort(
    (a, b) =>
      b.totalViews48h - a.totalViews48h ||
      b.episodeCount - a.episodeCount ||
      a.pillarId - b.pillarId,
  );
}

export function buildFormatComparison(entries: CatalogueEntry[]): FormatComparisonRow[] {
  const definitions: { format: VideoFormat; label: string }[] = [
    { format: 'crosspost-65s', label: '62–68s Master' },
    { format: 'rapid-30s', label: '30s Rapid' },
  ];

  return definitions.map(({ format, label }) => {
    const list = entries.filter((e) => e.run.format === format);
    const totalViews48h = list.reduce((sum, e) => sum + e.totalViews48h, 0);
    const totalShares = list.reduce((sum, e) => sum + e.totalShares, 0);
    const sharesViews = list.reduce((sum, e) => sum + e.sharesViews, 0);
    return {
      format,
      label,
      episodeCount: list.length,
      totalViews48h,
      avgViewsPerEpisode: list.length > 0 ? Math.round(totalViews48h / list.length) : 0,
      avgHold3sPct: weightedOrMean(list.map((e) => ({ value: e.avgHold3sPct, weight: e.totalViews48h }))),
      avgPass5sPct: weightedOrMean(list.map((e) => ({ value: e.avgPass5sPct, weight: e.totalViews48h }))),
      avgViewedPct: weightedOrMean(list.map((e) => ({ value: e.avgViewedPct, weight: e.totalViews48h }))),
      sharesPer1k: sharesViews > 0 ? Number(((totalShares / sharesViews) * 1000).toFixed(1)) : null,
      estRevenueLow: Number(list.reduce((sum, e) => sum + e.estRevenueLow, 0).toFixed(2)),
      estRevenueHigh: Number(list.reduce((sum, e) => sum + e.estRevenueHigh, 0).toFixed(2)),
    };
  });
}

export function buildCatalogueCsv(entries: CatalogueEntry[]): string {
  const header = [
    'Topic Code',
    'Title',
    'Pillar',
    'Origin',
    'Status',
    'Format',
    'Duration (s)',
    'Master MP4',
    'Total 48h Views',
    '3s Hold %',
    '5s Pass %',
    'Avg Viewed %',
    'Shares / 1K',
    'Saves / 1K',
    'Est. Revenue Low (USD)',
    'Est. Revenue High (USD)',
    'Simulated Telemetry',
  ];
  const rows = entries.map((e) => [
    e.topic.topicCode,
    e.topic.title,
    e.pillar ? `P${e.pillar.code} ${e.pillar.name}` : '',
    e.isExternal ? (e.externalSourceTool ? `External (${e.externalSourceTool})` : 'External') : 'Pipeline',
    e.topic.status,
    e.run.format,
    e.durationSec.toFixed(1),
    e.hasMasterMp4 ? (e.masterQaPassed ? 'Pass' : 'Failed QA') : 'Not rendered',
    e.totalViews48h,
    e.avgHold3sPct ?? 'n/a',
    e.avgPass5sPct ?? 'n/a',
    e.avgViewedPct ?? 'n/a',
    e.sharesPer1k ?? 'n/a',
    e.savesPer1k === null ? 'n/a' : e.savesPer1k,
    e.estRevenueLow.toFixed(2),
    e.estRevenueHigh.toFixed(2),
    e.hasSimulatedTelemetry ? 'Yes' : 'No',
  ]);
  return [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}
