import type { PublishPlatformId } from '../types/admin';
import type {
  BlackoutDateRule,
  EvaluatedScheduleSlot,
  PillarTimelinessBreakdown,
  PlatformTimelinessBreakdown,
  PublicationScheduleSlot,
  SchedulingConfig,
  TimelinessClassification,
  TimelinessReport,
  VarianceTrendPoint,
  WeeklyCadencePoint,
} from '../types/calendar';
import type { ContentPillar, TopicItem } from '../types/pipeline';

const PLATFORM_LABELS: Record<PublishPlatformId | 'topic', string> = {
  topic: 'All Platforms (Topic)',
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
};

export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function safeTimeZone(tz: string | undefined | null): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}

/** Returns YYYY-MM-DD in the given IANA timezone. */
export function formatLocalDateKey(date: Date, timeZone: string): string {
  const tz = safeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** Returns { dayOfWeek: 0..6, hour: 0..23, minute: 0..59, dateKey: YYYY-MM-DD } in the given timezone. */
export function getLocalDateParts(date: Date, timeZone: string): {
  dateKey: string;
  dayOfWeek: number;
  hour: number;
  minute: number;
} {
  const tz = safeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    dateKey: `${year}-${month}-${day}`,
    dayOfWeek: dayMap[weekday] ?? 0,
    hour: rawHour === 24 ? 0 : rawHour,
    minute,
  };
}

export function findBlackoutMatch(
  isoDateTime: string | Date,
  config: Pick<SchedulingConfig, 'defaultTimezone' | 'blackoutDates'>,
): BlackoutDateRule | null {
  const date = typeof isoDateTime === 'string' ? new Date(isoDateTime) : isoDateTime;
  if (Number.isNaN(date.getTime()) || !config.blackoutDates.length) return null;
  const key = formatLocalDateKey(date, config.defaultTimezone);
  for (const rule of config.blackoutDates) {
    const start = rule.date;
    const end = rule.endDate && rule.endDate >= rule.date ? rule.endDate : rule.date;
    if (key >= start && key <= end) return rule;
  }
  return null;
}

export function isInPreferredWindow(
  isoDateTime: string | Date,
  config: Pick<SchedulingConfig, 'defaultTimezone' | 'preferredWindows'>,
  platformId?: PublishPlatformId | null,
): boolean {
  const date = typeof isoDateTime === 'string' ? new Date(isoDateTime) : isoDateTime;
  if (Number.isNaN(date.getTime()) || !config.preferredWindows.length) return false;
  const { dayOfWeek, hour, minute } = getLocalDateParts(date, config.defaultTimezone);
  const mins = hour * 60 + minute;
  return config.preferredWindows.some((w) => {
    if (!w.daysOfWeek.includes(dayOfWeek)) return false;
    if (platformId && w.platforms.length > 0 && !w.platforms.includes(platformId)) return false;
    const [sh, sm] = w.startTime.split(':').map(Number);
    const [eh, em] = w.endTime.split(':').map(Number);
    const startMins = sh * 60 + sm;
    const endMins = eh * 60 + em;
    return mins >= startMins && mins <= endMins;
  });
}

/**
 * Generates up to `count` upcoming ISO timestamps matching the configured preferred publish windows
 * while skipping any `'block'` blackout dates.
 */
