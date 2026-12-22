import type { PlatformTelemetryRow, PublishReceipt, TelemetryMetric } from '../types/pipeline';

export type TelemetryPlatform = PlatformTelemetryRow['platform'];
export type EditableMetric = Exclude<TelemetryMetric, 'saves' | 'likes'>;
export type RetentionMetric = 'holdRate3sPct' | 'passRate5sPct' | 'avgViewedPct';

export const TELEMETRY_PLATFORM: Record<PublishReceipt['platformId'], TelemetryPlatform> = {
  tiktok: 'TikTok', instagram: 'IG Reels', youtube: 'YT Shorts', facebook: 'FB Reels',
};
export const RETENTION_METRICS: readonly RetentionMetric[] = ['holdRate3sPct', 'passRate5sPct', 'avgViewedPct'];
const METRICS: readonly TelemetryMetric[] = ['views48h', ...RETENTION_METRICS, 'saves', 'shares', 'likes'];
export const AWAITING_COMMENTS = 'Awaiting 48h post-publish comments';

/** Instagram reports only a 3-second skip rate, so a 5-second pass can never be measured there. */
export function isRetentionReported(platform: TelemetryPlatform, metric: RetentionMetric): boolean {
  return !(platform === 'IG Reels' && metric === 'passRate5sPct');
}

export interface CollectedCounts { views48h: number; likes: number; shares: number | null; saves: number | null }
export type CollectedRetention = Record<RetentionMetric, number | null> & { shares?: number | null; saves?: number | null };

export function emptyTelemetryRow(platform: TelemetryPlatform): PlatformTelemetryRow {
  return {
    platform, views48h: 0, holdRate3sPct: 0, passRate5sPct: 0, avgViewedPct: 0,
    saves: platform === 'YT Shorts' ? null : 0, shares: 0, likes: 0, topCommentTheme: AWAITING_COMMENTS, simulated: false,
  };
}

export function emptyTelemetry(): PlatformTelemetryRow[] {
  return (['TikTok', 'IG Reels', 'YT Shorts', 'FB Reels'] as const).map(emptyTelemetryRow);
}

/** Metrics a person (or an import) supplied. Values without any marker predate automatic collection. */
function protectedMetrics(row: PlatformTelemetryRow): TelemetryMetric[] {
  const legacy = row.sourceReceiptId || row.simulated ? [] : METRICS.filter((m) => Boolean(row[m]));
  return METRICS.filter((m) => row.manualFields?.includes(m) || legacy.includes(m));
}

export function applyManualMetric(row: PlatformTelemetryRow, metric: EditableMetric, value: number): PlatformTelemetryRow {
  const manualFields = METRICS.filter((m) => m === metric || row.manualFields?.includes(m));
  return { ...row, [metric]: value, manualFields, simulated: false };
}

/** Adds collected values without touching manual ones. `null` means the platform did not report the metric. */
export function mergeCollected(
  row: PlatformTelemetryRow,
  collected: { receiptId: string; at: string; counts?: CollectedCounts; retention?: CollectedRetention; retentionFinal?: boolean },
): PlatformTelemetryRow {
  const keep = protectedMetrics(row);
  const samePost = row.sourceReceiptId === collected.receiptId;
  const values: Partial<Record<TelemetryMetric, number | null>> = {
    ...(samePost ? {} : { holdRate3sPct: null, passRate5sPct: null, avgViewedPct: null }),
    ...collected.counts,
    ...Object.fromEntries(Object.entries(collected.retention ?? {}).filter(([, v]) => v !== null && v !== undefined)),
  };
  for (const metric of keep) delete values[metric];
  const { countsCollectedAt, retentionCollectedAt, manualFields: _old, ...base } = row;
  const countsAt = collected.counts ? collected.at : samePost ? countsCollectedAt : undefined;
  const retentionAt = collected.retentionFinal ? collected.at : samePost ? retentionCollectedAt : undefined;
  return {
    ...base,
    ...(values as Partial<PlatformTelemetryRow>),
    topCommentTheme: row.simulated ? AWAITING_COMMENTS : row.topCommentTheme,
    simulated: false,
    sourceReceiptId: collected.receiptId,
    ...(keep.length > 0 ? { manualFields: keep } : {}),
    ...(countsAt ? { countsCollectedAt: countsAt } : {}),
    ...(retentionAt ? { retentionCollectedAt: retentionAt } : {}),
  };
}

export function telemetrySource(row: PlatformTelemetryRow): { label: string; tone: 'success' | 'warning' | 'neutral' } {
  if (row.simulated) return { label: 'Sim', tone: 'warning' };
  if (row.sourceReceiptId) return { label: row.manualFields?.length ? 'Zernio + manual' : 'Zernio', tone: 'success' };
  return METRICS.some((m) => Boolean(row[m])) || row.manualFields?.length
    ? { label: 'Manual', tone: 'success' }
    : { label: 'Awaiting', tone: 'neutral' };
}

export function formatPct(value: number | null): string {
  return value === null ? 'n/a' : `${value}%`;
}

/** Retention cell: "pending" while Zernio may still deliver it, "n/a" once it will not. */
export function formatRetention(row: PlatformTelemetryRow, metric: RetentionMetric): string {
  const waiting = row[metric] === null && row.sourceReceiptId && !row.retentionCollectedAt && isRetentionReported(row.platform, metric);
  return waiting ? 'pending' : formatPct(row[metric]);
}
