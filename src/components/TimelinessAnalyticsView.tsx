import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Flame,
  Pencil,
  TrendingUp,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type {
  EvaluatedScheduleSlot,
  PublicationScheduleSlot,
  SchedulingConfig,
  TimelinessClassification,
} from '../types/calendar';
import type { ContentPillar, TopicItem } from '../types/pipeline';
import {
  computeTimelinessReport,
  formatSignedVarianceShort,
  formatVariance,
} from '../utils/timelinessMetrics';
import { Gauge } from './aicanvas/andromeda/components/Gauge';

const CLASSIFICATION_BADGE: Record<TimelinessClassification, { label: string; cls: string }> = {
  early: { label: 'Early', cls: 'ember-badge-info' },
  on_time: { label: 'On Time', cls: 'ember-badge-success' },
  late: { label: 'Late', cls: 'ember-badge-warning' },
  overdue: { label: 'Overdue', cls: 'ember-badge-error' },
  upcoming: { label: 'Upcoming', cls: 'ember-badge-neutral' },
  blocked: { label: 'Blocked', cls: 'ember-badge-error' },
  failed: { label: 'Failed', cls: 'ember-badge-error' },
  cancelled: { label: 'Cancelled', cls: 'ember-badge-neutral' },
};

const PLATFORM_BAR_COLOR: Record<string, string> = {
  tiktok: 'var(--color-primary)',
  instagram: 'var(--color-tertiary)',
  youtube: 'var(--color-secondary)',
  facebook: 'var(--color-outline)',
  topic: 'var(--color-primary-strong)',
};

interface TimelinessAnalyticsViewProps {
  slots: PublicationScheduleSlot[];
  config: SchedulingConfig;
  topics: TopicItem[];
  pillars: ContentPillar[];
  onEditSlot: (slot: PublicationScheduleSlot) => void;
  onOpenTopicStage5?: (topicId: number) => void;
}