export function suggestNextPreferredSlots(
  config: Pick<SchedulingConfig, 'defaultTimezone' | 'preferredWindows' | 'blackoutDates'>,
  fromDate: Date = new Date(),
  count = 4,
  platformId?: PublishPlatformId | null,
): Array<{ iso: string; windowLabel: string }> {
  const tz = safeTimeZone(config.defaultTimezone);
  const windows = config.preferredWindows.filter(
    (w) => !platformId || w.platforms.length === 0 || w.platforms.includes(platformId),
  );
  if (windows.length === 0 || count <= 0) return [];

  const results: Array<{ iso: string; windowLabel: string }> = [];
  const seen = new Set<string>();
  const baseMs = fromDate.getTime();

  // Scan day-by-day up to 35 days ahead
  for (let dayOffset = 0; dayOffset < 35 && results.length < count; dayOffset += 1) {
    const probe = new Date(baseMs + dayOffset * 86_400_000);
    const { dateKey, dayOfWeek } = getLocalDateParts(probe, tz);
    const blackout = config.blackoutDates.find((b) => {
      const end = b.endDate && b.endDate >= b.date ? b.endDate : b.date;
      return b.mode === 'block' && dateKey >= b.date && dateKey <= end;
    });
    if (blackout) continue;

    for (const win of windows) {
      if (!win.daysOfWeek.includes(dayOfWeek)) continue;
      const [h, m] = win.startTime.split(':').map(Number);
      const candidate = zonedDateTimeToUtc(dateKey, h, m, tz);
      if (!candidate || candidate.getTime() <= baseMs + 5 * 60_000) continue;
      const iso = candidate.toISOString();
      if (seen.has(iso)) continue;
      seen.add(iso);
      results.push({ iso, windowLabel: win.label });
      if (results.length >= count) break;
    }
  }
  return results.sort((a, b) => a.iso.localeCompare(b.iso)).slice(0, count);
}

/** Converts a local YYYY-MM-DD + HH:MM in an IANA timezone to a UTC Date (handles DST cleanly via two-step refinement). */
export function zonedDateTimeToUtc(dateKey: string, hour: number, minute: number, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const tz = safeTimeZone(timeZone);
  const desiredUtcWall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = desiredUtcWall;
  for (let i = 0; i < 3; i += 1) {
    const actualParts = getLocalDateParts(new Date(guess), tz);
    const [ay, am, ad] = actualParts.dateKey.split('-').map(Number);
    const actualWall = Date.UTC(ay, am - 1, ad, actualParts.hour, actualParts.minute, 0, 0);
    const diff = desiredUtcWall - actualWall;
    if (diff === 0) break;
    guess += diff;
  }
  const resolved = new Date(guess);
  return Number.isNaN(resolved.getTime()) ? null : resolved;
}

export function classifyScheduleSlot(
  slot: Pick<PublicationScheduleSlot, 'estimatedPublishAt' | 'actualPublishedAt' | 'status'>,
  config: Pick<SchedulingConfig, 'defaultTimezone' | 'onTimeMode' | 'onTimeEarlyGraceMinutes' | 'onTimeLateGraceMinutes'>,
  now: Date = new Date(),
): { classification: TimelinessClassification; varianceMinutes: number | null } {
  if (slot.status === 'cancelled') {
    return { classification: 'cancelled', varianceMinutes: null };
  }
  const estMs = Date.parse(slot.estimatedPublishAt);
  if (Number.isNaN(estMs)) {
    return { classification: 'upcoming', varianceMinutes: null };
  }

  if (slot.actualPublishedAt) {
    const actMs = Date.parse(slot.actualPublishedAt);
    if (!Number.isNaN(actMs)) {
      const varianceMinutes = Math.round((actMs - estMs) / 60_000);
      if (config.onTimeMode === 'same_day') {
        const tz = safeTimeZone(config.defaultTimezone);
        const estDay = formatLocalDateKey(new Date(estMs), tz);
        const actDay = formatLocalDateKey(new Date(actMs), tz);
        if (actDay < estDay) return { classification: 'early', varianceMinutes };
        if (actDay > estDay) return { classification: 'late', varianceMinutes };
        return { classification: 'on_time', varianceMinutes };
      }
      if (varianceMinutes < -Math.abs(config.onTimeEarlyGraceMinutes)) {
        return { classification: 'early', varianceMinutes };
      }
      if (varianceMinutes > Math.abs(config.onTimeLateGraceMinutes)) {
        return { classification: 'late', varianceMinutes };
      }
      return { classification: 'on_time', varianceMinutes };
    }
  }

  if (slot.status === 'blocked') return { classification: 'blocked', varianceMinutes: null };
  if (slot.status === 'failed') return { classification: 'failed', varianceMinutes: null };

  const nowMs = now.getTime();
  if (config.onTimeMode === 'same_day') {
    const tz = safeTimeZone(config.defaultTimezone);
    const estDay = formatLocalDateKey(new Date(estMs), tz);
    const nowDay = formatLocalDateKey(now, tz);
    return { classification: nowDay > estDay ? 'overdue' : 'upcoming', varianceMinutes: null };
  }
  const lateThresholdMs = estMs + Math.abs(config.onTimeLateGraceMinutes) * 60_000;
  return { classification: nowMs > lateThresholdMs ? 'overdue' : 'upcoming', varianceMinutes: null };
}

