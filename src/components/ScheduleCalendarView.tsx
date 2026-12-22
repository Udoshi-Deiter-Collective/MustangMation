import { useMemo, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calendar as CalendarIcon,
  CalendarDays,
  CalendarOff,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  Link2,
  ListChecks,
  Plus,
  RefreshCw,
  Send,
  Zap,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type {
  EvaluatedScheduleSlot,
  ExternalCalendarEvent,
  PublicationScheduleSlot,
  TimelinessClassification,
} from '../types/calendar';
import type { ContentPillar, ProductionRun, TopicItem } from '../types/pipeline';
import type { UseScheduleState } from '../hooks/useSchedule';
import {
  computeTimelinessReport,
  findBlackoutMatch,
  formatVariance,
} from '../utils/timelinessMetrics';
import { pushErrorToast, pushToast } from '../utils/toast';
import { CalendarConnectionsDrawer } from './CalendarConnectionsDrawer';
import { ScheduleSlotDialog } from './ScheduleSlotDialog';
import { TimelinessAnalyticsView } from './TimelinessAnalyticsView';

type CalendarTab = 'month' | 'week' | 'agenda' | 'analytics';

const PLATFORM_SHORT: Record<PublishPlatformId, string> = {
  youtube: 'YT',
  tiktok: 'TT',
  instagram: 'IG',
  facebook: 'FB',
};

const WEEKDAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function slotChipStyle(classification: TimelinessClassification): string {
  switch (classification) {
    case 'on_time':
    case 'early':
      return 'border-[var(--color-success)]/45 bg-[var(--color-success-container)]/65 text-[var(--color-on-success-container)]';
    case 'late':
      return 'border-[var(--color-on-warning-container)]/40 bg-[var(--color-warning-container)]/75 text-[var(--color-on-warning-container)]';
    case 'overdue':
    case 'blocked':
    case 'failed':
      return 'border-[var(--color-error)]/45 bg-[var(--color-error-container)]/75 text-[var(--color-on-error-container)]';
    default:
      return 'border-[var(--color-primary-strong)]/35 bg-[var(--color-primary-container)]/75 text-[var(--color-on-primary-container)]';
  }
}

function buildMonthCells(anchor: Date): Date[] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const startOffset = first.getDay();
  const gridStart = new Date(anchor.getFullYear(), anchor.getMonth(), 1 - startOffset);
  return Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
}

