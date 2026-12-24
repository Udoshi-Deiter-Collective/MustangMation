import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type {
  PublicationScheduleSlot,
  SchedulePublishMode,
  SchedulingConfig,
} from '../types/calendar';
import type { ContentPillar, ProductionRun, TopicItem } from '../types/pipeline';
import type { CreateScheduleInput, UpdateScheduleInput } from '../utils/calendarApi';
import {
  classifyScheduleSlot,
  findBlackoutMatch,
  formatVariance,
  suggestNextPreferredSlots,
} from '../utils/timelinessMetrics';
import { useFocusTrap } from '../utils/useFocusTrap';
import { pushErrorToast, pushToast } from '../utils/toast';

const PLATFORMS: Array<{ id: PublishPlatformId; label: string; short: string }> = [
  { id: 'youtube', label: 'YouTube Shorts', short: 'YT Shorts' },
  { id: 'tiktok', label: 'TikTok', short: 'TikTok' },
  { id: 'instagram', label: 'Instagram Reels', short: 'IG Reels' },
  { id: 'facebook', label: 'Facebook Reels', short: 'FB Reels' },
];

const REMINDER_OPTIONS: Array<{ mins: number; label: string }> = [
  { mins: 1440, label: '24h' },
  { mins: 120, label: '2h' },
  { mins: 30, label: '30m' },
  { mins: 15, label: '15m' },
];

function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDateTimeLocalValue(val: string): string | null {
  if (!val) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

interface StaggerRowState {
  enabled: boolean;
  dateTimeLocal: string;
  autoPublish: boolean;
  publishMode: SchedulePublishMode;
}

interface ScheduleSlotDialogProps {
  open: boolean;
  onClose: () => void;
  topics: TopicItem[];
  pillars: ContentPillar[];
  runs: Record<number, ProductionRun>;
  config: SchedulingConfig;
  platformReadiness?: Record<PublishPlatformId, boolean>;
  /** Editing an existing slot */
  editingSlot?: PublicationScheduleSlot | null;
  /** Preselected topic when creating from Stage 1/5/Catalogue or drag */
  initialTopicId?: number;
  /** Preselected ISO date/time when clicking a calendar cell */
  initialDateIso?: string;
  /** Preselected platform when creating a platform-specific slot */
  initialPlatformId?: PublishPlatformId | null;
  onCreateSlot: (input: CreateScheduleInput) => Promise<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }>;
  onUpdateSlot: (id: string, patch: UpdateScheduleInput) => Promise<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }>;
  onDeleteSlot: (id: string) => Promise<void>;
  onResolveConflict?: (scheduleId: string, resolution: 'keep_studio' | 'accept_calendar') => Promise<void>;
}

