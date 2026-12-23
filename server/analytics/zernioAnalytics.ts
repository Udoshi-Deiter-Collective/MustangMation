import type { PublishPlatformId } from '../../src/types/admin';
import type { CollectedCounts, CollectedRetention } from '../../src/utils/telemetryRows';
import type { FetchLike } from '../publishers/types';
import { zernioRequest } from '../publishers/zernioClient';

const DAY_MS = 86_400_000;

interface ZernioMetrics {
  views?: number; impressions?: number; reach?: number; likes?: number; shares?: number; saves?: number;
  igReelsAvgWatchTime?: number; reelsSkipRate?: number; retentionCurve?: Record<string, number>;
  videoDurationSeconds?: number | null; lastUpdated?: string;
}
interface ZernioEntry {
  platform?: string; platformPostId?: string | null; accountId?: string; analytics?: ZernioMetrics | null; syncStatus?: string;
}
interface ZernioPostAnalytics { publishedAt?: string | null; platformAnalytics?: ZernioEntry[] }

export interface PostAnalytics {
  metrics: ZernioMetrics; platformPostId: string | null; accountId: string | null; publishedAt: string | null; lastUpdated: string | null;
}

/** Upstream JSON is untrusted: anything but a finite non-negative number is "not reported". */
function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
const pct = (value: number, max = 1_000) => Number(Math.min(max, Math.max(0, value)).toFixed(1));
const count = (value: unknown) => { const n = num(value); return n === null ? null : Math.round(n); };

/** The post's stored analytics, or null while Zernio has none for this platform. */
export async function fetchPostAnalytics(
  fetchFn: FetchLike, key: string, postId: string, platform: PublishPlatformId,
): Promise<PostAnalytics | null> {
  const body = await zernioRequest<ZernioPostAnalytics>(
    fetchFn, key, `/analytics?postId=${encodeURIComponent(postId)}`, { method: 'GET' }, 'reading post analytics',
  );
  const entry = (Array.isArray(body.platformAnalytics) ? body.platformAnalytics : []).find((e) => e?.platform === platform);
  if (!entry?.analytics || entry.syncStatus !== 'synced') return null;
  return {
    metrics: entry.analytics,
    platformPostId: typeof entry.platformPostId === 'string' ? entry.platformPostId : null,
    accountId: typeof entry.accountId === 'string' ? entry.accountId : null,
    publishedAt: typeof body.publishedAt === 'string' ? body.publishedAt : null,
    lastUpdated: typeof entry.analytics.lastUpdated === 'string' ? entry.analytics.lastUpdated : null,
  };
}

/**
 * Zernio sends 0 for metrics a platform lacks, so each platform's gaps are spelled out here.
 * Null when the view count itself is not there yet: impressions without views means views were not reported.
 */
export function mapCounts(platform: PublishPlatformId, m: ZernioMetrics): CollectedCounts | null {
  const views = count(m.views);
  const likes = count(m.likes);
  if (views === null || likes === null) return null;
  if (views === 0 && ((num(m.impressions) ?? 0) > 0 || (num(m.reach) ?? 0) > 0)) return null;
  return {
    views48h: views,
    likes,
    // YouTube shares come only from its daily report, read with retention.
    shares: platform === 'youtube' ? null : count(m.shares),
    saves: mapSaves(platform, m),
  };
}

function mapSaves(platform: PublishPlatformId, m: ZernioMetrics): number | null {
  if (platform === 'instagram') return count(m.saves);
  // TikTok reports saves only with its delayed insights; without them 0 just means "not here".
  const hasInsights = (num(m.igReelsAvgWatchTime) ?? 0) > 0 || Object.keys(m.retentionCurve ?? {}).length > 0;
  return platform === 'tiktok' && (hasInsights || (num(m.saves) ?? 0) > 0) ? count(m.saves) : null;
}

export function mapRetention(platform: Exclude<PublishPlatformId, 'youtube'>, m: ZernioMetrics, durationSec: number | null): CollectedRetention {
  const at = (second: number) => {
    const share = num(m.retentionCurve?.[String(second)]);
    return share === null ? null : pct(share * 100, 100);
  };
  const skip = num(m.reelsSkipRate);
  const watchMs = num(m.igReelsAvgWatchTime);
  const length = num(m.videoDurationSeconds) || durationSec;
  return {
    holdRate3sPct: platform === 'instagram' ? (skip ? pct(100 - skip, 100) : null) : at(3),
    passRate5sPct: platform === 'instagram' ? null : at(5),
    avgViewedPct: watchMs && length ? pct((watchMs / 1000 / length) * 100) : null,
    saves: mapSaves(platform, m),
  };
}

/** YouTube reports by calendar day in Pacific time. */
function pacificDay(at: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

interface YouTubeDaily {
  provisionalSince?: string; stale?: boolean; dailyViews?: { views?: number; averageViewPercentage?: number; shares?: number }[];
}
interface YouTubeCurve {
  provisionalSince?: string; durationSeconds?: number | null;
  retentionCurve?: { elapsedVideoTimeRatio?: number; audienceWatchRatio?: number }[];
}

export async function fetchYouTubeRetention(
  fetchFn: FetchLike, key: string, video: { videoId: string; accountId: string; publishedAt: number }, durationSec: number | null,
): Promise<{ retention: CollectedRetention; provisional: boolean }> {
  const query = new URLSearchParams({
    videoId: video.videoId, accountId: video.accountId,
    fromDate: pacificDay(video.publishedAt), toDate: pacificDay(video.publishedAt + 2 * DAY_MS),
  });
  const get = <T>(path: string) => zernioRequest<T>(fetchFn, key, `/analytics/youtube/${path}?${query}`, { method: 'GET' }, 'reading YouTube analytics');
  const daily = await get<YouTubeDaily>('daily-views');
  const curve = await get<YouTubeCurve>('video-retention');

  const days = (Array.isArray(daily.dailyViews) ? daily.dailyViews : []).filter((d) => (num(d?.views) ?? 0) > 0);
  const watched = days.filter((d) => num(d.averageViewPercentage) !== null);
  const views = watched.reduce((sum, d) => sum + (d.views ?? 0), 0);
  const length = num(curve.durationSeconds) || durationSec;
  const points = (Array.isArray(curve.retentionCurve) ? curve.retentionCurve : [])
    .flatMap((p) => {
      const ratio = num(p?.elapsedVideoTimeRatio);
      const share = num(p?.audienceWatchRatio);
      return ratio === null || share === null ? [] : [{ ratio, share }];
    })
    .sort((a, b) => a.ratio - b.ratio);
  // Points are at most 1% apart; a wider gap means YouTube left that moment out.
  const at = (second: number) => {
    if (!length) return null;
    const point = points.find((p) => p.ratio >= second / length - 1e-9);
    return point && point.ratio - second / length <= 0.02 ? pct(point.share * 100, 100) : null;
  };
  return {
    retention: {
      holdRate3sPct: at(3),
      passRate5sPct: at(5),
      avgViewedPct: views > 0 ? pct(watched.reduce((sum, d) => sum + (d.averageViewPercentage ?? 0) * (d.views ?? 0), 0) / views) : null,
      shares: days.length > 0 ? days.reduce((sum, d) => sum + (count(d.shares) ?? 0), 0) : null,
    },
    provisional: Boolean(daily.provisionalSince || curve.provisionalSince || daily.stale),
  };
}