function buildWeekDays(anchor: Date): Date[] {
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
  return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

interface ScheduleCalendarViewProps {
  schedule: UseScheduleState;
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  platformReadiness?: Record<PublishPlatformId, boolean>;
  isAdmin: boolean;
  onOpenCalendarAdmin?: () => void;
  onOpenTopicInStage: (topicId: number, stage: 1 | 2 | 3 | 4 | 5) => void;
}

export function ScheduleCalendarView({
  schedule,
  topics,
  pillars,
  runs,
  platformReadiness,
  isAdmin,
  onOpenCalendarAdmin,
  onOpenTopicInStage,
}: ScheduleCalendarViewProps) {
  const [tab, setTab] = useState<CalendarTab>('month');
  const [anchor, setAnchor] = useState<Date>(() => new Date());
  const [showExternal, setShowExternal] = useState(true);
  const [showQueueRail, setShowQueueRail] = useState(true);
  const [platformFilter, setPlatformFilter] = useState<PublishPlatformId | 'topic' | 'all'>('all');
  const [pillarFilter, setPillarFilter] = useState<number | 'all'>('all');
  const [showFullHours, setShowFullHours] = useState(false);

  // Dialog & Drawer state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSlot, setEditingSlot] = useState<PublicationScheduleSlot | null>(null);
  const [initialTopicId, setInitialTopicId] = useState<number | undefined>(undefined);
  const [initialDateIso, setInitialDateIso] = useState<string | undefined>(undefined);
  const [connectionsOpen, setConnectionsOpen] = useState(false);

  // Drag-and-drop state
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const todayKey = localDateKey(new Date());
  const activeTopics = useMemo(() => topics.filter((t) => !t.archived), [topics]);

  const report = useMemo(
    () => computeTimelinessReport(schedule.slots, schedule.config, topics, pillars),
    [schedule.slots, schedule.config, topics, pillars],
  );

  const visibleSlots = useMemo(() => {
    return report.evaluatedSlots.filter((s) => {
      if (platformFilter !== 'all') {
        if (platformFilter === 'topic' && s.platformId !== null) return false;
        if (platformFilter !== 'topic' && s.platformId !== platformFilter) return false;
      }
      if (pillarFilter !== 'all' && s.pillarId !== pillarFilter) return false;
      return true;
    });
  }, [report.evaluatedSlots, platformFilter, pillarFilter]);

  const conflictSlots = useMemo(
    () => visibleSlots.filter((s) => s.calendarLinks.some((l) => l.syncState === 'conflict')),
    [visibleSlots],
  );

  const scheduledTopicIds = useMemo(
    () => new Set(schedule.slots.filter((s) => s.status !== 'cancelled').map((s) => s.topicId)),
    [schedule.slots],
  );

  const unscheduledTopics = useMemo(() => {
    const rank = (t: TopicItem) => {
      const r = runs[t.id];
      if (t.status === 'published') return 5;
      if (r?.stage4?.masterRender?.filename) return 0; // Ready to publish!
      if (t.status === 'producing') return 1;
      if (t.status === 'storyboard') return 2;
      if (t.status === 'scripting') return 3;
      return 4;
    };
    return activeTopics
      .filter((t) => !scheduledTopicIds.has(t.id) && t.status !== 'published')
      .sort((a, b) => rank(a) - rank(b) || a.priority - b.priority);
  }, [activeTopics, scheduledTopicIds, runs]);

  const slotsByDay = useMemo(() => {
    const map = new Map<string, EvaluatedScheduleSlot[]>();
    for (const s of visibleSlots) {
      const key = localDateKey(new Date(s.estimatedPublishAt));
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }
    return map;
  }, [visibleSlots]);

  const externalByDay = useMemo(() => {
    const map = new Map<string, ExternalCalendarEvent[]>();
    if (!showExternal) return map;
    for (const ev of schedule.externalEvents) {
      const key = localDateKey(new Date(ev.startsAt));
      const arr = map.get(key) ?? [];
      arr.push(ev);
      map.set(key, arr);
    }
    return map;
  }, [schedule.externalEvents, showExternal]);

  const monthCells = useMemo(() => buildMonthCells(anchor), [anchor]);
  const weekDays = useMemo(() => buildWeekDays(anchor), [anchor]);
  const weekHours = useMemo(
    () => (showFullHours ? Array.from({ length: 24 }, (_, i) => i) : Array.from({ length: 17 }, (_, i) => i + 6)),
    [showFullHours],
  );

  const openCreateModal = (opts?: { topicId?: number; dateIso?: string }) => {
    setEditingSlot(null);
    setInitialTopicId(opts?.topicId);
    setInitialDateIso(opts?.dateIso);
    setDialogOpen(true);
  };

  const openEditModal = (slot: PublicationScheduleSlot) => {
    setEditingSlot(slot);
    setInitialTopicId(undefined);
    setInitialDateIso(undefined);
    setDialogOpen(true);
  };

  const shiftPeriod = (dir: -1 | 1) => {
    setAnchor((prev) =>
      tab === 'week'
        ? new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + dir * 7)
        : new Date(prev.getFullYear(), prev.getMonth() + dir, 1),
    );
  };

  const handleDragStartSlot = (e: DragEvent, slot: EvaluatedScheduleSlot) => {
    e.dataTransfer.setData('application/x-mm-slot-id', slot.id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragStartTopic = (e: DragEvent, topic: TopicItem) => {
    e.dataTransfer.setData('application/x-mm-topic-id', String(topic.id));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleDropOnDate = async (e: DragEvent, targetDay: Date, targetHour?: number) => {
    e.preventDefault();
    setDragOverKey(null);

    const draggedSlotId = e.dataTransfer.getData('application/x-mm-slot-id');
    const draggedTopicId = e.dataTransfer.getData('application/x-mm-topic-id');

    if (draggedSlotId) {
      const slot = schedule.slots.find((s) => s.id === draggedSlotId);
      if (!slot) return;
      const old = new Date(slot.estimatedPublishAt);
      const next = new Date(
        targetDay.getFullYear(),
        targetDay.getMonth(),
        targetDay.getDate(),
        targetHour !== undefined ? targetHour : old.getHours(),
        targetHour !== undefined ? 0 : old.getMinutes(),
      );
      try {
        const res = await schedule.updateSlot(slot.id, { estimatedPublishAt: next.toISOString() });
        pushToast(
          res.blackoutWarning ? `Rescheduled (Note: ${res.blackoutWarning}).` : 'Publication slot rescheduled.',
          'success',
        );
      } catch (err) {
        pushErrorToast(err, 'Could not reschedule publication slot.');
      }
      return;
    }

    if (draggedTopicId && /^\d+$/.test(draggedTopicId)) {
      const hour = targetHour !== undefined ? targetHour : 12;
      const dt = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), hour, 0);
      openCreateModal({ topicId: Number(draggedTopicId), dateIso: dt.toISOString() });
    }
  };

  const periodHeading =
    tab === 'week'
      ? `${weekDays[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${weekDays[6].toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
      : anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  // Agenda groupings
  const agendaGroups = useMemo(() => {
    const attention: EvaluatedScheduleSlot[] = [];
    const today: EvaluatedScheduleSlot[] = [];
    const upcoming: EvaluatedScheduleSlot[] = [];
    const published: EvaluatedScheduleSlot[] = [];
    for (const s of visibleSlots) {
      if (s.classification === 'overdue' || s.classification === 'blocked' || s.classification === 'failed') {
        attention.push(s);
      } else if (s.actualPublishedAt) {
        published.push(s);
      } else if (localDateKey(new Date(s.estimatedPublishAt)) === todayKey) {
        today.push(s);
      } else {
        upcoming.push(s);
      }
    }
    published.sort((a, b) => (b.actualPublishedAt ?? b.estimatedPublishAt).localeCompare(a.actualPublishedAt ?? a.estimatedPublishAt));
    return { attention, today, upcoming, published };
  }, [visibleSlots, todayKey]);

  const enabledConnectionsCount = schedule.connections.filter((c) => c.enabled).length;

  return (
    <div className="space-y-5">
      {/* Top Header & Primary Actions */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">Editorial Schedule &amp; Timeliness</p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Schedule &amp; Calendar
          </h1>
          <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
            Plan estimated publication dates across platforms, sync two-way with Google, Outlook &amp; iCal, and track actual delivery timeliness.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void schedule.refresh()}
            disabled={schedule.loading}
            className="btn btn-outline btn-sm"
            title="Refresh schedule and external calendar events"
          >
            <RefreshCw className={`size-3.5 ${schedule.loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setConnectionsOpen(true)}
            className="btn btn-outline btn-sm"
          >
            <Link2 className="size-3.5" />
            Calendars &amp; iCal
            <span className={`ember-badge ember-data min-h-[18px] px-1.5 text-[10px] ${enabledConnectionsCount > 0 ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
              {enabledConnectionsCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => openCreateModal()}
            className="btn btn-primary"
          >
            <Plus className="size-4" />
            Schedule publication
          </button>
        </div>
      </div>

      {/* Two-way Sync Conflict Alert Banner */}
      {conflictSlots.length > 0 && (
        <div className="ember-alert ember-alert-warning flex-wrap justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-sm">
                {conflictSlots.length} calendar reschedule conflict{conflictSlots.length === 1 ? '' : 's'} need review
              </p>
              <p className="mt-0.5">
                An event linked to your external Google or Outlook calendar was moved remotely. Click a flagged slot to keep Studio&apos;s time or accept the calendar move.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openEditModal(conflictSlots[0])}
            className="btn btn-outline btn-sm shrink-0"
          >
            Review first conflict
          </button>
        </div>
      )}

      {/* Compact Timeliness Summary Ribbon */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setTab('analytics')}
          className="ember-card p-3.5 text-left hover:border-[var(--color-primary-strong)]/40 transition-colors cursor-pointer"
        >
          <p className="ember-overline text-[var(--color-on-surface-variant)]">On-Time Rate</p>
          <p className="mt-1 text-xl font-bold ember-data text-[var(--color-on-surface)]">
            {report.onTimeRatePct === null ? '—' : `${report.onTimeRatePct}%`}
          </p>
          <p className="text-[11px] text-[var(--color-on-surface-variant)] ember-data">
            {report.totalPublished} published tracked
          </p>
        </button>

        <div className="ember-card p-3.5">
          <p className="ember-overline text-[var(--color-on-surface-variant)]">Upcoming Slots</p>
          <p className="mt-1 text-xl font-bold ember-data text-[var(--color-on-surface)]">{report.upcomingCount}</p>
          <p className="text-[11px] text-[var(--color-on-surface-variant)] ember-data">
            {schedule.slots.filter((s) => s.autoPublish && s.status === 'scheduled').length} with auto-publish
          </p>
        </div>

        <div className="ember-card p-3.5">
          <p className="ember-overline text-[var(--color-on-surface-variant)]">This Week&apos;s Cadence</p>
          <p className="mt-1 text-xl font-bold ember-data text-[var(--color-on-surface)]">
            {report.currentWeekPublished} / {report.weeklyCadenceTarget}
          </p>
          <p className="text-[11px] text-[var(--color-on-surface-variant)] ember-data">
            {report.currentWeekScheduled} scheduled this week
          </p>
        </div>

        <button
          type="button"
          onClick={() => setTab('agenda')}
          className="ember-card p-3.5 text-left hover:border-[var(--color-error)]/40 transition-colors cursor-pointer"
        >
          <p className="ember-overline text-[var(--color-on-surface-variant)]">Overdue / Blocked</p>
          <p className={`mt-1 text-xl font-bold ember-data ${report.overdueCount + report.blockedCount + report.failedCount > 0 ? 'text-[var(--color-error)]' : 'text-[var(--color-success)]'}`}>
            {report.overdueCount + report.blockedCount + report.failedCount}
          </p>
          <p className="text-[11px] text-[var(--color-on-surface-variant)] ember-data">
            {report.overdueCount} overdue · {report.blockedCount + report.failedCount} gate/error
          </p>
        </button>
      </div>

      {/* View Switcher & Toolbar */}
      <div className="ember-card p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-1 text-xs font-semibold">
          {([
            ['month', 'Month', CalendarIcon],
            ['week', 'Week', CalendarDays],
            ['agenda', 'Agenda', ListChecks],
            ['analytics', 'Timeliness Analytics', BarChart3],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                tab === id
                  ? 'bg-[var(--color-surface)] text-[var(--color-on-surface)] shadow-[var(--shadow-1)]'
                  : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
              }`}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>

        {(tab === 'month' || tab === 'week') && (
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setAnchor(new Date())} className="btn btn-outline btn-sm text-xs">
              Today
            </button>
            <div className="inline-flex items-center rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] overflow-hidden">
              <button
                type="button"
                onClick={() => shiftPeriod(-1)}
                aria-label="Previous period"
                className="p-1.5 hover:bg-[var(--color-surface-container)] cursor-pointer"
              >
                <ChevronLeft className="size-4" />
              </button>
              <span className="px-3 text-sm font-semibold text-[var(--color-on-surface)] min-w-[160px] text-center">
                {periodHeading}
              </span>
              <button
                type="button"
                onClick={() => shiftPeriod(1)}
                aria-label="Next period"
                className="p-1.5 hover:bg-[var(--color-surface-container)] cursor-pointer"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
          </div>
        )}

        {tab !== 'analytics' && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter calendar by platform"
              className="field-input w-auto py-1.5 text-xs"
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value as PublishPlatformId | 'topic' | 'all')}
            >
              <option value="all">All platforms</option>
              <option value="topic">Topic targets</option>
              <option value="youtube">YT Shorts</option>
              <option value="tiktok">TikTok</option>
              <option value="instagram">IG Reels</option>
              <option value="facebook">FB Reels</option>
            </select>

            <select
              aria-label="Filter calendar by pillar"
              className="field-input w-auto py-1.5 text-xs"
              value={pillarFilter === 'all' ? 'all' : String(pillarFilter)}
              onChange={(e) => setPillarFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            >
              <option value="all">All pillars</option>
              {pillars.filter((p) => !p.archived).map((p) => (
                <option key={p.id} value={p.id}>{p.code} · {p.name}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setShowExternal((v) => !v)}
              className={`btn btn-outline btn-sm text-xs ${showExternal ? 'border-[var(--color-tertiary)]/50' : ''}`}
            >
              {showExternal ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
              External ({schedule.externalEvents.length})
            </button>

            {(tab === 'month' || tab === 'week') && (
              <button
                type="button"
                onClick={() => setShowQueueRail((v) => !v)}
                className="btn btn-outline btn-sm text-xs"
              >
                Unscheduled ({unscheduledTopics.length})
              </button>
            )}
          </div>
        )}
      </div>

      {/* ── MAIN BODY ── */}
      {tab === 'analytics' ? (
        <TimelinessAnalyticsView
          slots={schedule.slots}
          config={schedule.config}
          topics={topics}
          pillars={pillars}
          onEditSlot={openEditModal}
          onOpenTopicStage5={(tid) => onOpenTopicInStage(tid, 5)}
        />
      ) : (
        <div className={`grid grid-cols-1 gap-4 ${showQueueRail && (tab === 'month' || tab === 'week') ? 'xl:grid-cols-[1fr_270px]' : ''}`}>
          {/* Calendar Canvas */}
          <div className="min-w-0">
            {/* MONTH VIEW */}
            {tab === 'month' && (
              <div className="ember-card overflow-hidden">
                <div className="grid grid-cols-7 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]">
                  {WEEKDAY_HEADERS.map((wd) => (
                    <div key={wd} className="px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                      {wd}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7 divide-x divide-y divide-[var(--color-outline-variant)]">
                  {monthCells.map((day) => {
                    const key = localDateKey(day);
                    const isCurrentMonth = day.getMonth() === anchor.getMonth();
                    const isToday = key === todayKey;
                    const daySlots = slotsByDay.get(key) ?? [];
                    const dayExt = externalByDay.get(key) ?? [];
                    const blackout = findBlackoutMatch(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12, 0), schedule.config);
                    const hasPreferred = schedule.config.preferredWindows.some((w) => w.daysOfWeek.includes(day.getDay()));
                    const isDragTarget = dragOverKey === key;

                    return (
                      <div
                        key={key}
                        onDragOver={(e) => { e.preventDefault(); setDragOverKey(key); }}
                        onDragLeave={() => setDragOverKey((k) => (k === key ? null : k))}
                        onDrop={(e) => void handleDropOnDate(e, day)}
                        className={`min-h-[124px] p-1.5 flex flex-col gap-1 transition-colors ${
                          !isCurrentMonth ? 'bg-[var(--color-surface-container-low)]/55 opacity-70' : 'bg-[var(--color-surface)]'
                        } ${blackout ? 'bg-[var(--color-warning-container)]/15' : ''} ${
                          isDragTarget ? 'ring-2 ring-inset ring-[var(--color-primary)] bg-[var(--color-primary-container)]/20' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 px-0.5">
                          <button
                            type="button"
                            onClick={() => openCreateModal({ dateIso: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12, 0).toISOString() })}
                            title={`Schedule on ${day.toLocaleDateString()}`}
                            className={`size-6 rounded-full text-xs font-semibold ember-data inline-flex items-center justify-center cursor-pointer transition-colors ${
                              isToday
                                ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                                : 'text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                            }`}
                          >
                            {day.getDate()}
                          </button>
                          <div className="flex items-center gap-1">
                            {blackout && (
                              <span
                                title={`${blackout.mode === 'block' ? 'Blocked' : 'Blackout'}: ${blackout.reason}`}
                                className={`inline-flex items-center ${blackout.mode === 'block' ? 'text-[var(--color-error)]' : 'text-[var(--color-on-warning-container)]'}`}
                              >
                                <CalendarOff className="size-3" />
                              </span>
                            )}
                            {hasPreferred && !blackout && (
                              <span
                                title="Preferred publish window day"
                                className="size-1.5 rounded-full bg-[var(--color-primary)]/50"
                              />
                            )}
                          </div>
                        </div>

                        {/* Pipeline Publication Slots */}
                        <div className="space-y-1 flex-1">
                          {daySlots.slice(0, 4).map((slot) => {
                            const hasConflict = slot.calendarLinks.some((l) => l.syncState === 'conflict');
                            const timeLabel = new Date(slot.estimatedPublishAt).toLocaleTimeString(undefined, {
                              hour: 'numeric',
                              minute: '2-digit',
                            });
                            return (
                              <button
                                key={slot.id}
                                type="button"
                                draggable
                                onDragStart={(e) => handleDragStartSlot(e, slot)}
                                onClick={() => openEditModal(slot)}
                                className={`w-full text-left px-1.5 py-1 rounded-[var(--radius-sm)] border text-[11px] leading-tight cursor-grab active:cursor-grabbing transition-opacity hover:opacity-90 ${slotChipStyle(slot.classification)}`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="ember-data font-semibold truncate">
                                    {timeLabel} · #{slot.topicCode}
                                    {slot.platformId ? ` ${PLATFORM_SHORT[slot.platformId]}` : ''}
                                  </span>
                                  <span className="inline-flex items-center gap-0.5 shrink-0">
                                    {slot.autoPublish && <Zap className="size-2.5" aria-label="Auto-publish" />}
                                    {hasConflict && <AlertTriangle className="size-2.5 text-[var(--color-error)]" />}
                                    {slot.actualPublishedAt && <CheckCircle2 className="size-2.5" />}
                                  </span>
                                </div>
                                <p className="truncate opacity-90">{slot.topicTitle}</p>
                              </button>
                            );
                          })}
                          {daySlots.length > 4 && (
                            <p className="text-[10px] font-medium text-[var(--color-on-surface-variant)] px-1 ember-data">
                              +{daySlots.length - 4} more slots
                            </p>
                          )}

                          {/* External Overlay Events */}
                          {dayExt.slice(0, 2).map((ev) => (
                            <div
                              key={ev.id}
                              title={`${ev.connectionLabel}: ${ev.title}`}
                              className="px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-dashed border-[var(--color-outline)]/45 bg-[var(--color-surface-container-low)] text-[10px] text-[var(--color-on-surface-variant)] truncate flex items-center gap-1"
                            >
                              <span className="size-1.5 rounded-full shrink-0" style={{ backgroundColor: ev.color }} />
                              <span className="truncate">{ev.title}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* WEEK VIEW */}
            {tab === 'week' && (
              <div className="ember-card overflow-hidden">
                <div className="px-3.5 py-2 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] flex items-center justify-between text-xs">
                  <span className="text-[var(--color-on-surface-variant)]">
                    Click any time slot to schedule, or drag cards across days &amp; hours.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowFullHours((v) => !v)}
                    className="btn btn-outline btn-sm text-[11px]"
                  >
                    {showFullHours ? 'Focus 6am–10pm' : 'Show all 24 hours'}
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <div className="min-w-[720px]">
                    {/* Day headers */}
                    <div className="grid grid-cols-[64px_repeat(7,1fr)] border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]">
                      <div className="p-2 text-[10px] text-[var(--color-on-surface-variant)] ember-data">TIME</div>
                      {weekDays.map((day) => {
                        const key = localDateKey(day);
                        const isToday = key === todayKey;
                        return (
                          <div key={key} className="p-2 text-center border-l border-[var(--color-outline-variant)]">
                            <span className="block text-[11px] text-[var(--color-on-surface-variant)] uppercase">
                              {WEEKDAY_HEADERS[day.getDay()]}
                            </span>
                            <span
                              className={`mt-0.5 inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold ember-data ${
                                isToday ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]' : 'text-[var(--color-on-surface)]'
                              }`}
                            >
                              {day.getDate()}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Hour rows */}
                    <div className="divide-y divide-[var(--color-outline-variant)]">
                      {weekHours.map((hour) => (
                        <div key={hour} className="grid grid-cols-[64px_repeat(7,1fr)] min-h-[56px]">
                          <div className="px-2 py-1.5 text-[11px] ember-data text-[var(--color-on-surface-variant)] text-right">
                            {hour === 0 ? '12 AM' : hour < 12 ? `${hour} AM` : hour === 12 ? '12 PM' : `${hour - 12} PM`}
                          </div>
                          {weekDays.map((day) => {
                            const key = localDateKey(day);
                            const cellKey = `${key}-${hour}`;
                            const hourSlots = (slotsByDay.get(key) ?? []).filter(
                              (s) => new Date(s.estimatedPublishAt).getHours() === hour,
                            );
                            const hourExt = (externalByDay.get(key) ?? []).filter(
                              (ev) => !ev.allDay && new Date(ev.startsAt).getHours() === hour,
                            );
                            const isPreferredHour = schedule.config.preferredWindows.some((w) => {
                              if (!w.daysOfWeek.includes(day.getDay())) return false;
                              const sh = Number(w.startTime.split(':')[0]);
                              const eh = Number(w.endTime.split(':')[0]);
                              return hour >= sh && hour <= eh;
                            });
                            return (
                              <div
                                key={cellKey}
                                onDragOver={(e) => { e.preventDefault(); setDragOverKey(cellKey); }}
                                onDragLeave={() => setDragOverKey((k) => (k === cellKey ? null : k))}
                                onDrop={(e) => void handleDropOnDate(e, day, hour)}
                                onClick={(e) => {
                                  if (e.target === e.currentTarget) {
                                    openCreateModal({
                                      dateIso: new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, 0).toISOString(),
                                    });
                                  }
                                }}
                                className={`border-l border-[var(--color-outline-variant)] p-1 space-y-1 cursor-pointer transition-colors ${
                                  isPreferredHour ? 'bg-[var(--color-primary-container)]/15' : ''
                                } ${dragOverKey === cellKey ? 'ring-2 ring-inset ring-[var(--color-primary)]' : 'hover:bg-[var(--color-surface-container-low)]/60'}`}
                              >
                                {hourSlots.map((slot) => (
                                  <button
                                    key={slot.id}
                                    type="button"
                                    draggable
                                    onDragStart={(e) => handleDragStartSlot(e, slot)}
                                    onClick={(e) => { e.stopPropagation(); openEditModal(slot); }}
                                    className={`w-full text-left px-1.5 py-1 rounded-[var(--radius-sm)] border text-[11px] leading-tight cursor-grab ${slotChipStyle(slot.classification)}`}
                                  >
                                    <div className="flex items-center justify-between gap-1 font-semibold ember-data">
                                      <span className="truncate">#{slot.topicCode} {slot.platformId ? PLATFORM_SHORT[slot.platformId] : ''}</span>
                                      {slot.autoPublish && <Zap className="size-2.5 shrink-0" />}
                                    </div>
                                    <p className="truncate opacity-90">{slot.topicTitle}</p>
                                  </button>
                                ))}
                                {hourExt.map((ev) => (
                                  <div
                                    key={ev.id}
                                    className="px-1.5 py-0.5 rounded border border-dashed border-[var(--color-outline)]/45 bg-[var(--color-surface-container-low)] text-[10px] text-[var(--color-on-surface-variant)] truncate"
                                    title={`${ev.connectionLabel}: ${ev.title}`}
                                  >
                                    <span className="inline-block size-1.5 rounded-full mr-1" style={{ backgroundColor: ev.color }} />
                                    {ev.title}
                                  </div>
                                ))}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* AGENDA VIEW */}
            {tab === 'agenda' && (
              <div className="space-y-4">
                {([
                  ['Overdue & Needs Attention', agendaGroups.attention, 'ember-badge-error'],
                  ['Today', agendaGroups.today, 'ember-badge-brand'],
                  ['Upcoming Publications', agendaGroups.upcoming, 'ember-badge-info'],
                  ['Published History (Planned vs. Actual)', agendaGroups.published, 'ember-badge-success'],
                ] as const).map(([heading, list, badgeCls]) => (
                  <section key={heading} className="ember-card overflow-hidden">
                    <div className="px-4 py-3 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-[var(--color-on-surface)]">{heading}</h2>
                      <span className={`ember-badge ember-data ${badgeCls}`}>{list.length}</span>
                    </div>
                    {list.length === 0 ? (
                      <p className="px-4 py-4 text-xs text-[var(--color-on-surface-variant)]">None in this section.</p>
                    ) : (
                      <div className="divide-y divide-[var(--color-outline-variant)]">
                        {list.map((slot) => (
                          <div key={slot.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[var(--color-surface-container-low)]/50">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="ember-data font-semibold text-sm text-[var(--color-primary-strong)]">
                                  #{slot.topicCode}
                                </span>
                                <span className="font-semibold text-sm text-[var(--color-on-surface)] truncate">
                                  {slot.topicTitle}
                                </span>
                                <span className="ember-badge ember-badge-neutral text-[11px]">
                                  {slot.platformId ?? 'All platforms'}
                                </span>
                                {slot.autoPublish && (
                                  <span className="ember-badge ember-badge-brand text-[10px] inline-flex items-center gap-0.5">
                                    <Zap className="size-2.5" /> Auto-publish
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="size-3" />
                                  Est: {new Date(slot.estimatedPublishAt).toLocaleString()}
                                </span>
                                {slot.actualPublishedAt && (
                                  <span className="inline-flex items-center gap-1 text-[var(--color-on-surface)]">
                                    <CheckCircle2 className="size-3 text-[var(--color-success)]" />
                                    Actual: {new Date(slot.actualPublishedAt).toLocaleString()} ({formatVariance(slot.varianceMinutes)})
                                  </span>
                                )}
                                {slot.autoPublishError && (
                                  <span className="text-[var(--color-error)] font-sans">{slot.autoPublishError}</span>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button type="button" onClick={() => openEditModal(slot)} className="btn btn-outline btn-sm text-xs">
                                {slot.actualPublishedAt ? 'Edit' : 'Reschedule / Log'}
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenTopicInStage(slot.topicId, 5)}
                                className="btn btn-outline btn-sm text-xs"
                              >
                                <Send className="size-3" />
                                Stage 5
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            )}
          </div>

          {/* Unscheduled Pipeline Rail (Drag-to-Calendar) */}
          {showQueueRail && (tab === 'month' || tab === 'week') && (
            <aside className="ember-card p-3.5 space-y-3 h-fit">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--color-outline-variant)]">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-on-surface)]">
                    Unscheduled Pipeline
                  </h2>
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    Drag onto any day or click + to schedule
                  </p>
                </div>
                <span className="ember-badge ember-badge-neutral ember-data">{unscheduledTopics.length}</span>
              </div>
              {unscheduledTopics.length === 0 ? (
                <p className="text-xs text-[var(--color-on-surface-variant)] py-4 text-center">
                  All active unpublished topics are scheduled!
                </p>
              ) : (
                <div className="space-y-2 max-h-[600px] overflow-y-auto pr-0.5">
                  {unscheduledTopics.slice(0, 25).map((topic) => {
                    const hasMaster = Boolean(runs[topic.id]?.stage4?.masterRender?.filename);
                    return (
                      <div
                        key={topic.id}
                        draggable
                        onDragStart={(e) => handleDragStartTopic(e, topic)}
                        className="p-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] hover:bg-[var(--color-surface-container)] cursor-grab active:cursor-grabbing space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="ember-data text-[11px] font-semibold text-[var(--color-primary-strong)]">
                            #{topic.topicCode}
                          </span>
                          <span className={`ember-badge text-[10px] min-h-[18px] px-1.5 ${hasMaster ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
                            {hasMaster ? 'MP4 Ready' : topic.status}
                          </span>
                        </div>
                        <p className="text-xs font-medium text-[var(--color-on-surface)] line-clamp-2 leading-snug">
                          {topic.title}
                        </p>
                        <div className="flex items-center justify-between pt-0.5">
                          <button
                            type="button"
                            onClick={() => openCreateModal({ topicId: topic.id })}
                            className="text-[11px] font-semibold text-[var(--color-primary-strong)] hover:underline cursor-pointer"
                          >
                            + Schedule
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenTopicInStage(topic.id, hasMaster ? 5 : 2)}
                            className="text-[11px] text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] cursor-pointer"
                          >
                            Open →
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </aside>
          )}
        </div>
      )}

      {/* Create / Edit Slot Modal */}
      <ScheduleSlotDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        topics={topics}
        pillars={pillars}
        runs={runs}
        config={schedule.config}
        platformReadiness={platformReadiness}
        editingSlot={editingSlot}
        initialTopicId={initialTopicId}
        initialDateIso={initialDateIso}
        onCreateSlot={schedule.createSlot}
        onUpdateSlot={schedule.updateSlot}
        onDeleteSlot={schedule.removeSlot}
        onResolveConflict={schedule.resolveConflict}
      />

      {/* Calendar Connections & iCal Feeds Drawer */}
      <CalendarConnectionsDrawer
        open={connectionsOpen}
        onClose={() => setConnectionsOpen(false)}
        connections={schedule.connections}
        providerReadiness={schedule.providerReadiness}
        isAdmin={isAdmin}
        onOpenCalendarAdmin={onOpenCalendarAdmin}
        onChanged={schedule.refresh}
      />
    </div>
  );
}
