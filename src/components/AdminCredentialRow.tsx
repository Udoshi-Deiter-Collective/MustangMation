import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Trash2 } from 'lucide-react';
import { CREDENTIALS, type CredentialId } from '../types/admin';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';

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
  onReveal: (id: CredentialId, password: string) => Promise<string>;
}

export function AdminCredentialRow({
  credentialId,
  state,
  busy,
  onSave,
  onReveal,
}: AdminCredentialRowProps) {
  const meta = CREDENTIALS[credentialId];
  const badgeMeta = STATUS_META[state];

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
      const value = await onReveal(credentialId, password);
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
          <code className="font-mono text-[11px] text-[var(--color-on-surface-variant)] hidden sm:inline">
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
          placeholder={state === 'missing' ? `Paste ${meta.label}` : 'Paste replacement value'}
          className="field-input flex-1 min-w-[200px] font-mono text-xs"
        />
        <button type="submit" disabled={disabled || !draft.trim()} className="btn btn-secondary btn-sm shrink-0">
          Save
        </button>
        {state !== 'missing' && (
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
        {state === 'saved' && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => void handleRemove()}
            className="btn btn-destructive btn-sm shrink-0"
            aria-label={`Remove saved ${meta.label}`}
          >
            <Trash2 className="size-3.5" />
            Remove
          </button>
        )}
      </form>

      {revealing && (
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
        <p role="alert" className="mt-2 text-xs font-medium text-[var(--color-error)]">
          {rowError.message}{' '}
          <ErrorReference correlationId={rowError.correlationId} />
        </p>
      )}
    </div>
  );
}
