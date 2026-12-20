import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { CREDENTIALS, type CredentialId } from '../types/admin';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { oidcStartUrl } from '../utils/authApi';
import { ErrorReference } from './ErrorReference';
import { UndoDeleteButton } from './aicanvas/delete-button';

export type RevealProof = { password: string } | { reauth: true };

const STATUS_META = {
  saved: { label: 'Saved in studio', badge: 'ember-badge-success' },
  environment: { label: 'From env', badge: 'ember-badge-info' },
  missing: { label: 'Missing', badge: 'ember-badge-neutral' },
} as const;

interface AdminCredentialRowProps {
  credentialId: CredentialId;
  state: 'saved' | 'environment' | 'missing';
  busy: boolean;
  onSave: (id: CredentialId, value: string | null) => Promise<void>;
  onReveal: (id: CredentialId, proof: RevealProof) => Promise<string>;
  /** 'sso' replaces the password prompt with an Authentik re-authentication for accounts without a local password. */
  revealMode?: 'password' | 'sso';
  /** Admin section to return to after the Authentik round trip. */
  returnSection?: string;
  /** Reveal once on mount using the fresh re-authentication window (set after the redirect back). */
  autoReveal?: boolean;
  /** Called as soon as the auto-reveal is sent, so the parent consumes the one-time reauth window (a remount must not retry). */
  onAutoRevealStarted?: () => void;
}