export function ScheduleSlotDialog({
  open,
  onClose,
  topics,
  pillars,
  runs,
  config,
  platformReadiness,
  editingSlot = null,
  initialTopicId,
  initialDateIso,
  initialPlatformId = null,
  onCreateSlot,
  onUpdateSlot,
  onDeleteSlot,
  onResolveConflict,
}: ScheduleSlotDialogProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useFocusTrap({
    active: open,
    containerRef: modalRef,
    onEscape: onClose,
    initialFocusRef: closeBtnRef,
  });

  const activeTopics = useMemo(
    () => topics.filter((t) => !t.archived).sort((a, b) => a.priority - b.priority),
    [topics],
  );
  const pillarMap = useMemo(() => new Map(pillars.map((p) => [p.id, p])), [pillars]);

  const [topicId, setTopicId] = useState<number>(editingSlot?.topicId ?? initialTopicId ?? activeTopics[0]?.id ?? 0);
  const [platformId, setPlatformId] = useState<PublishPlatformId | null>(editingSlot?.platformId ?? initialPlatformId);
  const [estimatedLocal, setEstimatedLocal] = useState<string>('');
  const [actualLocal, setActualLocal] = useState<string>('');
  const [actualNote, setActualNote] = useState<string>('');
  const [autoPublish, setAutoPublish] = useState<boolean>(false);
  const [publishMode, setPublishMode] = useState<SchedulePublishMode>('default');
  const [autoPublishConfirmed, setAutoPublishConfirmed] = useState<boolean>(false);
  const [notes, setNotes] = useState<string>('');
  const [reminders, setReminders] = useState<number[]>(config.defaultReminderMinutes);
  const [showStagger, setShowStagger] = useState<boolean>(false);
  const [stagger, setStagger] = useState<Record<PublishPlatformId, StaggerRowState>>({
    youtube: { enabled: false, dateTimeLocal: '', autoPublish: false, publishMode: 'unlisted' },
    tiktok: { enabled: false, dateTimeLocal: '', autoPublish: false, publishMode: 'default' },
    instagram: { enabled: false, dateTimeLocal: '', autoPublish: false, publishMode: 'default' },
    facebook: { enabled: false, dateTimeLocal: '', autoPublish: false, publishMode: 'default' },
  });
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const suggestions = useMemo(
    () => suggestNextPreferredSlots(config, new Date(), 4, platformId),
    [config, platformId],
  );

  useEffect(() => {
    if (!open) return;
    setAutoPublishConfirmed(false);
    if (editingSlot) {
      setTopicId(editingSlot.topicId);
      setPlatformId(editingSlot.platformId);
      setEstimatedLocal(toDateTimeLocalValue(editingSlot.estimatedPublishAt));
      setActualLocal(toDateTimeLocalValue(editingSlot.actualPublishedAt));
      setActualNote(editingSlot.actualNote ?? '');
      setAutoPublish(editingSlot.autoPublish);
      setPublishMode(editingSlot.publishMode);
      setNotes(editingSlot.notes);
      setReminders(editingSlot.reminderMinutes);
      setShowStagger(false);
    } else {
      const defaultTopic = initialTopicId ?? activeTopics[0]?.id ?? 0;
      const defaultIso = initialDateIso ?? suggestions[0]?.iso ?? new Date(Date.now() + 2 * 3600_000).toISOString();
      const baseLocal = toDateTimeLocalValue(defaultIso);
      setTopicId(defaultTopic);
      setPlatformId(initialPlatformId);
      setEstimatedLocal(baseLocal);
      setActualLocal('');
      setActualNote('');
      setAutoPublish(false);
      setPublishMode(initialPlatformId === 'youtube' ? 'unlisted' : 'default');
      setNotes('');
      setReminders([...config.defaultReminderMinutes]);
      setShowStagger(false);
      // Pre-seed staggered rows +1h / +2h / +3h from base
      const baseMs = Date.parse(defaultIso);
      setStagger({
        youtube: { enabled: false, dateTimeLocal: toDateTimeLocalValue(new Date(baseMs).toISOString()), autoPublish: false, publishMode: 'unlisted' },
        tiktok: { enabled: false, dateTimeLocal: toDateTimeLocalValue(new Date(baseMs + 3600_000).toISOString()), autoPublish: false, publishMode: 'default' },
        instagram: { enabled: false, dateTimeLocal: toDateTimeLocalValue(new Date(baseMs + 2 * 3600_000).toISOString()), autoPublish: false, publishMode: 'default' },
        facebook: { enabled: false, dateTimeLocal: toDateTimeLocalValue(new Date(baseMs + 3 * 3600_000).toISOString()), autoPublish: false, publishMode: 'default' },
      });
    }
  }, [open, editingSlot, initialTopicId, initialDateIso, initialPlatformId, activeTopics, config.defaultReminderMinutes, suggestions]);

  const estimatedIso = useMemo(() => fromDateTimeLocalValue(estimatedLocal), [estimatedLocal]);
  const actualIso = useMemo(() => fromDateTimeLocalValue(actualLocal), [actualLocal]);
  const blackout = useMemo(
    () => (estimatedIso ? findBlackoutMatch(estimatedIso, config) : null),
    [estimatedIso, config],
  );

  const liveTimeliness = useMemo(() => {
    if (!estimatedIso || !actualIso) return null;
    return classifyScheduleSlot(
      { estimatedPublishAt: estimatedIso, actualPublishedAt: actualIso, status: 'published' },
      config,
    );
  }, [estimatedIso, actualIso, config]);

  const selectedTopic = activeTopics.find((t) => t.id === topicId) ?? topics.find((t) => t.id === topicId);
  const selectedRun = runs[topicId];
  const hasMaster = Boolean(selectedRun?.stage4?.masterRender?.filename);
  const hasPackage = Boolean(selectedRun?.stage5?.package);
  const targetPlatformReady = platformId
    ? Boolean(platformReadiness?.[platformId])
    : PLATFORMS.some((p) => Boolean(platformReadiness?.[p.id]));

  // Same rule as the server: a new automatic post, or a new destination for one, needs a yes. Moving its time does not.
  const slotNeedsConfirmation = autoPublish && (!editingSlot?.autoPublish || publishMode !== editingSlot.publishMode);
  const staggerNeedsConfirmation =
    !editingSlot && platformId === null && showStagger && PLATFORMS.some((p) => stagger[p.id].enabled && stagger[p.id].autoPublish);
  const needsConfirmation = config.autoPublishEnabled && (slotNeedsConfirmation || staggerNeedsConfirmation);
  const confirmAutoPublish = needsConfirmation && autoPublishConfirmed;

  const conflictLink = editingSlot?.calendarLinks.find((l) => l.syncState === 'conflict' && l.remoteProposedAt);

  if (!open) return null;

  const toggleReminder = (mins: number) => {
    setReminders((prev) =>
      prev.includes(mins) ? prev.filter((m) => m !== mins) : [...prev, mins].sort((a, b) => b - a),
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!estimatedIso) {
      pushToast('Choose an estimated publication date and time.', 'default');
      return;
    }
    if (blackout?.mode === 'block') {
      pushToast(`Cannot schedule on blackout date: ${blackout.reason}.`, 'error');
      return;
    }
    setBusy(true);
    try {
      if (editingSlot) {
        const res = await onUpdateSlot(editingSlot.id, {
          estimatedPublishAt: estimatedIso,
          actualPublishedAt: actualLocal ? actualIso : null,
          actualSource: actualLocal ? (editingSlot.actualSource ?? 'manual') : null,
          actualNote: actualNote.trim() || null,
          autoPublish: config.autoPublishEnabled && autoPublish,
          confirmAutoPublish,
          publishMode,
          notes,
          reminderMinutes: reminders,
        });
        pushToast(
          res.blackoutWarning ? `Schedule updated (Note: ${res.blackoutWarning}).` : 'Schedule updated.',
          'success',
        );
      } else {
        const res = await onCreateSlot({
          topicId,
          platformId,
          estimatedPublishAt: estimatedIso,
          actualPublishedAt: actualLocal ? actualIso : undefined,
          actualSource: actualLocal ? 'manual' : undefined,
          actualNote: actualNote.trim() || undefined,
          autoPublish: config.autoPublishEnabled && autoPublish,
          confirmAutoPublish,
          publishMode,
          timezone: config.defaultTimezone,
          notes,
          reminderMinutes: reminders,
        });

        let staggeredCreated = 0;
        if (platformId === null && showStagger) {
          for (const p of PLATFORMS) {
            const row = stagger[p.id];
            if (!row.enabled) continue;
            const iso = fromDateTimeLocalValue(row.dateTimeLocal);
            if (!iso) continue;
            await onCreateSlot({
              topicId,
              platformId: p.id,
              estimatedPublishAt: iso,
              autoPublish: config.autoPublishEnabled && row.autoPublish,
              confirmAutoPublish,
              publishMode: row.publishMode,
              timezone: config.defaultTimezone,
              notes,
              reminderMinutes: reminders,
            });
            staggeredCreated += 1;
          }
        }
        const extra = staggeredCreated > 0 ? ` + ${staggeredCreated} platform slot${staggeredCreated === 1 ? '' : 's'}` : '';
        pushToast(
          res.blackoutWarning
            ? `Scheduled${extra} (Blackout notice: ${res.blackoutWarning}).`
            : `Publication scheduled${extra}.`,
          'success',
        );
      }
      onClose();
    } catch (err) {
      pushErrorToast(err, 'Could not save publication schedule.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!editingSlot) return;
    setDeleting(true);
    try {
      await onDeleteSlot(editingSlot.id);
      pushToast('Schedule slot removed.', 'success');
      onClose();
    } catch (err) {
      pushErrorToast(err, 'Could not remove schedule slot.');
    } finally {
      setDeleting(false);
    }
  };

  const handleResolveConflict = async (resolution: 'keep_studio' | 'accept_calendar') => {
    if (!editingSlot || !onResolveConflict) return;
    setBusy(true);
    try {
      await onResolveConflict(editingSlot.id, resolution);
      pushToast(
        resolution === 'accept_calendar'
          ? 'Updated schedule to external calendar time.'
          : 'Kept MustangMation time and pushed back to external calendar.',
        'success',
      );
      onClose();
    } catch (err) {
      pushErrorToast(err, 'Could not resolve calendar conflict.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 ember-modal-scrim">
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sched-dialog-title"
        className="w-full max-w-2xl max-h-[92vh] overflow-y-auto ember-card shadow-[var(--shadow-3)] p-5 sm:p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-[var(--color-outline-variant)]">
          <div>
            <p className="ember-overline text-[var(--color-primary-strong)]">
              {editingSlot ? 'Edit Publication Slot' : 'Schedule Pipeline Output'}
            </p>
            <h2 id="sched-dialog-title" className="mt-0.5 text-lg font-semibold text-[var(--color-on-surface)]">
              {editingSlot && selectedTopic
                ? `#${selectedTopic.topicCode} · ${selectedTopic.title}`
                : 'Plan estimated publish date & time'}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close scheduling dialog"
            className="btn-icon btn-icon-sm"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Two-way conflict banner */}
        {conflictLink && conflictLink.remoteProposedAt && (
          <div className="ember-alert ember-alert-warning flex-col items-stretch gap-2.5">
            <div className="flex items-start gap-2">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <div className="text-xs space-y-0.5">
                <p className="font-semibold">External calendar reschedule detected ({conflictLink.connectionLabel})</p>
                <p>
                  This event was moved on your connected calendar to{' '}
                  <strong className="ember-data">{new Date(conflictLink.remoteProposedAt).toLocaleString()}</strong>.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResolveConflict('accept_calendar')}
                className="btn btn-primary btn-sm"
              >
                Accept calendar time
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResolveConflict('keep_studio')}
                className="btn btn-outline btn-sm"
              >
                Keep Studio time
              </button>
            </div>
          </div>
        )}

        {/* Auto-publish blocked / failed banner */}
        {editingSlot && (editingSlot.status === 'blocked' || editingSlot.status === 'failed') && editingSlot.autoPublishError && (
          <div className="ember-alert ember-alert-error text-xs">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                Auto-publish {editingSlot.status === 'blocked' ? 'blocked by publish gate' : 'failed'}
              </p>
              <p className="mt-0.5">{editingSlot.autoPublishError}</p>
              <p className="mt-1 opacity-85">Save a new estimated time below to reset this slot to Scheduled.</p>
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {/* Topic + Target Platform */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor="slot-topic" className="field-label">Topic</label>
              <select
                id="slot-topic"
                className="field-input mt-1"
                disabled={Boolean(editingSlot)}
                value={topicId}
                onChange={(e) => setTopicId(Number(e.target.value))}
              >
                {activeTopics.map((t) => {
                  const p = pillarMap.get(t.pillarId);
                  return (
                    <option key={t.id} value={t.id}>
                      #{t.topicCode} — {t.title} ({p?.code ?? t.status})
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label htmlFor="slot-platform" className="field-label">Target scope</label>
              <select
                id="slot-platform"
                className="field-input mt-1"
                disabled={Boolean(editingSlot)}
                value={platformId ?? 'topic'}
                onChange={(e) => {
                  const v = e.target.value;
                  setPlatformId(v === 'topic' ? null : (v as PublishPlatformId));
                }}
              >
                <option value="topic">Primary Topic Target (all platforms)</option>
                {PLATFORMS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} (platform-specific slot)
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Estimated Publication Date & Time */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="slot-estimated" className="field-label">
                Estimated day &amp; time of publication
              </label>
              <span className="text-[11px] text-[var(--color-on-surface-variant)] ember-data">
                Studio TZ: {config.defaultTimezone}
              </span>
            </div>
            <input
              id="slot-estimated"
              type="datetime-local"
              required
              className="field-input ember-data"
              value={estimatedLocal}
              onChange={(e) => setEstimatedLocal(e.target.value)}
            />

            {/* Preferred window suggestions */}
            {suggestions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-[var(--color-on-surface-variant)] inline-flex items-center gap-1 mr-1">
                  <Sparkles className="size-3 text-[var(--color-primary-strong)]" />
                  Suggested:
                </span>
                {suggestions.map((s) => (
                  <button
                    key={s.iso}
                    type="button"
                    onClick={() => setEstimatedLocal(toDateTimeLocalValue(s.iso))}
                    className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] hover:bg-[var(--color-surface-container)] text-[11px] text-[var(--color-on-surface)] ember-data cursor-pointer transition-colors"
                  >
                    {new Date(s.iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}{' '}
                    {new Date(s.iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                    <span className="opacity-70 ml-1">({s.windowLabel})</span>
                  </button>
                ))}
              </div>
            )}

            {blackout && (
              <div className={`ember-alert ${blackout.mode === 'block' ? 'ember-alert-error' : 'ember-alert-warning'} text-xs py-2`}>
                <CalendarOff className="size-4 shrink-0" />
                <span>
                  <strong>{blackout.mode === 'block' ? 'Blocked date:' : 'Blackout notice:'}</strong> {blackout.reason} ({blackout.date}
                  {blackout.endDate ? ` – ${blackout.endDate}` : ''}).
                </span>
              </div>
            )}
          </div>

          {/* Optional Per-Platform Staggering (Create mode when Primary Topic Target selected) */}
          {!editingSlot && platformId === null && (
            <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-[var(--color-on-surface)]">
                    Optional per-platform stagger overrides
                  </p>
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    Schedule staggered release times for specific platforms alongside the primary topic target.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowStagger((v) => !v)}
                  className="btn btn-outline btn-sm shrink-0"
                >
                  {showStagger ? 'Hide stagger' : 'Stagger platforms'}
                </button>
              </div>
              {showStagger && (
                <div className="space-y-2 pt-2 border-t border-[var(--color-outline-variant)]">
                  {PLATFORMS.map((p) => {
                    const row = stagger[p.id];
                    return (
                      <div key={p.id} className="grid grid-cols-1 sm:grid-cols-[140px_1fr_110px_auto] gap-2 items-center text-xs">
                        <label className="inline-flex items-center gap-2 font-medium text-[var(--color-on-surface)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={row.enabled}
                            onChange={(e) =>
                              setStagger((prev) => ({ ...prev, [p.id]: { ...prev[p.id], enabled: e.target.checked } }))
                            }
                            className="size-3.5 accent-[var(--color-primary)]"
                          />
                          {p.short}
                        </label>
                        <input
                          type="datetime-local"
                          disabled={!row.enabled}
                          className="field-input py-1.5 text-xs ember-data"
                          value={row.dateTimeLocal}
                          onChange={(e) =>
                            setStagger((prev) => ({ ...prev, [p.id]: { ...prev[p.id], dateTimeLocal: e.target.value } }))
                          }
                        />
                        <select
                          disabled={!row.enabled}
                          className="field-input py-1.5 text-xs"
                          value={row.publishMode}
                          onChange={(e) =>
                            setStagger((prev) => ({
                              ...prev,
                              [p.id]: { ...prev[p.id], publishMode: e.target.value as SchedulePublishMode },
                            }))
                          }
                        >
                          <option value="default">Default</option>
                          <option value="unlisted">Unlisted</option>
                          <option value="draft">Draft</option>
                          <option value="publish">Public</option>
                        </select>
                        <label className={`inline-flex items-center gap-1 ${!row.enabled || !config.autoPublishEnabled ? 'opacity-50' : 'cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            disabled={!row.enabled || !config.autoPublishEnabled}
                            checked={row.autoPublish}
                            onChange={(e) =>
                              setStagger((prev) => ({ ...prev, [p.id]: { ...prev[p.id], autoPublish: e.target.checked } }))
                            }
                            className="size-3.5 accent-[var(--color-primary)]"
                          />
                          Auto
                        </label>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Auto-Publish Toggle & Gate Readiness */}
          <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <label className={`flex items-start gap-2.5 text-xs ${config.autoPublishEnabled ? 'cursor-pointer' : 'opacity-60'}`}>
                <input
                  type="checkbox"
                  disabled={!config.autoPublishEnabled}
                  checked={config.autoPublishEnabled && autoPublish}
                  onChange={(e) => setAutoPublish(e.target.checked)}
                  className="mt-0.5 size-4 accent-[var(--color-primary)]"
                />
                <span>
                  <span className="font-semibold text-sm text-[var(--color-on-surface)] inline-flex items-center gap-1">
                    <Zap className="size-3.5 text-[var(--color-primary-strong)]" />
                    Auto-publish at scheduled time
                  </span>
                  <span className="block text-[var(--color-on-surface-variant)] mt-0.5">
                    {config.autoPublishEnabled
                      ? 'Publishes automatically when due only if the current video passes its file checks.'
                      : 'Auto-publish is currently disabled in Admin → Calendar & Scheduling.'}
                  </span>
                </span>
              </label>

              <select
                aria-label="Publish mode"
                className="field-input w-auto py-1.5 text-xs"
                value={publishMode}
                onChange={(e) => setPublishMode(e.target.value as SchedulePublishMode)}
              >
                <option value="default">Platform default mode</option>
                <option value="unlisted">Unlisted / Private check</option>
                <option value="draft">Draft</option>
                <option value="publish">Publish Public</option>
              </select>
            </div>

            {autoPublish && config.autoPublishEnabled && (
              <div className="flex flex-wrap gap-2 pt-2 border-t border-[var(--color-outline-variant)] text-[11px]">
                <span className={`ember-badge ${hasMaster ? 'ember-badge-success' : 'ember-badge-warning'}`}>
                  {hasMaster ? '✓ Master MP4 ready' : '○ Render master in Stage 4'}
                </span>
                <span className={`ember-badge ${hasPackage ? 'ember-badge-success' : 'ember-badge-warning'}`}>
                  {hasPackage ? '✓ Stage 5 copy ready' : '○ Generate Stage 5 copy'}
                </span>
                <span className={`ember-badge ${targetPlatformReady ? 'ember-badge-success' : 'ember-badge-warning'}`}>
                  {targetPlatformReady ? '✓ Platform connected' : '○ Connect this platform (Admin, or Account → Zernio)'}
                </span>
              </div>
            )}
          </div>

          {needsConfirmation && (
            <label className="ember-alert ember-alert-warning flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                data-testid="confirm-auto-publish"
                checked={autoPublishConfirmed}
                onChange={(e) => setAutoPublishConfirmed(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-primary)]"
              />
              <span className="text-xs leading-5">
                <strong className="font-semibold">OK to auto-publish.</strong> At the scheduled time this posts without asking again. The studio can&apos;t take a post back.
              </span>
            </label>
          )}

          {/* Reminders & Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <span className="field-label">Calendar reminders</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {REMINDER_OPTIONS.map((r) => {
                  const active = reminders.includes(r.mins);
                  return (
                    <button
                      key={r.mins}
                      type="button"
                      onClick={() => toggleReminder(r.mins)}
                      className={`px-2.5 py-1 rounded text-xs font-medium border cursor-pointer ${
                        active
                          ? 'border-[var(--color-primary-strong)] bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                          : 'border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)]'
                      }`}
                    >
                      {r.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="slot-notes" className="field-label">Editorial notes</label>
              <input
                id="slot-notes"
                type="text"
                className="field-input mt-1"
                placeholder="Cross-post notes, pinned comment reminder…"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>

          {/* Actual Publication Tracking (Auto-captured or manual override) */}
          <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="size-4 text-[var(--color-tertiary)]" />
                <span className="text-sm font-semibold text-[var(--color-on-surface)]">
                  Actual publication tracking
                </span>
                {editingSlot?.actualSource && (
                  <span className="ember-badge ember-badge-neutral text-[11px]">
                    Source: {editingSlot.actualSource.replace('_', ' ')}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActualLocal(toDateTimeLocalValue(new Date().toISOString()))}
                  className="btn btn-outline btn-sm text-xs"
                >
                  Log as Now
                </button>
                {actualLocal && (
                  <button
                    type="button"
                    onClick={() => { setActualLocal(''); setActualNote(''); }}
                    className="btn btn-outline btn-sm text-xs"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="slot-actual" className="field-label">Actual day &amp; time published</label>
                <input
                  id="slot-actual"
                  type="datetime-local"
                  className="field-input mt-1 ember-data"
                  value={actualLocal}
                  onChange={(e) => setActualLocal(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="slot-actual-note" className="field-label">Timeliness / variance note (optional)</label>
                <input
                  id="slot-actual-note"
                  type="text"
                  className="field-input mt-1"
                  placeholder="e.g. Delayed for YouTube claim check"
                  value={actualNote}
                  onChange={(e) => setActualNote(e.target.value)}
                />
              </div>
            </div>

            {liveTimeliness && (
              <div className="flex items-center gap-2 text-xs pt-1">
                <CheckCircle2 className="size-3.5 text-[var(--color-success)]" />
                <span className="text-[var(--color-on-surface-variant)]">Calculated timeliness:</span>
                <span
                  className={`ember-badge ember-data ${
                    liveTimeliness.classification === 'on_time' || liveTimeliness.classification === 'early'
                      ? 'ember-badge-success'
                      : 'ember-badge-warning'
                  }`}
                >
                  {liveTimeliness.classification.replace('_', ' ').toUpperCase()} · {formatVariance(liveTimeliness.varianceMinutes)}
                </span>
              </div>
            )}
          </div>

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--color-outline-variant)]">
            <div>
              {editingSlot && (
                <button
                  type="button"
                  disabled={deleting || busy}
                  onClick={() => void handleDelete()}
                  className="btn btn-outline btn-sm text-[var(--color-error)] border-[var(--color-error)]/40 hover:bg-[var(--color-error-container)]/30"
                >
                  {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                  Remove slot
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="btn btn-outline">
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || blackout?.mode === 'block' || (needsConfirmation && !autoPublishConfirmed)}
                className="btn btn-primary"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : editingSlot ? <Check className="size-4" /> : <Calendar className="size-4" />}
                {editingSlot ? 'Save changes' : 'Save schedule'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
