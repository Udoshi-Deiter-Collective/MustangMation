import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  List,
  Lock,
  Send,
  ShieldAlert,
  ShieldCheck,
  UserCog,
} from 'lucide-react';
import { AUDIT_ACTION_GROUPS, type AuditActorOption, type AuditEvent, type AuditGroupId, type AuditPage } from '../types/auth';
import {
  AUDIT_METHOD_LABELS,
  AUDIT_OUTCOME_META,
  formatAuditTime,
  listAudit,
  listAuditActors,
  type AuditQuery,
} from '../utils/adminUsersApi';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { pushToast } from '../utils/toast';
import { ErrorReference } from './ErrorReference';
import { DateRangePicker } from './aicanvas/andromeda/components/DateRangePicker';

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoDate(iso: string): Date | null {
  if (!iso) return null;
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

const PAGE_SIZE = 50;
const GROUP_IDS = Object.keys(AUDIT_ACTION_GROUPS) as AuditGroupId[];
const OUTCOMES: Array<{ id: '' | 'success' | 'failure'; label: string }> = [
  { id: '', label: 'All' },
  { id: 'success', label: 'Success' },
  { id: 'failure', label: 'Failure' },
];

function actionLabel(action: string): string {
  const text = action.replace('.', ' ').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function AuditRailIcon({ event }: { event: AuditEvent }) {
  if (event.outcome === 'failure') {
    return (
      <span className="size-7 rounded-full border border-[var(--color-error)]/40 bg-[var(--color-error-container)] text-[var(--color-error)] flex items-center justify-center shrink-0">
        <ShieldAlert className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  const lower = event.action.toLowerCase();
  if (lower.startsWith('auth') || lower.includes('login') || lower.includes('session')) {
    return (
      <span className="size-7 rounded-full border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface)] flex items-center justify-center shrink-0">
        <KeyRound className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (lower.includes('credential') || lower.includes('token') || lower.includes('secret')) {
    return (
      <span className="size-7 rounded-full border border-[var(--color-primary-strong)]/35 bg-[var(--color-primary-container)] text-[var(--color-primary-strong)] flex items-center justify-center shrink-0">
        <Lock className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (lower.includes('user') || lower.includes('invite') || lower.includes('role')) {
    return (
      <span className="size-7 rounded-full border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-tertiary)] flex items-center justify-center shrink-0">
        <UserCog className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (lower.includes('publish')) {
    return (
      <span className="size-7 rounded-full border border-[var(--color-success)]/35 bg-[var(--color-success-container)] text-[var(--color-success)] flex items-center justify-center shrink-0">
        <Send className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="size-7 rounded-full border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] flex items-center justify-center shrink-0">
      <ShieldCheck className="size-3.5" aria-hidden="true" />
    </span>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row gap-0.5 sm:gap-3">
      <dt className="sm:w-36 shrink-0 text-xs text-[var(--color-on-surface-variant)]">{label}</dt>
      <dd className="text-xs text-[var(--color-on-surface)] min-w-0 break-words">{children}</dd>
    </div>
  );
}

function EventDetail({ event }: { event: AuditEvent }) {
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      pushToast('Reference copied.', 'success');
    } catch {
      pushToast('Press Ctrl+C to copy.');
    }
  }
  return (
    <dl className="space-y-1.5 px-4 py-3">
      <DetailRow label="Actor">{event.actorLabel}</DetailRow>
      <DetailRow label="Role at the time">{event.actorRole ?? 'Unknown'}</DetailRow>
      <DetailRow label="Target name">{event.targetLabel ?? 'None'}</DetailRow>
      <DetailRow label="Correlation ID">
        {event.correlationId ? (
          <span className="inline-flex flex-wrap items-center gap-2 min-w-0">
            <span className="font-mono break-all">{event.correlationId}</span>
            <button
              type="button"
              className="btn-icon-sm shrink-0"
              aria-label="Copy correlation ID"
              title="Copy correlation ID"
              onClick={() => void copy(event.correlationId as string)}
            >
              <Copy className="size-3.5" aria-hidden="true" />
            </button>
          </span>
        ) : (
          'None'
        )}
      </DetailRow>
      <DetailRow label="Client address">{event.clientAddress ?? 'Not recorded'}</DetailRow>
      <DetailRow label="Method">{event.method ? AUDIT_METHOD_LABELS[event.method] : 'Not recorded'}</DetailRow>
    </dl>
  );
}

export function AdminAuditSection() {
  const [group, setGroup] = useState<AuditGroupId | ''>('');
  const [userId, setUserId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [outcome, setOutcome] = useState<'' | 'success' | 'failure'>('');
  const [cursor, setCursor] = useState<{ before?: string; after?: string }>({});
  const [page, setPage] = useState<AuditPage | null>(null);
  const [actors, setActors] = useState<AuditActorOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'table' | 'rail'>('table');
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Offset of the first visible row, so "Showing a-b" works with cursor paging and no total.
  const [offset, setOffset] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    listAuditActors()
      .then(setActors)
      .catch(() => setActors([]));
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    const query: AuditQuery = { group, userId, from, to, outcome, ...cursor };
    try {
      const res = await listAudit(query);
      if (mine !== seq.current) return;
      setPage(res);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(toErrorNotice(err, 'Could not load the audit trail.'));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [group, userId, from, to, outcome, cursor]);

  useEffect(() => {
    void load();
  }, [load]);

  function resetPaging() {
    setCursor({});
    setOffset(0);
    setExpanded(null);
  }

  const filtered = Boolean(group || userId || from || to || outcome);
  function clearFilters() {
    setGroup('');
    setUserId('');
    setFrom('');
    setTo('');
    setOutcome('');
    resetPaging();
  }

  const events = page?.events ?? [];
  const showing = events.length > 0 ? `Showing ${offset + 1}-${offset + events.length}` : '';

  const filterBar = (
    <div className="flex flex-wrap items-end gap-3 p-4 border-b border-[var(--color-outline-variant)]">
      <div>
        <label htmlFor="audit-group" className="field-label text-xs">Action</label>
        <select
          id="audit-group"
          className="field-select mt-1"
          value={group}
          onChange={(e) => {
            setGroup(e.target.value as AuditGroupId | '');
            resetPaging();
          }}
        >
          <option value="">All actions</option>
          {GROUP_IDS.map((id) => (
            <option key={id} value={id}>{AUDIT_ACTION_GROUPS[id].label}</option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="audit-user" className="field-label text-xs">User</label>
        <select
          id="audit-user"
          className="field-select mt-1"
          value={userId}
          onChange={(e) => {
            setUserId(e.target.value);
            resetPaging();
          }}
        >
          <option value="">All users</option>
          {actors.map((a) => (
            <option key={a.id} value={a.id}>{a.label}</option>
          ))}
        </select>
      </div>
      <div>
        <span className="field-label text-xs block">Date range</span>
        <div className="mt-1">
          <DateRangePicker
            value={
              from && to && parseIsoDate(from) && parseIsoDate(to)
                ? { start: parseIsoDate(from)!, end: parseIsoDate(to)! }
                : undefined
            }
            onChange={(range) => {
              setFrom(toIsoDate(range.start));
              setTo(toIsoDate(range.end));
              resetPaging();
            }}
          />
        </div>
      </div>
      <div>
        <p id="audit-outcome-label" className="field-label text-xs">Outcome</p>
        <div role="radiogroup" aria-labelledby="audit-outcome-label" className="ember-segmented mt-1">
          {OUTCOMES.map((o) => (
            <button
              key={o.label}
              type="button"
              role="radio"
              aria-checked={outcome === o.id}
              onClick={() => {
                setOutcome(o.id);
                resetPaging();
              }}
              className={`ember-segmented-btn ${outcome === o.id ? 'ember-segmented-btn-active' : ''}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!filtered} onClick={clearFilters}>
        Clear filters
      </button>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[var(--color-outline-variant)] flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">Audit trail</p>
          <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
            Who did what, and when
          </h1>
          <p className="mt-2 max-w-[68ch] text-sm text-[var(--color-on-surface-variant)]">
            Read-only and append-only. Credential values are never recorded.
          </p>
        </div>

        <div role="group" aria-label="Audit trail layout" className="ember-segmented shrink-0">
          <button
            type="button"
            aria-pressed={viewMode === 'table'}
            onClick={() => setViewMode('table')}
            className={`ember-segmented-btn inline-flex items-center gap-1.5 ${
              viewMode === 'table' ? 'ember-segmented-btn-active' : ''
            }`}
          >
            <List className="size-3.5" aria-hidden="true" />
            Table
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'rail'}
            onClick={() => setViewMode('rail')}
            className={`ember-segmented-btn inline-flex items-center gap-1.5 ${
              viewMode === 'rail' ? 'ember-segmented-btn-active' : ''
            }`}
          >
            <Activity className="size-3.5" aria-hidden="true" />
            Timeline
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="flex-1">
            <p className="text-sm font-semibold">Could not load the audit trail.</p>
            <ErrorReference correlationId={error.correlationId} className="mt-1" />
            <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => void load()}>
              Retry loading
            </button>
          </div>
        </div>
      )}

      <div className="ember-card">
        <div className="md:hidden p-4 border-b border-[var(--color-outline-variant)]">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            aria-expanded={filtersOpen}
            aria-controls="audit-filters"
            onClick={() => setFiltersOpen((v) => !v)}
          >
            Filters
          </button>
        </div>
        <div id="audit-filters" className={filtersOpen ? 'block' : 'hidden md:block'}>{filterBar}</div>

        {viewMode === 'rail' ? (
          <div className="overflow-y-auto max-h-[640px] p-4 sm:p-5" aria-busy={loading} data-testid="audit-timeline-rail">
            {page === null && loading && (
              <div className="space-y-3" aria-hidden="true">
                {Array.from({ length: 5 }, (_, i) => (
                  <div key={`sk-rail-${i}`} className="flex items-center gap-3">
                    <div className="size-7 rounded-full bg-[var(--color-surface-container)] animate-pulse shrink-0" />
                    <div className="h-11 flex-1 rounded-[var(--radius-md)] bg-[var(--color-surface-container)] animate-pulse" />
                  </div>
                ))}
              </div>
            )}
            {events.length > 0 && (
              <ol className="relative space-y-2.5 before:content-[''] before:absolute before:left-[13px] before:top-4 before:bottom-4 before:w-px before:bg-[var(--color-outline-variant)]">
                {events.map((event) => {
                  const open = expanded === event.id;
                  const outcomeMeta = AUDIT_OUTCOME_META[event.outcome] ?? {
                  label: String(event.outcome ?? 'Unknown'),
                  badge: 'ember-badge-neutral',
                };
                  return (
                    <li key={event.id} className="relative flex items-start gap-3">
                      <div className="relative z-10 mt-1 bg-[var(--color-surface)] rounded-full">
                        <AuditRailIcon event={event} />
                      </div>
                      <div
                        className={`min-w-0 flex-1 rounded-[var(--radius-lg)] border transition-colors ${
                          open
                            ? 'border-[var(--color-outline)] bg-[var(--color-surface-container-low)]'
                            : 'border-[var(--color-outline-variant)] bg-[var(--color-surface)] hover:bg-[var(--color-table-row-hover)]'
                        }`}
                      >
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`${open ? 'Hide' : 'Show'} details for ${actionLabel(event.action)}`}
                          onClick={() => setExpanded(open ? null : event.id)}
                          className="w-full text-left px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-[var(--color-on-surface)]">
                                {actionLabel(event.action)}
                              </span>
                              <span className={`ember-badge min-h-[20px] px-1.5 text-[11px] ${outcomeMeta.badge}`}>
                                {outcomeMeta.label}
                              </span>
                              {event.targetLabel && (
                                <span className="text-xs text-[var(--color-on-surface-variant)] truncate max-w-[32ch]">
                                  · {event.targetLabel}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[var(--color-on-surface-variant)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span>{event.actorLabel}</span>
                              {event.correlationId && (
                                <span className="font-mono text-[11px] opacity-80">
                                  ref {event.correlationId.slice(0, 8)}
                                </span>
                              )}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-xs text-[var(--color-on-surface-variant)]">
                            <time dateTime={event.occurredAt} title={event.occurredAt} className="tabular-nums">
                              {formatAuditTime(event.occurredAt)}
                            </time>
                            {open ? (
                              <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                            )}
                          </div>
                        </button>
                        {open && (
                          <div className="border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/70">
                            <EventDetail event={event} />
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        ) : (
        <div className="overflow-auto max-h-[640px]" aria-busy={loading}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="text-left text-xs font-semibold text-[var(--color-on-surface-variant)] bg-[var(--color-table-header-bg)]">
                <th scope="col" className="px-4 py-3">Time</th>
                <th scope="col" className="px-4 py-3">User</th>
                <th scope="col" className="px-4 py-3">Action</th>
                <th scope="col" className="px-4 py-3">Target</th>
                <th scope="col" className="px-4 py-3">Outcome</th>
                <th scope="col" className="px-4 py-3">Reference</th>
              </tr>
            </thead>
            <tbody>
              {page === null && loading &&
                Array.from({ length: 5 }, (_, i) => (
                  <tr key={`sk-${i}`} className="h-12 border-t border-[var(--color-outline-variant)]" aria-hidden="true">
                    <td colSpan={6} className="px-4 py-2">
                      <div className="h-4 rounded bg-[var(--color-surface-container)] animate-pulse" />
                    </td>
                  </tr>
                ))}
              {events.map((event) => {
                const open = expanded === event.id;
                const outcomeMeta = AUDIT_OUTCOME_META[event.outcome] ?? {
                  label: String(event.outcome ?? 'Unknown'),
                  badge: 'ember-badge-neutral',
                };
                return (
                  <Fragment key={event.id}>
                    <tr
                      className="h-12 border-t border-[var(--color-outline-variant)] hover:bg-[var(--color-table-row-hover)] cursor-pointer"
                      onClick={() => setExpanded(open ? null : event.id)}
                    >
                      <td className="px-4 py-2 whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            className="btn-icon-sm"
                            aria-expanded={open}
                            aria-label={`${open ? 'Hide' : 'Show'} details for ${actionLabel(event.action)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpanded(open ? null : event.id);
                            }}
                          >
                            {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
                          </button>
                          <AuditRailIcon event={event} />
                          <time dateTime={event.occurredAt} title={event.occurredAt} className="tabular-nums">
                            {formatAuditTime(event.occurredAt)}
                          </time>
                        </span>
                      </td>
                      <td className="px-4 py-2">{event.actorLabel}</td>
                      <td className="px-4 py-2">{actionLabel(event.action)}</td>
                      <td className="px-4 py-2 text-[var(--color-on-surface-variant)]">{event.targetLabel ?? ''}</td>
                      <td className="px-4 py-2"><span className={`ember-badge ${outcomeMeta.badge}`}>{outcomeMeta.label}</span></td>
                      <td className="px-4 py-2 font-mono text-xs text-[var(--color-on-surface-variant)]">
                        {event.correlationId ? event.correlationId.slice(0, 8) : ''}
                      </td>
                    </tr>
                    {open && (
                      <tr className="bg-[var(--color-surface-container-low)]">
                        <td colSpan={6}><EventDetail event={event} /></td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        )}

        {page !== null && events.length === 0 && !loading && !error && (
          <div className="p-12 text-center">
            {filtered ? (
              <p className="text-sm text-[var(--color-on-surface-variant)]">
                No events match these filters. Widen the date range or clear filters.
              </p>
            ) : (
              <>
                <p className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">No activity recorded yet</p>
                <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
                  Credential changes, sign-ins and admin actions will appear here.
                </p>
              </>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-t border-[var(--color-outline-variant)]">
          <p className="text-xs text-[var(--color-on-surface-variant)]" role="status">{showing}</p>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={loading || !page?.newerCursor}
              onClick={() => {
                if (!page?.newerCursor) return;
                setCursor({ after: page.newerCursor });
                setOffset((o) => Math.max(0, o - PAGE_SIZE));
                setExpanded(null);
              }}
            >
              Newer
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={loading || !page?.olderCursor}
              onClick={() => {
                if (!page?.olderCursor) return;
                setCursor({ before: page.olderCursor });
                setOffset((o) => o + PAGE_SIZE);
                setExpanded(null);
              }}
            >
              Older
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