export function formatVariance(varianceMinutes: number | null): string {
  if (varianceMinutes === null) return '—';
  if (varianceMinutes === 0) return 'Exact';
  const abs = Math.abs(varianceMinutes);
  const suffix = varianceMinutes < 0 ? 'early' : 'late';
  if (abs < 60) return `${abs}m ${suffix}`;
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m ${suffix}` : `${hours}h ${suffix}`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h ${suffix}` : `${days}d ${suffix}`;
}

export function formatSignedVarianceShort(varianceMinutes: number | null): string {
  if (varianceMinutes === null) return '—';
  if (varianceMinutes === 0) return '0m';
  const sign = varianceMinutes > 0 ? '+' : '-';
  const abs = Math.abs(varianceMinutes);
  if (abs < 60) return `${sign}${abs}m`;
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  if (hours < 24) return mins > 0 ? `${sign}${hours}h${mins}m` : `${sign}${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${sign}${days}d${remH}h` : `${sign}${days}d`;
}

/** ISO Monday week start YYYY-MM-DD in given timezone. */
export function startOfWeekKey(date: Date, timeZone: string): string {
  const { dateKey, dayOfWeek } = getLocalDateParts(date, timeZone);
  const [y, m, d] = dateKey.split('-').map(Number);
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(Date.UTC(y, m - 1, d + mondayOffset));
  return monday.toISOString().slice(0, 10);
}