export function AdminCredentialRow({
  credentialId,
  state,
  busy,
  onSave,
  onReveal,
  revealMode = 'password',
  returnSection = 'overview',
  autoReveal = false,
  onAutoRevealStarted,
}: AdminCredentialRowProps) {
  const meta = CREDENTIALS[credentialId] ?? { label: credentialId, env: '' };
  const resolvedState: 'saved' | 'environment' | 'missing' =
    state && Object.prototype.hasOwnProperty.call(STATUS_META, state) ? state : 'missing';
  const badgeMeta = STATUS_META[resolvedState];

  const [draft, setDraft] = useState('');
  const [revealing, setRevealing] = useState(false);
  const [password, setPassword] = useState('');
  const [visibleValue, setVisibleValue] = useState('');
  const [rowBusy, setRowBusy] = useState(false);
  const [rowError, setRowError] = useState<ErrorNotice | null>(null);

  useEffect(() => {
    if (!visibleValue) return;
    const timer = setTimeout(() => setVisibleValue(''), 30_000);
    const clearHidden = () => {
      if (document.hidden) setVisibleValue('');
    };
    document.addEventListener('visibilitychange', clearHidden);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', clearHidden);
    };
  }, [visibleValue]);

  const autoRevealed = useRef(false);
  useEffect(() => {
    if (!autoReveal || autoRevealed.current) return;
    autoRevealed.current = true;
    onAutoRevealStarted?.();
    setRowBusy(true);
    setRowError(null);
    onReveal(credentialId, { reauth: true })
      .then((value) => setVisibleValue(value))
      .catch((err: unknown) => {
        const notice = toErrorNotice(err, "We couldn't confirm it's you. Try again.");
        setRowError({ message: "We couldn't confirm it's you. Try again.", correlationId: notice.correlationId });
      })
      .finally(() => setRowBusy(false));
    // Runs once per mount; onReveal identity changes every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReveal, credentialId]);

  function reauthenticate() {
    window.location.assign(oidcStartUrl('reauth', `/?section=${encodeURIComponent(returnSection)}&credential=${encodeURIComponent(credentialId)}`));
  }

  const disabled = busy || rowBusy;

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim()) return;
    setRowBusy(true);
    setRowError(null);
    try {
      await onSave(credentialId, draft.trim());
      setDraft('');
      setVisibleValue('');
      setRevealing(false);
    } catch (err) {
      setRowError(toErrorNotice(err, 'Could not save credential.'));
    } finally {
      setRowBusy(false);
    }
  }

  async function handleRemove() {
    setRowBusy(true);
    setRowError(null);
    try {
      await onSave(credentialId, null);
      setVisibleValue('');
      setRevealing(false);
    } catch (err) {
      setRowError(toErrorNotice(err, 'Could not remove credential.'));
    } finally {
      setRowBusy(false);
    }
  }

  async function handleReveal(event: FormEvent) {
    event.preventDefault();
    setRowBusy(true);
    setRowError(null);
    try {
      const value = await onReveal(credentialId, { password });
      setVisibleValue(value);
      setRevealing(false);
    } catch (err) {
      setRowError(toErrorNotice(err, 'Could not reveal credential.'));
    } finally {
      setPassword('');
      setRowBusy(false);
    }
  }

  return (
    <div className="rounded-[12px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <KeyRound className="size-3.5 text-[var(--color-on-surface-variant)] shrink-0" />
          <label
            htmlFor={`cred-${credentialId}`}
            className="text-xs font-semibold text-[var(--color-on-surface)] truncate"
          >
            {meta.label}
          </label>
          <code className="font-mono text-xs text-[var(--color-on-surface-variant)] hidden sm:inline">
            {meta.env}
          </code>
        </div>
        <span className={`ember-badge ${badgeMeta.badge}`}>{badgeMeta.label}</span>
      </div>

      <form onSubmit={handleSave} className="mt-2.5 flex flex-wrap items-center gap-2">
        <input
          id={`cred-${credentialId}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={resolvedState === 'missing' ? `Paste ${meta.label}` : 'Paste replacement value'}
          className="field-input flex-1 min-w-[200px] font-mono text-xs"
        />
        <button type="submit" disabled={disabled || !draft.trim()} className="btn btn-secondary btn-sm shrink-0">
          Save
        </button>
        {resolvedState !== 'missing' && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setRowError(null);
              if (visibleValue || revealing) {
                setVisibleValue('');
                setPassword('');
                setRevealing(false);
              } else {
                setRevealing(true);
              }
            }}
            className="btn btn-outline btn-sm shrink-0"
          >
            {visibleValue || revealing ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            {visibleValue || revealing ? 'Hide' : 'Reveal'}
          </button>
        )}
        {resolvedState === 'saved' && (
          <UndoDeleteButton
            label="Remove"
            countingLabel="Undo remove"
            doneLabel="Removed"
            size="sm"
            disabled={disabled}
            onConfirm={handleRemove}
            ariaLabel={`Remove saved ${meta.label}`}
            className="shrink-0"
          />
        )}
      </form>

      {revealing && revealMode === 'sso' && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-[var(--color-outline-variant)] pt-3">
          <p className="flex-1 min-w-[180px] text-xs text-[var(--color-on-surface-variant)]">
            Your account signs in with Authentik. Confirm it&apos;s you by signing in again.
          </p>
          <button type="button" disabled={disabled} onClick={reauthenticate} className="btn btn-outline btn-sm">
            Re-authenticate with Authentik
          </button>
          <p className="basis-full text-xs text-[var(--color-on-surface-variant)]">Reveals are recorded in the audit trail.</p>
        </div>
      )}

      {revealing && revealMode === 'password' && (
        <form onSubmit={handleReveal} className="mt-3 flex flex-wrap items-end gap-2 border-t border-[var(--color-outline-variant)] pt-3">
          <div className="flex-1 min-w-[180px]">
            <label htmlFor={`reveal-pw-${credentialId}`} className="field-label text-xs">
              Confirm studio password to reveal
            </label>
            <input
              id={`reveal-pw-${credentialId}`}
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="field-input mt-1 text-xs"
            />
          </div>
          <button type="submit" disabled={disabled || !password} className="btn btn-outline btn-sm">
            Show value
          </button>
          <p className="basis-full text-xs text-[var(--color-on-surface-variant)]">Reveals are recorded in the audit trail.</p>
        </form>
      )}

      {visibleValue && (
        <div className="mt-3 border-t border-[var(--color-outline-variant)] pt-3">
          <label htmlFor={`visible-${credentialId}`} className="field-label text-xs">
            Visible for 30 seconds (clears automatically when tab hides)
          </label>
          <input
            id={`visible-${credentialId}`}
            readOnly
            autoComplete="off"
            value={visibleValue}
            className="field-input mt-1 font-mono text-xs"
          />
        </div>
      )}

      {rowError && (
        <p role="alert" className="mt-2 text-xs font-semibold text-[var(--color-error)]">
          {rowError.message}{' '}
          <ErrorReference correlationId={rowError.correlationId} />
        </p>
      )}
    </div>
  );
}