export function TimelinessAnalyticsView({
  slots,
  config,
  topics,
  pillars,
  onEditSlot,
  onOpenTopicStage5,
}: TimelinessAnalyticsViewProps) {
  const [rangeDays, setRangeDays] = useState<'30' | '90' | 'all'>('90');
  const [platformFilter, setPlatformFilter] = useState<PublishPlatformId | 'topic' | 'all'>('all');
  const [pillarFilter, setPillarFilter] = useState<number | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'attention' | 'upcoming'>('all');

  const topicPillarMap = useMemo(() => new Map(topics.map((t) => [t.id, t.pillarId])), [topics]);

  const filteredSlots = useMemo(() => {
    const cutoffMs = rangeDays === 'all' ? 0 : Date.now() - Number(rangeDays) * 86_400_000;
    return slots.filter((s) => {
      if (cutoffMs > 0) {
        const refMs = Date.parse(s.actualPublishedAt ?? s.estimatedPublishAt);
        if (Number.isFinite(refMs) && refMs < cutoffMs) return false;
      }
      if (platformFilter !== 'all') {
        if (platformFilter === 'topic' && s.platformId !== null) return false;
        if (platformFilter !== 'topic' && s.platformId !== platformFilter) return false;
      }
      if (pillarFilter !== 'all' && topicPillarMap.get(s.topicId) !== pillarFilter) return false;
      return true;
    });
  }, [slots, rangeDays, platformFilter, pillarFilter, topicPillarMap]);

  const report = useMemo(
    () => computeTimelinessReport(filteredSlots, config, topics, pillars, { weeksToShow: rangeDays === '30' ? 5 : 8 }),
    [filteredSlots, config, topics, pillars, rangeDays],
  );

  const ledgerRows = useMemo<EvaluatedScheduleSlot[]>(() => {
    return report.evaluatedSlots
      .filter((row) => {
        if (statusFilter === 'published') return Boolean(row.actualPublishedAt);
        if (statusFilter === 'attention') {
          return row.classification === 'overdue' || row.classification === 'blocked' || row.classification === 'failed' || row.classification === 'late';
        }
        if (statusFilter === 'upcoming') return row.classification === 'upcoming';
        return true;
      })
      .sort((a, b) => b.estimatedPublishAt.localeCompare(a.estimatedPublishAt));
  }, [report.evaluatedSlots, statusFilter]);

  const gaugeVariant =
    report.onTimeRatePct === null
      ? 'accent'
      : report.onTimeRatePct >= 80
        ? 'accent'
        : report.onTimeRatePct >= 60
          ? 'warning'
          : 'fault';

  const distTotal = Math.max(
    1,
    report.earlyCount + report.onTimeCount + report.lateCount + report.overdueCount + report.blockedCount + report.failedCount,
  );
  const attentionTotal = report.overdueCount + report.blockedCount + report.failedCount;

  return (
    <div className="space-y-5">
      {/* Filter Controls */}
      <div className="ember-card p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-0.5 text-xs font-medium">
            {([
              ['30', 'Last 30d'],
              ['90', 'Last 90d'],
              ['all', 'All time'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setRangeDays(val)}
                className={`px-2.5 py-1 rounded-[var(--radius-sm)] cursor-pointer transition-colors ${
                  rangeDays === val
                    ? 'bg-[var(--color-surface)] text-[var(--color-on-surface)] shadow-[var(--shadow-1)]'
                    : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter analytics by platform"
            className="field-input w-auto py-1.5 text-xs"
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value as PublishPlatformId | 'topic' | 'all')}
          >
            <option value="all">All platforms</option>
            <option value="topic">Primary topic targets</option>
            <option value="youtube">YouTube Shorts</option>
            <option value="tiktok">TikTok</option>
            <option value="instagram">Instagram Reels</option>
            <option value="facebook">Facebook Reels</option>
          </select>

          <select
            aria-label="Filter analytics by pillar"
            className="field-input w-auto py-1.5 text-xs"
            value={pillarFilter === 'all' ? 'all' : String(pillarFilter)}
            onChange={(e) => setPillarFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          >
            <option value="all">All pillars</option>
            {pillars.filter((p) => !p.archived).map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} · {p.name}
              </option>
            ))}
          </select>
        </div>

        <p className="text-xs text-[var(--color-on-surface-variant)] ember-data">
          Grace rule:{' '}
          {config.onTimeMode === 'same_day'
            ? `Same calendar day (${config.defaultTimezone})`
            : `-${config.onTimeEarlyGraceMinutes}m / +${config.onTimeLateGraceMinutes}m`}
        </p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3.5">
        <div className="ember-card p-4 flex items-center gap-3.5">
          <Gauge
            value={report.onTimeRatePct ?? 0}
            max={100}
            size="sm"
            variant={gaugeVariant}
            unit="%"
            label="ON TIME"
          />
          <div className="min-w-0">
            <p className="ember-overline text-[var(--color-on-surface-variant)]">On-Time Rate</p>
            <p className="text-sm font-semibold text-[var(--color-on-surface)] ember-data mt-0.5">
              {report.onTimeRatePct === null ? 'No data yet' : `${report.earlyCount + report.onTimeCount}/${report.totalPublished} met target`}
            </p>
            {report.strictOnTimeRatePct !== null && (
              <p className="text-[11px] text-[var(--color-on-surface-variant)] ember-data">
                Strict band: {report.strictOnTimeRatePct}%
              </p>
            )}
          </div>
        </div>

        <div className="ember-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="ember-overline text-[var(--color-on-surface-variant)]">Avg Variance</p>
            <Clock className="size-4 text-[var(--color-tertiary)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {formatSignedVarianceShort(report.avgVarianceMinutes)}
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
            Median: {formatSignedVarianceShort(report.medianVarianceMinutes)}
            {report.avgLateMinutes !== null ? ` · Late avg: +${report.avgLateMinutes}m` : ''}
          </p>
        </div>

        <div className="ember-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="ember-overline text-[var(--color-on-surface-variant)]">Weekly Cadence</p>
            <TrendingUp className="size-4 text-[var(--color-primary-strong)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {report.currentWeekPublished}
            <span className="text-sm font-normal text-[var(--color-on-surface-variant)]"> / {report.weeklyCadenceTarget}</span>
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
            {report.currentWeekScheduled} planned this week
          </p>
        </div>

        <div className="ember-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="ember-overline text-[var(--color-on-surface-variant)]">On-Time Streak</p>
            <Flame className="size-4 text-[var(--color-primary)]" />
          </div>
          <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
            {report.currentOnTimeStreak}
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
            Best streak: {report.longestOnTimeStreak}
          </p>
        </div>

        <div className="ember-card p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="ember-overline text-[var(--color-on-surface-variant)]">Attention Needed</p>
            <AlertTriangle className={`size-4 ${attentionTotal > 0 ? 'text-[var(--color-error)]' : 'text-[var(--color-success)]'}`} />
          </div>
          <p className={`mt-2 text-2xl font-bold ember-data ${attentionTotal > 0 ? 'text-[var(--color-error)]' : 'text-[var(--color-success)]'}`}>
            {attentionTotal}
          </p>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
            {report.overdueCount} overdue · {report.blockedCount + report.failedCount} auto-publish
          </p>
        </div>
      </div>

      {/* Outcome Distribution Bar */}
      <div className="ember-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Publication Timeliness Distribution</h3>
          <div className="flex flex-wrap items-center gap-3 text-xs ember-data">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-[var(--color-tertiary)]" />
              Early ({report.earlyCount})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-[var(--color-success)]" />
              On Time ({report.onTimeCount})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-[var(--color-on-warning-container)]" />
              Late ({report.lateCount})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-[var(--color-error)]" />
              Overdue / Blocked ({attentionTotal})
            </span>
            <span className="inline-flex items-center gap-1.5 text-[var(--color-on-surface-variant)]">
              Upcoming ({report.upcomingCount})
            </span>
          </div>
        </div>
        <div className="h-3 rounded-full overflow-hidden bg-[var(--color-surface-container)] flex">
          {report.earlyCount > 0 && (
            <div style={{ width: `${(report.earlyCount / distTotal) * 100}%` }} className="bg-[var(--color-tertiary)] h-full" />
          )}
          {report.onTimeCount > 0 && (
            <div style={{ width: `${(report.onTimeCount / distTotal) * 100}%` }} className="bg-[var(--color-success)] h-full" />
          )}
          {report.lateCount > 0 && (
            <div style={{ width: `${(report.lateCount / distTotal) * 100}%` }} className="bg-[var(--color-on-warning-container)] h-full" />
          )}
          {attentionTotal > 0 && (
            <div style={{ width: `${(attentionTotal / distTotal) * 100}%` }} className="bg-[var(--color-error)] h-full" />
          )}
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Weekly Cadence Adherence */}
        <section className="ember-card p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Weekly Cadence vs. Target</h3>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              Planned vs. published slots each week compared to your weekly target of {report.weeklyCadenceTarget}.
            </p>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={report.weeklyCadenceTrend} margin={{ top: 10, right: 12, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-outline-variant)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--color-on-surface-variant)' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--color-on-surface-variant)' }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--color-surface)',
                    borderColor: 'var(--color-outline-variant)',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <ReferenceLine
                  y={report.weeklyCadenceTarget}
                  stroke="var(--color-primary)"
                  strokeDasharray="4 4"
                  label={{ value: `Goal (${report.weeklyCadenceTarget})`, fill: 'var(--color-primary-strong)', fontSize: 11, position: 'insideTopRight' }}
                />
                <Bar dataKey="planned" name="Planned" fill="var(--color-outline-variant)" radius={[4, 4, 0, 0]} />
                <Bar dataKey="published" name="Published" fill="var(--color-tertiary)" radius={[4, 4, 0, 0]} />
                <Line type="monotone" dataKey="onTime" name="Met Target" stroke="var(--color-success)" strokeWidth={2} dot={{ r: 3 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Variance Trend */}
        <section className="ember-card p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Schedule Variance Trend (Minutes)</h3>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              Negative values published ahead of schedule; positive values published past estimated time.
            </p>
          </div>
          {report.varianceTrend.length === 0 ? (
            <div className="h-60 flex flex-col items-center justify-center text-center text-xs text-[var(--color-on-surface-variant)] gap-2">
              <CalendarClock className="size-7 opacity-40" />
              <p>No published slots with actual timestamps yet. Publish via Stage 5 or log actual publish times to see variance trends.</p>
            </div>
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={report.varianceTrend} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-outline-variant)" vertical={false} />
                  <XAxis dataKey="topicCode" tick={{ fontSize: 11, fill: 'var(--color-on-surface-variant)' }} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--color-on-surface-variant)' }} unit="m" />
                  <Tooltip
                    formatter={(val) => [formatVariance(Number(val)), 'Variance']}
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      borderColor: 'var(--color-outline-variant)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <ReferenceLine y={0} stroke="var(--color-outline)" />
                  <Bar dataKey="varianceMinutes" name="Variance" radius={[4, 4, 4, 4]}>
                    {report.varianceTrend.map((pt) => (
                      <Cell
                        key={pt.scheduleId}
                        fill={
                          pt.classification === 'early'
                            ? 'var(--color-tertiary)'
                            : pt.classification === 'on_time'
                              ? 'var(--color-success)'
                              : 'var(--color-primary)'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      {/* Breakdown by Platform & Pillar */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <section className="ember-card p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Timeliness by Platform</h3>
          {report.byPlatform.length === 0 ? (
            <p className="text-xs text-[var(--color-on-surface-variant)]">Schedule outputs to compare timeliness across platforms.</p>
          ) : (
            <div className="space-y-3">
              {report.byPlatform.map((row) => (
                <div key={row.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[var(--color-on-surface)]">{row.label}</span>
                    <span className="ember-data text-[var(--color-on-surface-variant)]">
                      {row.onTimeRatePct === null ? 'Pending' : `${row.onTimeRatePct}% on-time`} · Avg {formatSignedVarianceShort(row.avgVarianceMinutes)} · {row.published}/{row.total} pub
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[var(--color-surface-container)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${row.onTimeRatePct ?? 0}%`,
                        backgroundColor: PLATFORM_BAR_COLOR[row.key] ?? 'var(--color-primary)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ember-card p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Timeliness by Content Pillar</h3>
          {report.byPillar.length === 0 ? (
            <p className="text-xs text-[var(--color-on-surface-variant)]">No pillar data in the selected range.</p>
          ) : (
            <div className="space-y-3">
              {report.byPillar.map((row) => (
                <div key={row.pillarId} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[var(--color-on-surface)] truncate">
                      <span className="ember-data text-[var(--color-primary-strong)] mr-1">{row.pillarCode}</span>
                      {row.pillarName}
                    </span>
                    <span className="ember-data text-[var(--color-on-surface-variant)] shrink-0">
                      {row.onTimeRatePct === null ? 'Pending' : `${row.onTimeRatePct}% on-time`} · Avg {formatSignedVarianceShort(row.avgVarianceMinutes)}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[var(--color-surface-container)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--color-success)] transition-all"
                      style={{ width: `${row.onTimeRatePct ?? 0}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Planned vs Actual Ledger Table */}
      <section className="ember-card overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--color-outline-variant)] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Planned vs. Actual Publication Ledger</h3>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              Compare estimated vs. actual publish times and log manual overrides for direct/external posts.
            </p>
          </div>
          <div className="inline-flex rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-0.5 text-xs">
            {([
              ['all', `All (${report.evaluatedSlots.length})`],
              ['published', `Published (${report.totalPublished})`],
              ['attention', `Late / Overdue (${report.lateCount + attentionTotal})`],
              ['upcoming', `Upcoming (${report.upcomingCount})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-2.5 py-1 rounded-[var(--radius-sm)] cursor-pointer font-medium ${
                  statusFilter === key
                    ? 'bg-[var(--color-surface)] text-[var(--color-on-surface)] shadow-[var(--shadow-1)]'
                    : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--color-surface-container-low)] text-[var(--color-on-surface-variant)] uppercase tracking-wider text-[11px] border-b border-[var(--color-outline-variant)]">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Topic</th>
                <th className="px-4 py-2.5 font-semibold">Platform</th>
                <th className="px-4 py-2.5 font-semibold">Estimated</th>
                <th className="px-4 py-2.5 font-semibold">Actual</th>
                <th className="px-4 py-2.5 font-semibold">Variance</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-outline-variant)]">
              {ledgerRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-[var(--color-on-surface-variant)]">
                    No publication schedule entries match this filter.
                  </td>
                </tr>
              ) : (
                ledgerRows.map((row) => {
                  const badge = CLASSIFICATION_BADGE[row.classification];
                  return (
                    <tr key={row.id} className="hover:bg-[var(--color-surface-container-low)]/60">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[var(--color-on-surface)]">
                          <span className="ember-data text-[var(--color-primary-strong)] mr-1.5">#{row.topicCode}</span>
                          {row.topicTitle}
                        </div>
                        <div className="text-[11px] text-[var(--color-on-surface-variant)]">{row.pillarCode} · {row.pillarName}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="ember-badge ember-badge-neutral">{row.platformId ?? 'All platforms'}</span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap ember-data text-[var(--color-on-surface)]">
                        {new Date(row.estimatedPublishAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap ember-data">
                        {row.actualPublishedAt ? (
                          <div>
                            <span className="text-[var(--color-on-surface)] inline-flex items-center gap-1">
                              <CheckCircle2 className="size-3 text-[var(--color-success)]" />
                              {new Date(row.actualPublishedAt).toLocaleString(undefined, {
                                month: 'short',
                                day: 'numeric',
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                            </span>
                            {row.actualSource && (
                              <span className="block text-[10px] text-[var(--color-on-surface-variant)]">
                                via {row.actualSource.replace('_', ' ')}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[var(--color-on-surface-variant)]">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap ember-data font-medium text-[var(--color-on-surface)]">
                        {formatVariance(row.varianceMinutes)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`ember-badge ${badge.cls}`}>{badge.label}</span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onEditSlot(row)}
                            className="btn btn-outline btn-sm text-[11px]"
                          >
                            <Pencil className="size-3" />
                            {row.actualPublishedAt ? 'Edit' : 'Log actual'}
                          </button>
                          {onOpenTopicStage5 && (
                            <button
                              type="button"
                              onClick={() => onOpenTopicStage5(row.topicId)}
                              className="btn btn-outline btn-sm text-[11px]"
                            >
                              Stage 5
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
