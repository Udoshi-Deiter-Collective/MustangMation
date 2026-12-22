import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Rss,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type {
  CalendarConnectionSummary,
  CalendarFeedTokenCreated,
  CalendarFeedTokenSummary,
  CalendarProviderReadiness,
  CalendarSyncDirection,
  RemoteCalendarOption,
} from '../types/calendar';
import {
  addInboundIcalConnection,
  calendarOAuthStartUrl,
  createCalendarFeed,
  disconnectCalendar,
  fetchCalendarFeeds,
  listConnectionRemoteCalendars,
  revokeCalendarFeed,
  scheduleExportIcsUrl,
  triggerCalendarSync,
  updateCalendarConnection,
} from '../utils/calendarApi';
import { pushErrorToast, pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';

const SWATCHES = ['#1D4ED8', '#0E7490', '#157F3D', '#B83F0A', '#7C3AED', '#6B645E'];

const PROVIDER_LABELS = {
  google: 'Google Calendar',
  outlook: 'Microsoft Outlook',
  ical_inbound: 'Inbound iCal Feed',
} as const;

interface CalendarConnectionsDrawerProps {
  open: boolean;
  onClose: () => void;
  connections: CalendarConnectionSummary[];
  providerReadiness: CalendarProviderReadiness;
  isAdmin: boolean;
  onOpenCalendarAdmin?: () => void;
  onChanged: () => Promise<void>;
}

export function CalendarConnectionsDrawer({
  open,
  onClose,
  connections,
  providerReadiness,
  isAdmin,
  onOpenCalendarAdmin,
  onChanged,
}: CalendarConnectionsDrawerProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useFocusTrap({ active: open, containerRef: modalRef, onEscape: onClose, initialFocusRef: closeRef });

  const [tab, setTab] = useState<'connections' | 'ical-out'>('connections');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [loadingCalsId, setLoadingCalsId] = useState<string | null>(null);
  const [remoteCalendars, setRemoteCalendars] = useState<Record<string, RemoteCalendarOption[]>>({});

  // Inbound iCal form
  const [icalLabel, setIcalLabel] = useState('');
  const [icalUrl, setIcalUrl] = useState('');
  const [icalColor, setIcalColor] = useState('#6B645E');
  const [addingIcal, setAddingIcal] = useState(false);

  // Outbound iCal feeds
  const [feeds, setFeeds] = useState<CalendarFeedTokenSummary[]>([]);
  const [icalFeedEnabled, setIcalFeedEnabled] = useState(true);
  const [loadingFeeds, setLoadingFeeds] = useState(false);
  const [newFeedName, setNewFeedName] = useState('MustangMation Editorial Feed');
  const [newFeedIncludeCompleted, setNewFeedIncludeCompleted] = useState(true);
  const [newFeedPlatforms, setNewFeedPlatforms] = useState<PublishPlatformId[]>([]);
  const [creatingFeed, setCreatingFeed] = useState(false);
  const [justCreatedFeed, setJustCreatedFeed] = useState<CalendarFeedTokenCreated | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<'https' | 'webcal' | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoadingFeeds(true);
    void fetchCalendarFeeds()
      .then((res) => {
        setFeeds(res.feeds);
        setIcalFeedEnabled(res.icalFeedEnabled);
      })
      .catch(() => undefined)
      .finally(() => setLoadingFeeds(false));
  }, [open]);

  if (!open) return null;

  const handleSync = async (connectionId: string) => {
    setSyncingId(connectionId);
    try {
      const { sync } = await triggerCalendarSync(connectionId);
      if (sync.error) {
        pushToast(`Sync error: ${sync.error}`, 'error');
      } else {
        const conflictMsg = sync.conflictsDetected > 0 ? ` · ${sync.conflictsDetected} conflict(s) flagged` : '';
        pushToast(`Synced: ${sync.pulledCount} pulled, ${sync.pushedCount} pushed${conflictMsg}.`, 'success');
      }
      await onChanged();
    } catch (err) {
      pushErrorToast(err, 'Calendar sync failed.');
    } finally {
      setSyncingId(null);
    }
  };

  const handleLoadRemoteCalendars = async (connectionId: string) => {
    setLoadingCalsId(connectionId);
    try {
      const { calendars } = await listConnectionRemoteCalendars(connectionId);
      setRemoteCalendars((prev) => ({ ...prev, [connectionId]: calendars }));
    } catch (err) {
      pushErrorToast(err, 'Could not fetch calendars from provider.');
    } finally {
      setLoadingCalsId(null);
    }
  };

  const handlePatchConnection = async (
    connectionId: string,
    patch: Parameters<typeof updateCalendarConnection>[1],
  ) => {
    try {
      await updateCalendarConnection(connectionId, patch);
      await onChanged();
      pushToast('Calendar connection updated.', 'success');
    } catch (err) {
      pushErrorToast(err, 'Could not update calendar connection.');
    }
  };

  const handleDisconnect = async (connectionId: string, label: string) => {
    try {
      await disconnectCalendar(connectionId);
      await onChanged();
      pushToast(`Disconnected ${label}.`, 'success');
    } catch (err) {
      pushErrorToast(err, 'Could not disconnect calendar.');
    }
  };

  const handleAddInboundIcal = async (e: FormEvent) => {
    e.preventDefault();
    if (!icalLabel.trim() || !icalUrl.trim()) return;
    setAddingIcal(true);
    try {
      const res = await addInboundIcalConnection({
        label: icalLabel.trim(),
        feedUrl: icalUrl.trim(),
        color: icalColor,
      });
      pushToast(`Connected "${icalLabel.trim()}" (${res.sync.pulledCount} events loaded).`, 'success');
      setIcalLabel('');
      setIcalUrl('');
      await onChanged();
    } catch (err) {
      pushErrorToast(err, 'Could not connect inbound iCal feed.');
    } finally {
      setAddingIcal(false);
    }
  };

  const handleCreateFeed = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingFeed(true);
    try {
      const created = await createCalendarFeed({
        name: newFeedName.trim() || 'Studio Schedule Feed',
        includeCompleted: newFeedIncludeCompleted,
        platforms: newFeedPlatforms.length > 0 ? newFeedPlatforms : null,
      });
      setJustCreatedFeed(created);
      setFeeds((prev) => [created.feed, ...prev]);
      pushToast('Live iCal feed URL created. Copy it now — the token is shown only once.', 'success');
    } catch (err) {
      pushErrorToast(err, 'Could not create iCal feed.');
    } finally {
      setCreatingFeed(false);
    }
  };

  const handleRevokeFeed = async (feedId: string) => {
    try {
      await revokeCalendarFeed(feedId);
      setFeeds((prev) => prev.filter((f) => f.id !== feedId));
      if (justCreatedFeed?.feed.id === feedId) setJustCreatedFeed(null);
      pushToast('iCal feed revoked.', 'success');
    } catch (err) {
      pushErrorToast(err, 'Could not revoke iCal feed.');
    }
  };

  const copyFeedUrl = (kind: 'https' | 'webcal', url: string) => {
    void navigator.clipboard?.writeText(url);
    setCopiedUrl(kind);
    pushToast('Subscription URL copied.', 'success');
    setTimeout(() => setCopiedUrl((c) => (c === kind ? null : c)), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 ember-modal-scrim">
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cal-conn-title"
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto ember-card shadow-[var(--shadow-3)] p-5 sm:p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-[var(--color-outline-variant)]">
          <div>
            <p className="ember-overline text-[var(--color-primary-strong)]">External Calendars &amp; Feeds</p>
            <h2 id="cal-conn-title" className="mt-0.5 text-lg font-semibold text-[var(--color-on-surface)]">
              Connect Google Calendar, Outlook &amp; iCal
            </h2>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close calendar connections" className="btn-icon btn-icon-sm">
            <X className="size-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setTab('connections')}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                tab === 'connections'
                  ? 'bg-[var(--color-surface)] text-[var(--color-on-surface)] shadow-[var(--shadow-1)]'
                  : 'text-[var(--color-on-surface-variant)]'
              }`}
            >
              <Link2 className="size-3.5" />
              Connected Calendars ({connections.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('ical-out')}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                tab === 'ical-out'
                  ? 'bg-[var(--color-surface)] text-[var(--color-on-surface)] shadow-[var(--shadow-1)]'
                  : 'text-[var(--color-on-surface-variant)]'
              }`}
            >
              <Rss className="size-3.5" />
              iCal / Apple Subscribe ({feeds.length})
            </button>
          </div>

          {isAdmin && onOpenCalendarAdmin && (
            <button
              type="button"
              onClick={() => { onClose(); onOpenCalendarAdmin(); }}
              className="btn btn-outline btn-sm text-xs"
            >
              <Settings2 className="size-3.5" />
              Admin OAuth Setup
            </button>
          )}
        </div>

        {tab === 'connections' && (
          <div className="space-y-5">
            {/* OAuth Connect Buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-[var(--color-on-surface)]">Google Calendar</span>
                    <span className={`ember-badge ${providerReadiness.google ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
                      {providerReadiness.google ? 'OAuth Ready' : 'Not configured'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                    Push MustangMation slots to Google Calendar and overlay your Google events with two-way sync.
                  </p>
                </div>
                {providerReadiness.google ? (
                  <a href={calendarOAuthStartUrl('google', 'calendar')} className="btn btn-primary btn-sm justify-center">
                    <ExternalLink className="size-3.5" />
                    Connect Google Calendar
                  </a>
                ) : (
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    Ask an Admin to add Google OAuth credentials in <strong>Admin → Calendar &amp; Scheduling</strong>.
                  </p>
                )}
              </div>

              <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-[var(--color-on-surface)]">Microsoft Outlook / 365</span>
                    <span className={`ember-badge ${providerReadiness.outlook ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
                      {providerReadiness.outlook ? 'OAuth Ready' : 'Not configured'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                    Sync publication slots and busy events two-way with Outlook.com or Microsoft 365 calendars.
                  </p>
                </div>
                {providerReadiness.outlook ? (
                  <a href={calendarOAuthStartUrl('outlook', 'calendar')} className="btn btn-primary btn-sm justify-center">
                    <ExternalLink className="size-3.5" />
                    Connect Outlook Calendar
                  </a>
                ) : (
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    Ask an Admin to add Outlook OAuth credentials in <strong>Admin → Calendar &amp; Scheduling</strong>.
                  </p>
                )}
              </div>
            </div>

            {/* Active Connections List */}
            {connections.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-on-surface-variant)]">
                  Active workspace connections
                </h3>
                {connections.map((conn) => {
                  const calChoices = remoteCalendars[conn.id];
                  return (
                    <div
                      key={conn.id}
                      className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className="mt-1 size-3 rounded-full shrink-0 border border-black/15"
                            style={{ backgroundColor: conn.color }}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-sm text-[var(--color-on-surface)]">{conn.label}</span>
                              <span className="ember-badge ember-badge-neutral text-[11px]">{PROVIDER_LABELS[conn.provider]}</span>
                              {!conn.enabled && <span className="ember-badge ember-badge-warning text-[11px]">Paused</span>}
                            </div>
                            <p className="text-xs text-[var(--color-on-surface-variant)] truncate mt-0.5">
                              {conn.accountEmail ? `${conn.accountEmail} · ` : ''}
                              {conn.externalCalendarName || conn.externalCalendarId}
                              {conn.lastSyncedAt ? ` · Last synced ${new Date(conn.lastSyncedAt).toLocaleString()}` : ' · Not synced yet'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={syncingId === conn.id}
                            onClick={() => void handleSync(conn.id)}
                            className="btn btn-outline btn-sm"
                          >
                            <RefreshCw className={`size-3.5 ${syncingId === conn.id ? 'animate-spin' : ''}`} />
                            Sync now
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDisconnect(conn.id, conn.label)}
                            aria-label={`Disconnect ${conn.label}`}
                            className="btn-icon btn-icon-sm text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)]"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>

                      {conn.lastError && (
                        <div className="ember-alert ember-alert-error text-xs py-2">
                          <AlertTriangle className="size-3.5 shrink-0" />
                          <span>{conn.lastError}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--color-outline-variant)] text-xs">
                        {conn.provider !== 'ical_inbound' && (
                          <>
                            <select
                              aria-label="Sync direction"
                              className="field-input w-auto py-1 text-xs"
                              value={conn.syncDirection}
                              onChange={(e) =>
                                void handlePatchConnection(conn.id, { syncDirection: e.target.value as CalendarSyncDirection })
                              }
                            >
                              <option value="two_way">Two-way sync</option>
                              <option value="push_only">Push Studio slots only</option>
                              <option value="pull_only">Overlay external events only</option>
                            </select>

                            {calChoices ? (
                              <select
                                aria-label="Target calendar"
                                className="field-input w-auto max-w-[220px] py-1 text-xs"
                                value={conn.externalCalendarId}
                                onChange={(e) => {
                                  const picked = calChoices.find((c) => c.id === e.target.value);
                                  void handlePatchConnection(conn.id, {
                                    externalCalendarId: e.target.value,
                                    externalCalendarName: picked?.name ?? e.target.value,
                                  });
                                }}
                              >
                                {calChoices.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}{c.primary ? ' (Primary)' : ''}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <button
                                type="button"
                                disabled={loadingCalsId === conn.id}
                                onClick={() => void handleLoadRemoteCalendars(conn.id)}
                                className="btn btn-outline btn-sm text-xs"
                              >
                                {loadingCalsId === conn.id ? <Loader2 className="size-3 animate-spin" /> : <Calendar className="size-3" />}
                                Choose calendar
                              </button>
                            )}
                          </>
                        )}

                        <div className="flex items-center gap-1 ml-auto">
                          {SWATCHES.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              aria-label={`Color ${hex}`}
                              onClick={() => void handlePatchConnection(conn.id, { color: hex })}
                              className={`size-4 rounded-full border cursor-pointer ${
                                conn.color.toLowerCase() === hex.toLowerCase() ? 'ring-2 ring-offset-1 ring-[var(--color-primary)]' : 'border-black/15'
                              }`}
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>

                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={conn.enabled}
                            onChange={(e) => void handlePatchConnection(conn.id, { enabled: e.target.checked })}
                            className="size-3.5 accent-[var(--color-primary)]"
                          />
                          Enabled
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Inbound iCal Feed Form */}
            <form
              onSubmit={(e) => void handleAddInboundIcal(e)}
              className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-outline)] p-4 space-y-3"
            >
              <div>
                <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">
                  Overlay an inbound iCal / Apple Calendar URL (`.ics`)
                </h3>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  Paste any public <code>https://</code> or <code>webcal://</code> iCal URL (e.g. Apple iCloud Calendar, team holidays, or editorial calendar) to overlay its events on your MustangMation calendar.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr_auto] gap-2.5 items-end">
                <div>
                  <label htmlFor="in-ical-label" className="field-label">Calendar name</label>
                  <input
                    id="in-ical-label"
                    type="text"
                    required
                    className="field-input mt-1"
                    placeholder="e.g. Apple iCloud"
                    value={icalLabel}
                    onChange={(e) => setIcalLabel(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="in-ical-url" className="field-label">iCal / Webcal URL</label>
                  <input
                    id="in-ical-url"
                    type="text"
                    required
                    className="field-input mt-1 font-mono text-xs"
                    placeholder="webcal://p12-caldav.icloud.com/published/2/…"
                    value={icalUrl}
                    onChange={(e) => setIcalUrl(e.target.value)}
                  />
                </div>
                <button type="submit" disabled={addingIcal} className="btn btn-outline h-10">
                  {addingIcal ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                  Add feed
                </button>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-[var(--color-on-surface-variant)]">
                <span>Overlay color:</span>
                {SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setIcalColor(hex)}
                    className={`size-4 rounded-full border cursor-pointer ${
                      icalColor === hex ? 'ring-2 ring-offset-1 ring-[var(--color-primary)]' : 'border-black/15'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </form>
          </div>
        )}

        {tab === 'ical-out' && (
          <div className="space-y-5">
            {/* One-click snapshot export */}
            <div className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">One-time `.ics` calendar export</h3>
                <p className="text-xs text-[var(--color-on-surface-variant)]">
                  Download a static snapshot of your scheduled publications to import directly into Apple Calendar, Outlook, or Google Calendar.
                </p>
              </div>
              <a href={scheduleExportIcsUrl()} download="mustangmation-schedule.ics" className="btn btn-outline btn-sm shrink-0">
                <Download className="size-3.5" />
                Download .ics
              </a>
            </div>

            {!icalFeedEnabled ? (
              <div className="ember-alert ember-alert-warning text-xs">
                <AlertTriangle className="size-4 shrink-0" />
                <span>Live outbound iCal subscription feeds are currently disabled in Admin → Calendar &amp; Scheduling.</span>
              </div>
            ) : (
              <>
                {/* Newly created token banner */}
                {justCreatedFeed && (
                  <div className="rounded-[var(--radius-lg)] border border-[var(--color-success)]/40 bg-[var(--color-success-container)]/30 p-4 space-y-3 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-[var(--color-on-success-container)]">
                      <CheckCircle2 className="size-4 shrink-0" />
                      Live iCal subscription feed created — copy your secret URL now (it will not be shown again)
                    </div>
                    <div className="space-y-2">
                      <div>
                        <span className="font-medium text-[var(--color-on-surface)]">HTTPS Feed URL (Google Calendar / Outlook):</span>
                        <div className="mt-1 flex items-center gap-2">
                          <code className="flex-1 px-2.5 py-1.5 rounded bg-[var(--color-surface)] border border-[var(--color-outline-variant)] font-mono text-[11px] truncate">
                            {justCreatedFeed.feedUrl}
                          </code>
                          <button type="button" onClick={() => copyFeedUrl('https', justCreatedFeed.feedUrl)} className="btn btn-primary btn-sm">
                            {copiedUrl === 'https' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            Copy
                          </button>
                        </div>
                      </div>
                      <div>
                        <span className="font-medium text-[var(--color-on-surface)]">Apple Calendar (webcal://):</span>
                        <div className="mt-1 flex items-center gap-2">
                          <code className="flex-1 px-2.5 py-1.5 rounded bg-[var(--color-surface)] border border-[var(--color-outline-variant)] font-mono text-[11px] truncate">
                            {justCreatedFeed.webcalUrl}
                          </code>
                          <button type="button" onClick={() => copyFeedUrl('webcal', justCreatedFeed.webcalUrl)} className="btn btn-outline btn-sm">
                            {copiedUrl === 'webcal' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            Copy
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Create Feed Form */}
                <form onSubmit={(e) => void handleCreateFeed(e)} className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Create a live subscribable `.ics` feed</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
                    <div>
                      <label htmlFor="feed-name" className="field-label">Feed label</label>
                      <input
                        id="feed-name"
                        type="text"
                        required
                        className="field-input mt-1"
                        value={newFeedName}
                        onChange={(e) => setNewFeedName(e.target.value)}
                      />
                    </div>
                    <button type="submit" disabled={creatingFeed} className="btn btn-primary h-10">
                      {creatingFeed ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
                      Generate feed URL
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newFeedIncludeCompleted}
                        onChange={(e) => setNewFeedIncludeCompleted(e.target.checked)}
                        className="size-3.5 accent-[var(--color-primary)]"
                      />
                      Include already published history
                    </label>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[var(--color-on-surface-variant)]">Filter platforms (empty = all):</span>
                      {(['youtube', 'tiktok', 'instagram', 'facebook'] as PublishPlatformId[]).map((p) => {
                        const active = newFeedPlatforms.includes(p);
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() =>
                              setNewFeedPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]))
                            }
                            className={`px-2 py-0.5 rounded border cursor-pointer ${
                              active
                                ? 'border-[var(--color-primary-strong)] bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                                : 'border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)]'
                            }`}
                          >
                            {p}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </form>

                {/* Active Feeds Table */}
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-on-surface-variant)]">
                    Active subscription tokens
                  </h3>
                  {loadingFeeds ? (
                    <p className="text-xs text-[var(--color-on-surface-variant)]">Loading feeds…</p>
                  ) : feeds.length === 0 ? (
                    <p className="text-xs text-[var(--color-on-surface-variant)]">
                      No active live feed URLs yet. Generate one above to subscribe from Apple Calendar, Google Calendar, or Outlook.
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--color-outline-variant)] border border-[var(--color-outline-variant)] rounded-[var(--radius-md)]">
                      {feeds.map((f) => (
                        <div key={f.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div>
                            <p className="font-semibold text-sm text-[var(--color-on-surface)]">{f.name}</p>
                            <p className="text-[var(--color-on-surface-variant)] ember-data mt-0.5">
                              Token {f.prefix}… · Created {new Date(f.createdAt).toLocaleDateString()}
                              {f.lastAccessedAt ? ` · Last polled ${new Date(f.lastAccessedAt).toLocaleString()}` : ' · Never polled yet'}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRevokeFeed(f.id)}
                            className="btn btn-outline btn-sm text-[var(--color-error)]"
                          >
                            Revoke
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
