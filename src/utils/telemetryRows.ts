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

/** `null` clears the metric, so collection may fill it again. */
export function applyManualMetric(row: PlatformTelemetryRow, metric: EditableMetric, value: number | null): PlatformTelemetryRow {
  // One real number must not turn the other sample numbers of a simulated row into real ones.
  const { manualFields: previous, ...base } = row.simulated ? emptyTelemetryRow(row.platform) : row;
  const manualFields = METRICS.filter((m) => (m === metric ? value !== null : previous?.includes(m)));
  const cleared = metric === 'views48h' ? 0 : null;
  const next: PlatformTelemetryRow = { ...base, [metric]: value ?? cleared, simulated: false, ...(manualFields.length > 0 ? { manualFields } : {}) };
  if (value === null) {
    delete next.countsCollectedAt;
    delete next.retentionCollectedAt;
  }
  return next;
}

/** Rows start at 0. Until someone types a 0 or Zernio reports one, that means "not measured", so it reads as null. */
export function measuredRow(row: PlatformTelemetryRow): PlatformTelemetryRow {
  if (row.simulated || row.sourceReceiptId) return row;
  const known = (metric: TelemetryMetric) => Boolean(row[metric]) || row.manualFields?.includes(metric);
  const unknown = ([...RETENTION_METRICS, 'saves', 'shares'] as const).filter((m) => !known(m));
  return { ...row, ...Object.fromEntries(unknown.map((m) => [m, null])) };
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

/** Counts are taken 2-4 days after publishing and retention is given up after 7, so nothing arrives later than this. */
const RETENTION_WAIT_MS = 6 * 24 * 3_600_000;

/** Retention cell: "pending" while Zernio may still deliver it, "n/a" once it will not, "—" before anything is measured. */
export function formatRetention(row: PlatformTelemetryRow, metric: RetentionMetric, now = Date.now()): string {
  if (telemetrySource(row).label === 'Awaiting') return '—';
  const value = measuredRow(row)[metric];
  const waiting = value === null && row.countsCollectedAt && !row.retentionCollectedAt
    && isRetentionReported(row.platform, metric) && now - Date.parse(row.countsCollectedAt) < RETENTION_WAIT_MS;
  return waiting ? 'pending' : formatPct(value);
}