function formatWeekLabel(weekStartIso: string): string {
  const [y, m, d] = weekStartIso.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function computeTimelinessReport(
  slots: PublicationScheduleSlot[],
  config: SchedulingConfig,
  topics: TopicItem[],
  pillars: ContentPillar[],
  options: { now?: Date; weeksToShow?: number } = {},
): TimelinessReport {
  const now = options.now ?? new Date();
  const weeksToShow = options.weeksToShow ?? 8;
  const tz = safeTimeZone(config.defaultTimezone);

  const topicMap = new Map(topics.map((t) => [t.id, t]));
  const pillarMap = new Map(pillars.map((p) => [p.id, p]));

  const activeSlots = slots.filter((s) => s.status !== 'cancelled');
  const evaluatedSlots: EvaluatedScheduleSlot[] = activeSlots.map((slot) => {
    const { classification, varianceMinutes } = classifyScheduleSlot(slot, config, now);
    const topic = topicMap.get(slot.topicId);
    const pillar = topic ? pillarMap.get(topic.pillarId) : undefined;
    return {
      ...slot,
      classification,
      varianceMinutes,
      topicCode: topic?.topicCode ?? String(slot.topicId).padStart(3, '0'),
      topicTitle: topic?.title ?? `Topic #${slot.topicId}`,
      pillarId: topic?.pillarId ?? null,
      pillarCode: pillar?.code ?? '—',
      pillarName: pillar?.name ?? 'Unassigned',
    };
  });

  let earlyCount = 0;
  let onTimeCount = 0;
  let lateCount = 0;
  let overdueCount = 0;
  let upcomingCount = 0;
  let blockedCount = 0;
  let failedCount = 0;

  const publishedSlots: EvaluatedScheduleSlot[] = [];

  for (const s of evaluatedSlots) {
    if (s.classification === 'early') { earlyCount += 1; publishedSlots.push(s); }
    else if (s.classification === 'on_time') { onTimeCount += 1; publishedSlots.push(s); }
    else if (s.classification === 'late') { lateCount += 1; publishedSlots.push(s); }
    else if (s.classification === 'overdue') overdueCount += 1;
    else if (s.classification === 'upcoming') upcomingCount += 1;
    else if (s.classification === 'blocked') blockedCount += 1;
    else if (s.classification === 'failed') failedCount += 1;
  }

  const totalPublished = publishedSlots.length;
  const metDeadlineCount = earlyCount + onTimeCount;
  const onTimeRatePct = totalPublished > 0 ? Math.round((metDeadlineCount / totalPublished) * 1000) / 10 : null;
  const strictOnTimeRatePct = totalPublished > 0 ? Math.round((onTimeCount / totalPublished) * 1000) / 10 : null;

  const variances = publishedSlots
    .map((s) => s.varianceMinutes)
    .filter((v): v is number => typeof v === 'number');
  const lateVariances = publishedSlots
    .filter((s) => s.classification === 'late' && typeof s.varianceMinutes === 'number')
    .map((s) => s.varianceMinutes as number);

  const avgVarianceMinutes = variances.length > 0
    ? Math.round(variances.reduce((sum, v) => sum + v, 0) / variances.length)
    : null;
  const medianVarianceMinutes = median(variances);
  const avgLateMinutes = lateVariances.length > 0
    ? Math.round(lateVariances.reduce((sum, v) => sum + v, 0) / lateVariances.length)
    : null;

  // Streaks ordered by actual publication time ascending
  const orderedPublished = [...publishedSlots].sort((a, b) =>
    (a.actualPublishedAt ?? a.estimatedPublishAt).localeCompare(b.actualPublishedAt ?? b.estimatedPublishAt),
  );
  let longestOnTimeStreak = 0;
  let running = 0;
  for (const s of orderedPublished) {
    if (s.classification === 'early' || s.classification === 'on_time') {
      running += 1;
      if (running > longestOnTimeStreak) longestOnTimeStreak = running;
    } else {
      running = 0;
    }
  }
  const currentOnTimeStreak = running;

  // Weekly cadence trend (last `weeksToShow` weeks ending with current week)
  const currentWeekKey = startOfWeekKey(now, tz);
  const [cwY, cwM, cwD] = currentWeekKey.split('-').map(Number);
  const weekKeys: string[] = [];
  for (let i = weeksToShow - 1; i >= 0; i -= 1) {
    const dt = new Date(Date.UTC(cwY, cwM - 1, cwD - i * 7));
    weekKeys.push(dt.toISOString().slice(0, 10));
  }
  const weekBuckets = new Map<string, WeeklyCadencePoint>();
  for (const wk of weekKeys) {
    weekBuckets.set(wk, {
      weekStart: wk,
      label: formatWeekLabel(wk),
      planned: 0,
      published: 0,
      onTime: 0,
      target: config.weeklyCadenceTarget,
    });
  }
  for (const s of evaluatedSlots) {
    const estWeek = startOfWeekKey(new Date(s.estimatedPublishAt), tz);
    const plannedBucket = weekBuckets.get(estWeek);
    if (plannedBucket) plannedBucket.planned += 1;
    if (s.actualPublishedAt) {
      const actWeek = startOfWeekKey(new Date(s.actualPublishedAt), tz);
      const pubBucket = weekBuckets.get(actWeek);
      if (pubBucket) {
        pubBucket.published += 1;
        if (s.classification === 'early' || s.classification === 'on_time') pubBucket.onTime += 1;
      }
    }
  }
  const weeklyCadenceTrend = weekKeys.map((wk) => weekBuckets.get(wk)!);
  const currentWeekBucket = weekBuckets.get(currentWeekKey);

  // Variance trend (last 20 published items chronologically)
  const varianceTrend: VarianceTrendPoint[] = orderedPublished.slice(-20).map((s) => {
    const dt = new Date(s.actualPublishedAt ?? s.estimatedPublishAt);
    return {
      scheduleId: s.id,
      date: dt.toISOString(),
      label: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: tz }).format(dt),
      topicCode: `#${s.topicCode}`,
      platform: PLATFORM_LABELS[s.platformId ?? 'topic'],
      varianceMinutes: s.varianceMinutes ?? 0,
      classification: s.classification,
    };
  });

  // Breakdown by platform
  const platformKeys: Array<PublishPlatformId | 'topic'> = ['youtube', 'tiktok', 'instagram', 'facebook', 'topic'];
  const byPlatform: PlatformTimelinessBreakdown[] = platformKeys
    .map((key) => {
      const group = evaluatedSlots.filter((s) => (s.platformId ?? 'topic') === key);
      const early = group.filter((s) => s.classification === 'early').length;
      const onTime = group.filter((s) => s.classification === 'on_time').length;
      const late = group.filter((s) => s.classification === 'late').length;
      const overdue = group.filter((s) => s.classification === 'overdue').length;
      const published = early + onTime + late;
      const groupVars = group.map((s) => s.varianceMinutes).filter((v): v is number => typeof v === 'number');
      return {
        key,
        label: PLATFORM_LABELS[key],
        total: group.length,
        published,
        early,
        onTime,
        late,
        overdue,
        onTimeRatePct: published > 0 ? Math.round(((early + onTime) / published) * 1000) / 10 : null,
        avgVarianceMinutes: groupVars.length > 0
          ? Math.round(groupVars.reduce((acc, v) => acc + v, 0) / groupVars.length)
          : null,
      };
    })
    .filter((row) => row.total > 0);

  // Breakdown by pillar
  const pillarGroups = new Map<number, EvaluatedScheduleSlot[]>();
  for (const s of evaluatedSlots) {
    if (s.pillarId === null) continue;
    const arr = pillarGroups.get(s.pillarId) ?? [];
    arr.push(s);
    pillarGroups.set(s.pillarId, arr);
  }
  const byPillar: PillarTimelinessBreakdown[] = Array.from(pillarGroups.entries())
    .map(([pillarId, group]) => {
      const p = pillarMap.get(pillarId);
      const early = group.filter((s) => s.classification === 'early').length;
      const onTime = group.filter((s) => s.classification === 'on_time').length;
      const late = group.filter((s) => s.classification === 'late').length;
      const overdue = group.filter((s) => s.classification === 'overdue').length;
      const published = early + onTime + late;
      const groupVars = group.map((s) => s.varianceMinutes).filter((v): v is number => typeof v === 'number');
      return {
        pillarId,
        pillarCode: p?.code ?? `P${pillarId}`,
        pillarName: p?.name ?? `Pillar ${pillarId}`,
        total: group.length,
        published,
        early,
        onTime,
        late,
        overdue,
        onTimeRatePct: published > 0 ? Math.round(((early + onTime) / published) * 1000) / 10 : null,
        avgVarianceMinutes: groupVars.length > 0
          ? Math.round(groupVars.reduce((acc, v) => acc + v, 0) / groupVars.length)
          : null,
      };
    })
    .sort((a, b) => b.total - a.total);

  return {
    totalScheduled: evaluatedSlots.length,
    totalPublished,
    earlyCount,
    onTimeCount,
    lateCount,
    overdueCount,
    upcomingCount,
    blockedCount,
    failedCount,
    onTimeRatePct,
    strictOnTimeRatePct,
    avgVarianceMinutes,
    medianVarianceMinutes,
    avgLateMinutes,
    currentOnTimeStreak,
    longestOnTimeStreak,
    weeklyCadenceTarget: config.weeklyCadenceTarget,
    currentWeekPublished: currentWeekBucket?.published ?? 0,
    currentWeekScheduled: currentWeekBucket?.planned ?? 0,
    weeklyCadenceTrend,
    varianceTrend,
    byPlatform,
    byPillar,
    evaluatedSlots,
  };
}
