import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Eye, EyeOff, Loader2 } from 'lucide-react';
import { AuthCardShell } from './AuthCardShell';
import { ErrorReference } from './ErrorReference';
import { acceptLink, inspectLink, oidcStartUrl } from '../utils/authApi';
import { lengthStatus, localPasswordError, PASSWORD_HELPER } from '../utils/passwordHints';
import { StudioApiError, toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { pushToast } from '../utils/toast';
import type { LinkInspection, LinkPurpose, SessionResponse, SessionUser } from '../types/auth';

type Phase = 'validating' | 'form' | 'expired' | 'used' | 'invalid' | 'unavailable';

const UNAVAILABLE_COPY = 'The studio server is unavailable. Try again when it is running.';

/**
 * Only a definitive answer about the link ends the flow. A network failure, 5xx, 408 or 429 says nothing about the
 * link, so it must not tell the invitee a valid link is invalid (and push the admin into re-issuing it) (WR-C05).
 */
function inspectFailurePhase(failure: unknown): 'expired' | 'used' | 'invalid' | 'unavailable' {
  if (!(failure instanceof StudioApiError)) return 'unavailable';
  if (failure.code === 'LINK_EXPIRED') return 'expired';
  if (failure.code === 'LINK_USED') return 'used';
  if (failure.code === 'LINK_INVALID') return 'invalid';
  const { status } = failure;
  return status >= 400 && status < 500 && status !== 408 && status !== 429 ? 'invalid' : 'unavailable';
}

const TERMINAL_COPY: Record<'expired' | 'used' | 'invalid', string> = {
  expired: 'This link has expired. Ask a studio admin to send you a new one.',
  used: "This link was already used. If that wasn't you, ask a studio admin to reset your access. Otherwise, sign in.",
  invalid: "This link isn't valid. Ask a studio admin for a new one.",
};

interface OneTimeLinkPageProps {
  purpose: LinkPurpose;
  token: string;
  oidc: SessionResponse['oidc'];
  onSignedIn: (user: SessionUser) => void;
}

export function OneTimeLinkPage({ purpose, token, oidc, onSignedIn }: OneTimeLinkPageProps) {
  const [phase, setPhase] = useState<Phase>('validating');
  const [info, setInfo] = useState<LinkInspection | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [reveal, setReveal] = useState(false);
  const [debounced, setDebounced] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<ErrorNotice | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [inspectError, setInspectError] = useState<ErrorNotice | null>(null);
  const [inspectAttempt, setInspectAttempt] = useState(0);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const mismatchId = useId();

  useEffect(() => {
    let alive = true;
    inspectLink(token)
      .then((result) => {
        if (!alive) return;
        // The token is single-use and secret: drop it from the address bar as soon as it is validated.
        history.replaceState(null, '', '/');
        setInfo(result);
        setPhase('form');
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        const next = inspectFailurePhase(failure);
        if (next === 'unavailable') {
          const rateLimited = failure instanceof StudioApiError && failure.status === 429;
          const notice = toErrorNotice(failure, UNAVAILABLE_COPY);
          setInspectError({ message: rateLimited ? notice.message : UNAVAILABLE_COPY, correlationId: notice.correlationId });
        }
        setPhase(next);
      });
    return () => { alive = false; };
  }, [token, inspectAttempt]);

  function retryInspect() {
    setInspectError(null);
    setPhase('validating');
    setInspectAttempt((attempt) => attempt + 1);
  }

  useEffect(() => {
    if (phase === 'form') passwordRef.current?.focus();
  }, [phase]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(password), 300);
    return () => window.clearTimeout(timer);
  }, [password]);

  if (phase === 'validating') {
    return (
      <AuthCardShell>
        <p role="status" className="flex items-center gap-2 text-sm text-[var(--color-on-surface-variant)]">
          <Loader2 className="size-4 animate-spin" />
          Checking your link…
        </p>
      </AuthCardShell>
    );
  }

  if (phase === 'unavailable') {
    return (
      <AuthCardShell>
        <div role="alert" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm">{inspectError?.message ?? UNAVAILABLE_COPY}</p>
            <ErrorReference correlationId={inspectError?.correlationId} className="mt-1" />
          </div>
        </div>
        <button type="button" className="btn btn-outline mt-6" onClick={retryInspect}>
          Try again
        </button>
      </AuthCardShell>
    );
  }

  if (phase !== 'form' || !info) {
    const key = phase === 'form' ? 'invalid' : phase;
    return (
      <AuthCardShell>
        <div role="alert" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <p className="text-sm">{TERMINAL_COPY[key]}</p>
        </div>
        <button type="button" className="btn btn-outline mt-6" onClick={() => window.location.assign('/')}>
          Back to sign in
        </button>
      </AuthCardShell>
    );
  }

  const isInvite = purpose === 'invite';
  const localError = localPasswordError(password, confirm);
  const mismatch = confirm.length > 0 && password.length >= 12 && password !== confirm;
  const inputType = reveal ? 'text' : 'password';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (localError || busy) return;
    setBusy(true);
    setServerError(null);
    setPasswordError(null);
    try {
      const result = await acceptLink({ token, password });
      pushToast("Password set. You're signed in.", 'success');
      onSignedIn(result.user);
    } catch (failure) {
      if (failure instanceof StudioApiError && failure.code?.startsWith('PASSWORD_')) {
        setPasswordError(failure.message);
        passwordRef.current?.focus();
      } else if (failure instanceof StudioApiError && (failure.code === 'LINK_EXPIRED' || failure.code === 'LINK_USED' || failure.code === 'LINK_INVALID')) {
        setPhase(failure.code === 'LINK_EXPIRED' ? 'expired' : failure.code === 'LINK_USED' ? 'used' : 'invalid');
      } else {
        setServerError(toErrorNotice(failure, 'Could not set your password. Try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCardShell>
      <form onSubmit={submit} noValidate>
        <h1 className="text-[32px] leading-[40px] font-semibold tracking-[-0.015em] text-[var(--color-on-surface)]">
          {isInvite ? `Welcome, ${info.displayName}` : 'Set a new password'}
        </h1>
        <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
          {isInvite
            ? `You've been invited to MustangMation Studio as ${info.role}. Choose a password to finish setting up your account.`
            : `Choose a new password for ${info.email}. Other devices will be signed out.`}
        </p>

        <div className="mt-8 space-y-4">
          <div>
            <label htmlFor="link-email" className="field-label">Email</label>
            <input id="link-email" name="email" type="email" readOnly autoComplete="username" value={info.email} className="field-input mt-1" />
          </div>

          <div>
            <label htmlFor="link-password" className="field-label">New password</label>
            <div className="relative mt-1">
              <input
                id="link-password"
                ref={passwordRef}
                name="new-password"
                type={inputType}
                autoComplete="new-password"
                required
                value={password}
                onChange={(event) => { setPassword(event.target.value); setPasswordError(null); }}
                aria-invalid={passwordError ? true : undefined}
                aria-describedby={passwordError ? errorId : undefined}
                className="field-input pr-12"
              />
              <button
                type="button"
                className="btn-icon absolute right-1 top-1/2 -translate-y-1/2"
                aria-label={reveal ? 'Hide password' : 'Show password'}
                aria-pressed={reveal}
                onClick={() => setReveal((value) => !value)}
              >
                {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <p className="field-helper mt-1">{PASSWORD_HELPER}</p>
            <p role="status" aria-live="polite" className="mt-1 text-xs text-[var(--color-on-surface-variant)]">{lengthStatus(debounced)}</p>
            {passwordError && (
              <p id={errorId} role="alert" className="mt-1 text-sm text-[var(--color-error)]">{passwordError}</p>
            )}
          </div>

          <div>
            <label htmlFor="link-confirm" className="field-label">Confirm password</label>
            <input
              id="link-confirm"
              name="confirm-password"
              type={inputType}
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              aria-invalid={mismatch ? true : undefined}
              aria-describedby={mismatch ? mismatchId : undefined}
              className="field-input mt-1"
            />
            {mismatch && (
              <p id={mismatchId} role="alert" className="mt-1 text-sm text-[var(--color-error)]">The two passwords don&apos;t match.</p>
            )}
          </div>
        </div>

        {serverError && (
          <div role="alert" className="ember-alert ember-alert-error mt-4">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm">{serverError.message}</p>
              <ErrorReference correlationId={serverError.correlationId} className="mt-1" />
            </div>
          </div>
        )}

        <button type="submit" disabled={Boolean(localError) || busy} aria-busy={busy} className="btn btn-primary btn-lg mt-6 w-full">
          {busy && <Loader2 className="size-4 animate-spin" />}
          {isInvite ? 'Set password and sign in' : 'Set new password'}
        </button>

        {isInvite && oidc.enabled && (
          <p className="mt-4 text-xs text-[var(--color-on-surface-variant)]">
            Prefer single sign-on?{' '}
            <a href={oidcStartUrl('signin')} className="underline">Sign in with {oidc.label} using {info.email}.</a>
          </p>
        )}
      </form>
    </AuthCardShell>
  );
}
