import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  AdminSettings,
  CredentialId,
  PublishPlatformId,
  ServiceCheckId,
  ServiceConnectivityResult,
} from '../types/admin';
import type {
  AdminCalendarStatus,
  BlackoutDateRule,
  PreferredPublishWindow,
  SchedulingConfig,
} from '../types/calendar';
import {
  calendarOAuthStartUrl,
  fetchAdminCalendarStatus,
  saveSchedulingConfig,
} from '../utils/calendarApi';
import { toErrorNotice } from '../utils/apiError';
import { pushErrorToast, pushToast } from '../utils/toast';
import { AdminCredentialRow } from './AdminCredentialRow';
import { ErrorReference } from './ErrorReference';

const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'America/Toronto',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
  'UTC',
];

const DAY_CHIPS: Array<{ day: number; short: string; label: string }> = [
  { day: 0, short: 'Su', label: 'Sunday' },
  { day: 1, short: 'Mo', label: 'Monday' },
  { day: 2, short: 'Tu', label: 'Tuesday' },
  { day: 3, short: 'We', label: 'Wednesday' },
  { day: 4, short: 'Th', label: 'Thursday' },
  { day: 5, short: 'Fr', label: 'Friday' },
  { day: 6, short: 'Sa', label: 'Saturday' },
];

const REMINDER_PRESETS: Array<{ mins: number; label: string }> = [
  { mins: 10080, label: '7 days' },
  { mins: 1440, label: '24 hours' },
  { mins: 120, label: '2 hours' },
  { mins: 60, label: '1 hour' },
  { mins: 30, label: '30 min' },
  { mins: 15, label: '15 min' },
];

const PLATFORM_OPTIONS: Array<{ id: PublishPlatformId; label: string }> = [
  { id: 'youtube', label: 'YT Shorts' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'instagram', label: 'IG Reels' },
  { id: 'facebook', label: 'FB Reels' },
];

function StatusBadge({ result, testing }: { result?: ServiceConnectivityResult; testing?: boolean }) {
  if (testing) {
    return (
      <span className="ember-badge ember-badge-info inline-flex items-center gap-1.5">
        <Loader2 className="size-3 animate-spin" />
        Testing…
      </span>
    );
  }
  if (!result) return <span className="ember-badge ember-badge-neutral">Not tested</span>;
  if (result.ok) {
    return (
      <span className="ember-badge ember-badge-success inline-flex items-center gap-1">
        <CheckCircle2 className="size-3" />
        {result.accountLabel || 'Ready'}
        <span className="ember-data opacity-80">({result.latencyMs}ms)</span>
      </span>
    );
  }
  if (result.status === 'missing_credentials') {
    return <span className="ember-badge ember-badge-warning">Missing OAuth credentials</span>;
  }
  return (
    <span className="ember-badge ember-badge-error inline-flex items-center gap-1">
      {result.status === 'unreachable' ? <WifiOff className="size-3" /> : <XCircle className="size-3" />}
      {result.status === 'unreachable' ? 'Unreachable' : 'Check failed'}
    </span>
  );
}

interface AdminCalendarSectionProps {
  settings: AdminSettings;
  busy: boolean;
  connectivity: Partial<Record<ServiceCheckId, ServiceConnectivityResult>>;
  testingServices: Partial<Record<ServiceCheckId, boolean>>;
  onSaveCredential: (id: CredentialId, value: string | null) => Promise<void>;
  onRevealCredential: (id: CredentialId, proof: { password: string } | { reauth: true }) => Promise<string>;
  revealProps: (id: CredentialId) => {
    revealMode: 'sso' | 'password';
    returnSection: string;
    autoReveal: boolean;
    onAutoRevealStarted?: () => void;
  };
  onRunConnectivity: (service: ServiceCheckId) => Promise<void>;
  onRunBatchConnectivity: (services: ServiceCheckId[], label: string) => Promise<void>;
  onSettingsSaved: (next: AdminSettings) => void;
}

