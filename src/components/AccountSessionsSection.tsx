import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { AccountSession } from '../types/auth';
import { listSessions, relativeTime, revokeOtherSessions, revokeSession, sortSessions } from '../utils/accountApi';
import { pushErrorToast, pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function AccountSessionsSection() {
  const [sessions, setSessions] = useState<AccountSession[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(async () => {
    try {
      setSessions(sortSessions(await listSessions()));
    } catch (err) {
      pushErrorToast(err, 'Could not load your sessions.');
      setSessions((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useFocusTrap({
    active: confirmOthers,
    containerRef: dialogRef,
    onEscape: () => setConfirmOthers(false),
    initialFocusRef: cancelRef,
  });

  const others = (sessions ?? []).filter((s) => !s.current);

  const signOutDevice = async (id: string) => {
    setBusyId(id);
    try {
      await revokeSession(id);
      pushToast('Session signed out.', 'success');
      await refresh();
    } catch (err) {
      pushErrorToast(err, 'Could not sign out that device.');
    } finally {
      setBusyId(null);
    }
  };

  const signOutOthers = async () => {
    setBulkBusy(true);
    try {
      await revokeOtherSessions();
      pushToast('Session signed out.', 'success');
      setConfirmOthers(false);
      await refresh();
    } catch (err) {
      pushErrorToast(err, 'Could not sign out other devices.');
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <section aria-labelledby="account-sessions-title" className="ember-card p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="account-sessions-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
            Where you&apos;re signed in
          </h2>
          <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
            Each browser or device has its own session. Sessions end after 30 days idle or 90 days total.
          </p>
        </div>
        {others.length > 0 && (
          <button type="button" className="btn btn-outline" onClick={() => setConfirmOthers(true)}>
            Sign out other devices
          </button>
        )}
      </div>

      {sessions === null ? (
        <p role="status" className="text-sm text-[var(--color-on-surface-variant)] flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Loading sessions
        </p>
      ) : (
        <>
          <ul className="divide-y divide-[var(--color-outline-variant)] border border-[var(--color-outline-variant)] rounded-[var(--radius-xl)]">
            {sessions.map((s) => (
              <li key={s.id} className="p-4 flex flex-col md:flex-row md:items-center gap-3 md:gap-6">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-[var(--color-on-surface)] truncate">{s.device}</span>
                    {s.current && <span className="ember-badge ember-badge-info">This device</span>}
                  </div>
                </div>
                <div className="text-sm tabular-nums text-[var(--color-on-surface-variant)] md:w-44">
                  Last active {relativeTime(s.lastSeenAt)}
                </div>
                <div className="text-sm tabular-nums text-[var(--color-on-surface-variant)] md:w-44">
                  Signed in {formatDate(s.createdAt)}
                </div>
                <div className="md:w-40 md:text-right">
                  {!s.current && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={busyId === s.id}
                      aria-busy={busyId === s.id}
                      onClick={() => void signOutDevice(s.id)}
                    >
                      {busyId === s.id && <Loader2 className="size-3.5 animate-spin" />}
                      Sign out device
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {others.length === 0 && (
            <p className="text-sm text-[var(--color-on-surface-variant)]">You&apos;re only signed in on this device.</p>
          )}
        </>
      )}

      {confirmOthers && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sign-out-others-title"
          aria-describedby="sign-out-others-desc"
          className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
        >
          <div ref={dialogRef} className="ember-modal w-full max-w-[440px] space-y-4">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="size-5 text-[var(--color-error)] shrink-0" />
              <h2 id="sign-out-others-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
                Sign out other devices?
              </h2>
            </div>
            <p id="sign-out-others-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
              This ends {others.length} other {others.length === 1 ? 'session' : 'sessions'}. You stay signed in here.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button ref={cancelRef} type="button" className="btn btn-outline" onClick={() => setConfirmOthers(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-destructive"
                disabled={bulkBusy}
                aria-busy={bulkBusy}
                onClick={() => void signOutOthers()}
              >
                {bulkBusy && <Loader2 className="size-4 animate-spin" />}
                Sign out other devices
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
