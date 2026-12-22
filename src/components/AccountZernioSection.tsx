import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { ZernioConnectionStatus } from '../types/auth';
import {
  fetchZernioStatus, refreshZernioAccounts, relativeTime, removeZernioConnection, saveZernioAccountChoices, saveZernioKey,
} from '../utils/accountApi';
import { toErrorNotice } from '../utils/apiError';
import { pushToast } from '../utils/toast';
import { ErrorReference } from './ErrorReference';

const PLATFORMS: ReadonlyArray<{ id: PublishPlatformId; label: string }> = [
  { id: 'youtube', label: 'YouTube' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
];

type Action = 'load' | 'save' | 'refresh' | 'choose' | 'remove';

export function AccountZernioSection() {
  const [status, setStatus] = useState<ZernioConnectionStatus | null>(null);
  // Held only until it is saved; the server never sends a key back.
  const [apiKey, setApiKey] = useState('');
  const [pending, setPending] = useState<Action | null>('load');
  const [error, setError] = useState<{ message: string; correlationId?: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const run = async (action: Action, work: () => Promise<ZernioConnectionStatus>, done?: string): Promise<boolean> => {
    setPending(action);
    setError(null);
    try {
      setStatus(await work());
      if (done) pushToast(done, 'success');
      return true;
    } catch (err) {
      setError(toErrorNotice(err, 'Could not update your Zernio connection.'));
      return false;
    } finally {
      setPending(null);
    }
  };

  useEffect(() => {
    void run('load', fetchZernioStatus);
  }, []);

  const submitKey = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('save', () => saveZernioKey(apiKey.trim()), 'Zernio connected.')) setApiKey('');
  };

  const choose = (platform: PublishPlatformId, id: string) => {
    if (!status) return;
    const { [platform]: _previous, ...rest } = status.accountIds;
    // A choice whose account is gone would make the server refuse the whole update.
    const others = Object.fromEntries(
      Object.entries(rest).filter(([p, chosen]) => status.accounts.some((a) => a.platform === p && a.id === chosen)),
    );
    void run('choose', () => saveZernioAccountChoices(id ? { ...others, [platform]: id } : others), 'Account choice saved.');
  };

  const remove = async () => {
    await run('remove', async () => {
      await removeZernioConnection();
      return fetchZernioStatus();
    }, 'Zernio disconnected.');
    setConfirmRemove(false);
  };

  const busy = pending !== null;

  return (
    <section aria-labelledby="account-zernio-title" className="ember-card p-5 sm:p-6 space-y-5">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="account-zernio-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">Zernio</h2>
          {status && (
            <span className={`ember-badge ${status.connected ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
              {status.connected ? 'Connected' : 'Not connected'}
            </span>
          )}
        </div>
        <p className="text-sm text-[var(--color-on-surface-variant)] leading-5">
          Your videos publish to the social accounts connected to your own Zernio account. Nobody else in the studio can use or see your key.
        </p>
      </div>

      {error && (
        <div role="alert" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm">{error.message}</p>
            <ErrorReference correlationId={error.correlationId} className="mt-1" />
          </div>
        </div>
      )}

      {status && !status.inUse && (
        <p role="note" className="ember-alert ember-alert-info text-sm">
          The studio currently publishes through the direct platform APIs. Your Zernio connection is used once an admin switches the transport to Zernio.
        </p>
      )}

      {status?.connected && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">Social accounts</h3>
            <button
              type="button" className="btn btn-outline btn-sm" disabled={busy} aria-busy={pending === 'refresh'}
              onClick={() => void run('refresh', refreshZernioAccounts, 'Accounts refreshed.')}
            >
              {pending === 'refresh' ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              Refresh accounts
            </button>
          </div>
          <ul className="divide-y divide-[var(--color-outline-variant)]">
            {PLATFORMS.map(({ id, label }) => {
              const accounts = status.accounts.filter((a) => a.platform === id);
              const chosen = status.accountIds[id];
              const missing = chosen !== undefined && !accounts.some((a) => a.id === chosen);
              return (
                <li key={id} className="py-3 grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 sm:gap-4 items-center">
                  <span className="text-sm text-[var(--color-on-surface-variant)]">{label}</span>
                  {accounts.length > 1 || missing ? (
                    <div>
                      <select
                        aria-label={`${label} account`} className="field-input" disabled={busy}
                        value={missing ? '' : chosen ?? ''} onChange={(e) => choose(id, e.target.value)}
                      >
                        <option value="">Choose an account</option>
                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                      </select>
                      {missing && (
                        <p className="mt-1 text-xs text-[var(--color-error)]">
                          The account you chose is no longer connected in Zernio.{' '}
                          <button type="button" className="ember-link" disabled={busy} onClick={() => choose(id, '')}>Clear choice</button>
                        </p>
                      )}
                    </div>
                  ) : accounts.length === 1 ? (
                    <span className="inline-flex items-center gap-1.5 text-sm text-[var(--color-on-surface)] break-all">
                      <CheckCircle2 className="size-4 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                      {accounts[0].label}
                    </span>
                  ) : (
                    <span className="text-sm text-[var(--color-on-surface-variant)]">Not connected in Zernio</span>
                  )}
                </li>
              );
            })}
          </ul>
          {status.checkedAt && (
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              Last checked {relativeTime(status.checkedAt)}. After connecting an account in Zernio, refresh this list.
            </p>
          )}
        </div>
      )}

      <form onSubmit={(e) => void submitKey(e)} className="space-y-2 max-w-[520px]">
        <label htmlFor="zernio-key" className="field-label">{status?.connected ? 'Replace API key' : 'Zernio API key'}</label>
        <input
          id="zernio-key" type="password" autoComplete="off" spellCheck={false} className="field-input"
          value={apiKey} onChange={(e) => setApiKey(e.target.value)} aria-describedby="zernio-key-help"
        />
        <p id="zernio-key-help" className="text-xs text-[var(--color-on-surface-variant)]">
          Create a key in your{' '}
          <a href="https://zernio.com" target="_blank" rel="noopener noreferrer" className="ember-link inline-flex items-center gap-1">
            Zernio dashboard <ExternalLink className="size-3" aria-hidden="true" />
          </a>
          . It is checked, then stored encrypted and never shown again.
        </p>
        <button type="submit" className="btn btn-primary" disabled={busy || !apiKey.trim()} aria-busy={pending === 'save'}>
          {pending === 'save' && <Loader2 className="size-4 animate-spin" />}
          {status?.connected ? 'Replace key' : 'Connect Zernio'}
        </button>
      </form>

      {status?.connected && (
        <div className="pt-4 border-t border-[var(--color-outline-variant)] flex flex-wrap items-center gap-2">
          {confirmRemove ? (
            <>
              <p className="text-sm text-[var(--color-on-surface)]">Scheduled posts from your library will fail until you reconnect. Disconnect?</p>
              <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setConfirmRemove(false)}>Keep</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} aria-busy={pending === 'remove'} onClick={() => void remove()}>
                Disconnect
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setConfirmRemove(true)}>Disconnect Zernio</button>
          )}
        </div>
      )}
    </section>
  );
}