export function AdminCalendarSection({
  settings,
  busy,
  connectivity,
  testingServices,
  onSaveCredential,
  onRevealCredential,
  revealProps,
  onRunConnectivity,
  onRunBatchConnectivity,
  onSettingsSaved,
}: AdminCalendarSectionProps) {
  const [draft, setDraft] = useState<SchedulingConfig>(settings.scheduling);
  const [calStatus, setCalStatus] = useState<AdminCalendarStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<{ message: string; error: boolean; correlationId?: string } | null>(null);
  const [copiedUri, setCopiedUri] = useState<'google' | 'outlook' | null>(null);

  // New Preferred Window form state
  const [newWinLabel, setNewWinLabel] = useState('');
  const [newWinDays, setNewWinDays] = useState<number[]>([1, 3, 5]);
  const [newWinStart, setNewWinStart] = useState('12:00');
  const [newWinEnd, setNewWinEnd] = useState('13:00');
  const [newWinPlatforms, setNewWinPlatforms] = useState<PublishPlatformId[]>([]);

  // New Blackout Rule form state
  const [newBoDate, setNewBoDate] = useState('');
  const [newBoEndDate, setNewBoEndDate] = useState('');
  const [newBoReason, setNewBoReason] = useState('');
  const [newBoMode, setNewBoMode] = useState<'warn' | 'block'>('warn');

  useEffect(() => {
    setDraft(settings.scheduling);
  }, [settings.scheduling]);

  useEffect(() => {
    let active = true;
    void fetchAdminCalendarStatus()
      .then((res) => { if (active) setCalStatus(res); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [settings.calendarProviderReadiness.google, settings.calendarProviderReadiness.outlook]);

  const copyUri = (provider: 'google' | 'outlook', uri: string) => {
    void navigator.clipboard?.writeText(uri);
    setCopiedUri(provider);
    pushToast('OAuth Redirect URI copied to clipboard.', 'success');
    setTimeout(() => setCopiedUri((cur) => (cur === provider ? null : cur)), 2000);
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setSaveNotice(null);
    try {
      const updated = await saveSchedulingConfig(draft);
      onSettingsSaved(updated);
      setSaveNotice({ message: 'Calendar & scheduling policies saved.', error: false });
      pushToast('Calendar & scheduling policies saved.', 'success');
      void fetchAdminCalendarStatus().then(setCalStatus).catch(() => undefined);
    } catch (err) {
      const notice = toErrorNotice(err, 'Could not save scheduling policies.');
      setSaveNotice({ message: notice.message, error: true, correlationId: notice.correlationId });
      pushErrorToast(err, 'Could not save scheduling policies.');
    } finally {
      setSaving(false);
    }
  };

  const toggleReminderPreset = (mins: number) => {
    setDraft((prev) => {
      const exists = prev.defaultReminderMinutes.includes(mins);
      if (exists) {
        return { ...prev, defaultReminderMinutes: prev.defaultReminderMinutes.filter((m) => m !== mins) };
      }
      if (prev.defaultReminderMinutes.length >= 5) {
        pushToast('Up to 5 default reminders can be active at once.', 'default');
        return prev;
      }
      return { ...prev, defaultReminderMinutes: [...prev.defaultReminderMinutes, mins].sort((a, b) => b - a) };
    });
  };

  const handleAddWindow = () => {
    const label = newWinLabel.trim();
    if (!label) {
      pushToast('Enter a window name (e.g., "Morning Commute").', 'default');
      return;
    }
    if (newWinDays.length === 0) {
      pushToast('Select at least one day of the week.', 'default');
      return;
    }
    if (newWinEnd <= newWinStart) {
      pushToast('End time must be after start time.', 'default');
      return;
    }
    const win: PreferredPublishWindow = {
      id: `win-${Date.now().toString(36)}`,
      label,
      daysOfWeek: [...newWinDays].sort((a, b) => a - b),
      startTime: newWinStart,
      endTime: newWinEnd,
      platforms: [...newWinPlatforms],
    };
    setDraft((prev) => ({ ...prev, preferredWindows: [...prev.preferredWindows, win] }));
    setNewWinLabel('');
    setNewWinPlatforms([]);
  };

  const handleAddBlackout = () => {
    const reason = newBoReason.trim();
    if (!newBoDate || !reason) {
      pushToast('Enter a blackout start date and reason.', 'default');
      return;
    }
    if (newBoEndDate && newBoEndDate < newBoDate) {
      pushToast('End date cannot be earlier than start date.', 'default');
      return;
    }
    const rule: BlackoutDateRule = {
      id: `bo-${Date.now().toString(36)}`,
      date: newBoDate,
      ...(newBoEndDate ? { endDate: newBoEndDate } : {}),
      reason,
      mode: newBoMode,
    };
    setDraft((prev) => ({
      ...prev,
      blackoutDates: [...prev.blackoutDates, rule].sort((a, b) => a.date.localeCompare(b.date)),
    }));
    setNewBoDate('');
    setNewBoEndDate('');
    setNewBoReason('');
  };

  const browserTz = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
  const googleRedirect = calStatus?.googleRedirectUri ?? `${window.location.origin}/api/calendar/oauth/google/callback`;
  const outlookRedirect = calStatus?.outlookRedirectUri ?? `${window.location.origin}/api/calendar/oauth/outlook/callback`;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">Calendar &amp; Scheduling</p>
          <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
            External calendar integrations, timeliness rules &amp; auto-publish
          </h1>
          <p className="mt-1 text-sm text-[var(--color-on-surface-variant)] max-w-[70ch]">
            Configure Google Calendar and Microsoft Outlook OAuth apps once here so editors can connect their calendars with two-way sync, manage live iCal feeds, and enforce timeliness &amp; cadence standards.
          </p>
        </div>
        <button
          type="button"
          disabled={Boolean(testingServices['google-calendar'] || testingServices['outlook-calendar'])}
          onClick={() => void onRunBatchConnectivity(['google-calendar', 'outlook-calendar'], 'calendar providers')}
          className="btn btn-primary shrink-0"
        >
          <Wifi className="size-4" />
          Test calendar OAuth
        </button>
      </div>

      {/* Live Status Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="ember-card p-3.5">
          <p className="ember-overline text-[var(--color-on-surface-variant)]">OAuth Providers</p>
          <p className="mt-1 text-lg font-semibold ember-data text-[var(--color-on-surface)]">
            {[settings.calendarProviderReadiness.google, settings.calendarProviderReadiness.outlook].filter(Boolean).length}/2 ready
          </p>
          <p className="text-xs text-[var(--color-on-surface-variant)]">Google &amp; Outlook</p>
        </div>
        <div className="ember-card p-3.5">
          <p className="ember-overline text-[var(--color-on-surface-variant)]">Connected Calendars</p>
          <p className="mt-1 text-lg font-semibold ember-data text-[var(--color-on-surface)]">
            {calStatus ? calStatus.activeConnectionsCount : '—'}
          </p>
          <p className="text-xs text-[var(--color-on-surface-variant)]">Across workspaces</p>
        </div>
        <div className="ember-card p-3.5">
          <p className="ember-overline text-[var(--color-on-surface-variant)]">Live iCal Feeds</p>
          <p className="mt-1 text-lg font-semibold ember-data text-[var(--color-on-surface)]">
            {calStatus ? calStatus.activeFeedTokensCount : '—'}
          </p>
          <p className="text-xs text-[var(--color-on-surface-variant)]">
            {draft.icalFeedEnabled ? 'Subscriptions enabled' : 'Disabled'}
          </p>
        </div>
        <div className="ember-card p-3.5">
          <p className="ember-overline text-[var(--color-on-surface-variant)]">Queued Auto-Publish</p>
          <p className="mt-1 text-lg font-semibold ember-data text-[var(--color-on-surface)]">
            {calStatus ? calStatus.scheduledAutoPublishCount : '—'}
          </p>
          <p className="text-xs text-[var(--color-on-surface-variant)]">
            {draft.autoPublishEnabled ? 'Worker active' : 'Globally paused'}
          </p>
        </div>
      </div>

      {/* ── OAUTH PROVIDER CREDENTIALS ── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Google Calendar Card */}
        <section className="ember-card p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold text-[var(--color-on-surface)]">Google Calendar</h2>
                <StatusBadge result={connectivity['google-calendar']} testing={testingServices['google-calendar']} />
              </div>
              <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
                Google Calendar API v3 · OAuth 2.0 + PKCE (Two-way sync)
              </p>
            </div>
            <button
              type="button"
              disabled={Boolean(testingServices['google-calendar'])}
              onClick={() => void onRunConnectivity('google-calendar')}
              className="btn btn-outline btn-sm shrink-0"
            >
              <RefreshCw className={`size-3.5 ${testingServices['google-calendar'] ? 'animate-spin' : ''}`} />
              Test
            </button>
          </div>

          <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 space-y-2 text-xs">
            <p className="text-[var(--color-on-surface-variant)]">
              Enable <strong>Google Calendar API</strong> in Google Cloud Console, create a Web Application OAuth client, and add this Authorized Redirect URI:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-2.5 py-1.5 rounded bg-[var(--color-surface)] border border-[var(--color-outline-variant)] font-mono text-[11px] text-[var(--color-on-surface)] truncate">
                {googleRedirect}
              </code>
              <button
                type="button"
                onClick={() => copyUri('google', googleRedirect)}
                className="btn btn-outline btn-sm shrink-0"
              >
                {copiedUri === 'google' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copiedUri === 'google' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {(['googleCalendarClientId', 'googleCalendarClientSecret'] as CredentialId[]).map((credId) => (
              <AdminCredentialRow
                key={credId}
                credentialId={credId}
                state={settings.credentials[credId]}
                busy={busy}
                onSave={onSaveCredential}
                onReveal={onRevealCredential}
                {...revealProps(credId)}
              />
            ))}
          </div>

          {settings.calendarProviderReadiness.google && (
            <div className="pt-2 border-t border-[var(--color-outline-variant)] flex items-center justify-between gap-2">
              <span className="text-xs text-[var(--color-success)] inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="size-3.5" />
                Ready for editor OAuth connections
              </span>
              <a
                href={calendarOAuthStartUrl('google', 'admin')}
                className="btn btn-outline btn-sm"
              >
                <ExternalLink className="size-3.5" />
                Connect my Google Calendar
              </a>
            </div>
          )}
        </section>

        {/* Microsoft Outlook Card */}
        <section className="ember-card p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold text-[var(--color-on-surface)]">Microsoft Outlook / 365</h2>
                <StatusBadge result={connectivity['outlook-calendar']} testing={testingServices['outlook-calendar']} />
              </div>
              <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
                Microsoft Graph Calendar API v1.0 · OAuth 2.0 + PKCE (Two-way sync)
              </p>
            </div>
            <button
              type="button"
              disabled={Boolean(testingServices['outlook-calendar'])}
              onClick={() => void onRunConnectivity('outlook-calendar')}
              className="btn btn-outline btn-sm shrink-0"
            >
              <RefreshCw className={`size-3.5 ${testingServices['outlook-calendar'] ? 'animate-spin' : ''}`} />
              Test
            </button>
          </div>

          <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 space-y-2 text-xs">
            <p className="text-[var(--color-on-surface-variant)]">
              Register an app in <strong>Microsoft Entra ID</strong> with delegated permissions <code>Calendars.ReadWrite</code>, <code>User.Read</code>, and <code>offline_access</code>, and add this Web Redirect URI:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-2.5 py-1.5 rounded bg-[var(--color-surface)] border border-[var(--color-outline-variant)] font-mono text-[11px] text-[var(--color-on-surface)] truncate">
                {outlookRedirect}
              </code>
              <button
                type="button"
                onClick={() => copyUri('outlook', outlookRedirect)}
                className="btn btn-outline btn-sm shrink-0"
              >
                {copiedUri === 'outlook' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copiedUri === 'outlook' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {(['outlookClientId', 'outlookClientSecret'] as CredentialId[]).map((credId) => (
              <AdminCredentialRow
                key={credId}
                credentialId={credId}
                state={settings.credentials[credId]}
                busy={busy}
                onSave={onSaveCredential}
                onReveal={onRevealCredential}
                {...revealProps(credId)}
              />
            ))}
          </div>

          {settings.calendarProviderReadiness.outlook && (
            <div className="pt-2 border-t border-[var(--color-outline-variant)] flex items-center justify-between gap-2">
              <span className="text-xs text-[var(--color-success)] inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="size-3.5" />
                Ready for editor OAuth connections
              </span>
              <a
                href={calendarOAuthStartUrl('outlook', 'admin')}
                className="btn btn-outline btn-sm"
              >
                <ExternalLink className="size-3.5" />
                Connect my Outlook Calendar
              </a>
            </div>
          )}
        </section>
      </div>

      {/* ── SCHEDULING POLICIES, TIMELINESS RULES & SYNC FORM ── */}
      <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
        {/* Timeliness & Cadence Rules */}
        <section className="ember-card p-5 space-y-5">
          <div className="flex items-center gap-2.5">
            <Clock className="size-4 text-[var(--color-primary-strong)]" />
            <div>
              <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
                Timeliness rules, cadence &amp; sync policies
              </h2>
              <p className="text-xs text-[var(--color-on-surface-variant)]">
                Controls how MustangMation grades Early / On-Time / Late publications, background calendar sync, and Apple/iCal feed access.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Timezone */}
            <div>
              <label htmlFor="sched-tz" className="field-label">Default studio timezone</label>
              <div className="mt-1 flex gap-1.5">
                <select
                  id="sched-tz"
                  className="field-input flex-1"
                  value={COMMON_TIMEZONES.includes(draft.defaultTimezone) ? draft.defaultTimezone : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      setDraft((prev) => ({ ...prev, defaultTimezone: e.target.value }));
                    }
                  }}
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>{tz}</option>
                  ))}
                  {!COMMON_TIMEZONES.includes(draft.defaultTimezone) && (
                    <option value="__custom__">{draft.defaultTimezone}</option>
                  )}
                </select>
                {browserTz && browserTz !== draft.defaultTimezone && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, defaultTimezone: browserTz }))}
                    className="btn btn-outline btn-sm shrink-0"
                    title={`Set to ${browserTz}`}
                  >
                    Local
                  </button>
                )}
              </div>
            </div>

            {/* Weekly Cadence Target */}
            <div>
              <label htmlFor="sched-cadence" className="field-label">Weekly publication goal</label>
              <input
                id="sched-cadence"
                type="number"
                min={1}
                max={70}
                className="field-input mt-1 ember-data"
                value={draft.weeklyCadenceTarget}
                onChange={(e) => setDraft((prev) => ({ ...prev, weeklyCadenceTarget: Math.max(1, Math.min(70, Number(e.target.value) || 1)) }))}
              />
              <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                Used as the target line in Timeliness Analytics.
              </p>
            </div>

            {/* Outlook Tenant */}
            <div>
              <label htmlFor="sched-tenant" className="field-label">Microsoft Outlook tenant</label>
              <input
                id="sched-tenant"
                type="text"
                className="field-input mt-1 font-mono text-xs"
                value={draft.outlookTenantId}
                onChange={(e) => setDraft((prev) => ({ ...prev, outlookTenantId: e.target.value }))}
                placeholder="common"
              />
              <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                <code>common</code> (all), <code>consumers</code>, <code>organizations</code>, or Entra Tenant GUID.
              </p>
            </div>
          </div>

          {/* On-time grading definition */}
          <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)]">On-time grading policy</span>
              <div className="inline-flex rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, onTimeMode: 'minutes' }))}
                  className={`px-3 py-1 rounded-[var(--radius-sm)] font-medium transition-colors cursor-pointer ${
                    draft.onTimeMode === 'minutes'
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                      : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                  }`}
                >
                  Grace window (minutes)
                </button>
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, onTimeMode: 'same_day' }))}
                  className={`px-3 py-1 rounded-[var(--radius-sm)] font-medium transition-colors cursor-pointer ${
                    draft.onTimeMode === 'same_day'
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                      : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                  }`}
                >
                  Same calendar day
                </button>
              </div>
            </div>

            {draft.onTimeMode === 'minutes' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="sched-early-grace" className="field-label">Early threshold (minutes before planned)</label>
                  <input
                    id="sched-early-grace"
                    type="number"
                    min={0}
                    max={10080}
                    className="field-input mt-1 ember-data"
                    value={draft.onTimeEarlyGraceMinutes}
                    onChange={(e) => setDraft((prev) => ({ ...prev, onTimeEarlyGraceMinutes: Math.max(0, Number(e.target.value) || 0) }))}
                  />
                  <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                    Published more than <span className="ember-data font-medium">{draft.onTimeEarlyGraceMinutes}m</span> early is classified as <strong>Early</strong>.
                  </p>
                </div>
                <div>
                  <label htmlFor="sched-late-grace" className="field-label">Late grace window (minutes after planned)</label>
                  <input
                    id="sched-late-grace"
                    type="number"
                    min={0}
                    max={10080}
                    className="field-input mt-1 ember-data"
                    value={draft.onTimeLateGraceMinutes}
                    onChange={(e) => setDraft((prev) => ({ ...prev, onTimeLateGraceMinutes: Math.max(0, Number(e.target.value) || 0) }))}
                  />
                  <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                    Published more than <span className="ember-data font-medium">{draft.onTimeLateGraceMinutes}m</span> after estimated time counts as <strong>Late</strong> (or <strong>Overdue</strong> if unpublished).
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[var(--color-on-surface-variant)]">
                Any publication recorded on the same calendar date in <strong className="ember-data">{draft.defaultTimezone}</strong> counts as <strong>On Time</strong>; an earlier date is <strong>Early</strong> and a later date is <strong>Late</strong>.
              </p>
            )}
          </div>

          {/* Default Reminders */}
          <div>
            <span className="field-label">Default calendar event reminders (Google, Outlook &amp; iCal VALARM)</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {REMINDER_PRESETS.map((preset) => {
                const active = draft.defaultReminderMinutes.includes(preset.mins);
                return (
                  <button
                    key={preset.mins}
                    type="button"
                    onClick={() => toggleReminderPreset(preset.mins)}
                    className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--color-primary-strong)] bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                        : 'border-[var(--color-outline-variant)] bg-[var(--color-surface)] text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                    }`}
                  >
                    {active ? '✓ ' : '+ '}
                    {preset.label} before
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sync, iCal & Auto-Publish Toggles */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[var(--color-outline-variant)]">
            <div>
              <label htmlFor="sched-sync-interval" className="field-label">Background two-way sync interval</label>
              <select
                id="sched-sync-interval"
                className="field-input mt-1"
                value={draft.twoWaySyncIntervalMinutes}
                onChange={(e) => setDraft((prev) => ({ ...prev, twoWaySyncIntervalMinutes: Number(e.target.value) }))}
              >
                <option value={0}>Manual sync only</option>
                <option value={5}>Every 5 minutes</option>
                <option value={15}>Every 15 minutes (recommended)</option>
                <option value={30}>Every 30 minutes</option>
                <option value={60}>Every hour</option>
                <option value={240}>Every 4 hours</option>
              </select>
            </div>
            <div>
              <label htmlFor="sched-conflict-strategy" className="field-label">Two-way reschedule conflict policy</label>
              <select
                id="sched-conflict-strategy"
                className="field-input mt-1"
                value={draft.calendarConflictStrategy}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    calendarConflictStrategy: e.target.value as SchedulingConfig['calendarConflictStrategy'],
                  }))
                }
              >
                <option value="flag_conflict">Flag conflict for manual review (recommended)</option>
                <option value="calendar_wins">External calendar wins (apply remote move automatically)</option>
                <option value="studio_wins">MustangMation wins (restore studio time on sync)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="flex items-start gap-3 p-3.5 rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.autoPublishEnabled}
                onChange={(e) => setDraft((prev) => ({ ...prev, autoPublishEnabled: e.target.checked }))}
                className="mt-0.5 size-4 accent-[var(--color-primary)]"
              />
              <div className="text-xs space-y-1">
                <span className="font-semibold text-sm text-[var(--color-on-surface)] inline-flex items-center gap-1.5">
                  <Zap className="size-3.5 text-[var(--color-primary-strong)]" />
                  Allow scheduled auto-publish
                </span>
                <p className="text-[var(--color-on-surface-variant)]">
                  Editors can opt individual slots into automatic publishing at their scheduled time. Each one needs a confirmation when it is scheduled, and only a current video that passes its file checks is posted.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.icalFeedEnabled}
                onChange={(e) => setDraft((prev) => ({ ...prev, icalFeedEnabled: e.target.checked }))}
                className="mt-0.5 size-4 accent-[var(--color-primary)]"
              />
              <div className="text-xs space-y-1">
                <span className="font-semibold text-sm text-[var(--color-on-surface)] inline-flex items-center gap-1.5">
                  <Calendar className="size-3.5 text-[var(--color-tertiary)]" />
                  Enable live iCal (.ics) subscription feeds
                </span>
                <p className="text-[var(--color-on-surface-variant)]">
                  Allows editors to create revocable tokenized <code>.ics</code> / <code>webcal://</code> URLs for Apple Calendar, Google Calendar, and Outlook subscriptions.
                </p>
              </div>
            </label>
          </div>
        </section>

        {/* Preferred Publish Windows */}
        <section className="ember-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--color-on-surface)]">Preferred publish windows</h2>
              <p className="text-xs text-[var(--color-on-surface-variant)]">
                Highlighted on the calendar and surfaced as one-click suggestions when scheduling pipeline outputs.
              </p>
            </div>
            <span className="ember-badge ember-badge-neutral ember-data">{draft.preferredWindows.length} windows</span>
          </div>

          {draft.preferredWindows.length > 0 && (
            <div className="divide-y divide-[var(--color-outline-variant)] border border-[var(--color-outline-variant)] rounded-[var(--radius-md)]">
              {draft.preferredWindows.map((win) => (
                <div key={win.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-[var(--color-on-surface)]">{win.label}</span>
                      <span className="ember-badge ember-badge-info ember-data">
                        {win.startTime} – {win.endTime}
                      </span>
                      {win.platforms.length > 0 ? (
                        win.platforms.map((p) => (
                          <span key={p} className="ember-badge ember-badge-neutral text-[11px]">{p}</span>
                        ))
                      ) : (
                        <span className="text-xs text-[var(--color-on-surface-variant)]">All platforms</span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--color-on-surface-variant)]">
                      {win.daysOfWeek.map((d) => DAY_CHIPS[d]?.short).join(' · ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, preferredWindows: prev.preferredWindows.filter((w) => w.id !== win.id) }))}
                    className="btn-icon btn-icon-sm text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)]"
                    aria-label={`Remove ${win.label}`}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-outline)] p-3.5 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="new-win-label" className="field-label">Window label</label>
                <input
                  id="new-win-label"
                  type="text"
                  className="field-input mt-1"
                  placeholder="e.g. Afternoon Shorts"
                  value={newWinLabel}
                  onChange={(e) => setNewWinLabel(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="new-win-start" className="field-label">Start time</label>
                <input
                  id="new-win-start"
                  type="time"
                  className="field-input mt-1 ember-data"
                  value={newWinStart}
                  onChange={(e) => setNewWinStart(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="new-win-end" className="field-label">End time</label>
                <input
                  id="new-win-end"
                  type="time"
                  className="field-input mt-1 ember-data"
                  value={newWinEnd}
                  onChange={(e) => setNewWinEnd(e.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {DAY_CHIPS.map((d) => {
                  const selected = newWinDays.includes(d.day);
                  return (
                    <button
                      key={d.day}
                      type="button"
                      onClick={() =>
                        setNewWinDays((prev) =>
                          prev.includes(d.day) ? prev.filter((x) => x !== d.day) : [...prev, d.day],
                        )
                      }
                      aria-label={d.label}
                      className={`px-2 py-1 rounded text-xs font-medium border cursor-pointer ${
                        selected
                          ? 'border-[var(--color-primary-strong)] bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                          : 'border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)]'
                      }`}
                    >
                      {d.short}
                    </button>
                  );
                })}
                <span className="mx-1 text-[var(--color-outline-variant)]">|</span>
                {PLATFORM_OPTIONS.map((p) => {
                  const selected = newWinPlatforms.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        setNewWinPlatforms((prev) =>
                          prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id],
                        )
                      }
                      className={`px-2 py-1 rounded text-xs font-medium border cursor-pointer ${
                        selected
                          ? 'border-[var(--color-tertiary)] bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]'
                          : 'border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)]'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <button type="button" onClick={handleAddWindow} className="btn btn-outline btn-sm">
                <Plus className="size-3.5" />
                Add window
              </button>
            </div>
          </div>
        </section>

        {/* Blackout Dates */}
        <section className="ember-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarOff className="size-4 text-[var(--color-on-warning-container)]" />
              <div>
                <h2 className="text-base font-semibold text-[var(--color-on-surface)]">Blackout dates &amp; quiet periods</h2>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  Mark holidays, brand embargoes, or release freezes to warn editors or hard-block scheduling.
                </p>
              </div>
            </div>
            <span className="ember-badge ember-badge-neutral ember-data">{draft.blackoutDates.length} rules</span>
          </div>

          {draft.blackoutDates.length > 0 && (
            <div className="divide-y divide-[var(--color-outline-variant)] border border-[var(--color-outline-variant)] rounded-[var(--radius-md)]">
              {draft.blackoutDates.map((rule) => (
                <div key={rule.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-sm">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className={`ember-badge ${rule.mode === 'block' ? 'ember-badge-error' : 'ember-badge-warning'}`}>
                      {rule.mode === 'block' ? 'Hard block' : 'Warn only'}
                    </span>
                    <span className="ember-data font-semibold text-[var(--color-on-surface)]">
                      {rule.date}{rule.endDate ? ` → ${rule.endDate}` : ''}
                    </span>
                    <span className="text-[var(--color-on-surface-variant)]">{rule.reason}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, blackoutDates: prev.blackoutDates.filter((r) => r.id !== rule.id) }))}
                    className="btn-icon btn-icon-sm text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)]"
                    aria-label={`Remove blackout ${rule.reason}`}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end">
            <div>
              <label htmlFor="bo-start" className="field-label">Start date</label>
              <input id="bo-start" type="date" className="field-input mt-1 ember-data" value={newBoDate} onChange={(e) => setNewBoDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="bo-end" className="field-label">End date (optional)</label>
              <input id="bo-end" type="date" className="field-input mt-1 ember-data" value={newBoEndDate} onChange={(e) => setNewBoEndDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="bo-reason" className="field-label">Reason</label>
              <input id="bo-reason" type="text" className="field-input mt-1" placeholder="e.g. Holiday freeze" value={newBoReason} onChange={(e) => setNewBoReason(e.target.value)} />
            </div>
            <div>
              <label htmlFor="bo-mode" className="field-label">Enforcement</label>
              <select id="bo-mode" className="field-input mt-1" value={newBoMode} onChange={(e) => setNewBoMode(e.target.value as 'warn' | 'block')}>
                <option value="warn">Warn editor</option>
                <option value="block">Hard block</option>
              </select>
            </div>
            <button type="button" onClick={handleAddBlackout} className="btn btn-outline h-10">
              <Plus className="size-3.5" />
              Add rule
            </button>
          </div>
        </section>

        {/* Save Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="min-w-0">
            {saveNotice && (
              <div className={`ember-alert ${saveNotice.error ? 'ember-alert-error' : 'ember-alert-info'} py-2 px-3 text-xs`}>
                {saveNotice.error ? <AlertTriangle className="size-3.5 shrink-0" /> : <ShieldCheck className="size-3.5 shrink-0" />}
                <span>
                  {saveNotice.message}
                  {saveNotice.correlationId && <ErrorReference correlationId={saveNotice.correlationId} />}
                </span>
              </div>
            )}
            {!saveNotice && (
              <p className="text-xs text-[var(--color-on-surface-variant)] inline-flex items-center gap-1.5">
                <Info className="size-3.5 shrink-0" />
                Changes to timeliness grace windows and preferred slots apply immediately across all workspaces.
              </p>
            )}
          </div>
          <button type="submit" disabled={saving || busy} className="btn btn-primary">
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            Save scheduling policies
          </button>
        </div>
      </form>
    </div>
  );
}
