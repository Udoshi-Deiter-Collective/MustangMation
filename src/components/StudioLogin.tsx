import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowRight, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck } from 'lucide-react';
import { AuthCardShell } from './AuthCardShell';
import { OneTimeLinkPage } from './OneTimeLinkPage';
import { SessionUserProvider } from './SessionUserContext';
import { ToastRegion } from './ToastRegion';
import { ErrorReference } from './ErrorReference';
import { StudioApiError, toErrorNotice, type ErrorNotice } from '../utils/apiError';
import {
  ACCOUNT_DISABLED_MESSAGE,
  FORBIDDEN_MESSAGE,
  SESSION_ENDED_MESSAGE,
  fetchSession,
  oidcStartUrl,
  parseSsoResult,
  rateLimitMessage,
  signIn,
  signOut,
  ssoMessage,
} from '../utils/authApi';
import { onForbidden, onSessionEnded, onSessionStale, type SessionEndedReason } from '../utils/sessionEvents';
import { setExpectedUser } from '../utils/studioRequest';
import { pushToast } from '../utils/toast';
import { SIGN_IN_TITLE } from '../utils/stageFocus';
import type { LinkPurpose, SessionResponse, SessionUser } from '../types/auth';

import { DraftTransfer } from '../campaign/studio';

const Overview = lazy(() => import('../overview/Overview'));
const App = lazy(() => import('../App'));

const TOKEN_PATH = /^\/(invite|reset)\/([^/]+)\/?$/;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const SIGNED_OUT: SessionResponse = {
  authenticated: false,
  user: null,
  oidc: { enabled: false, label: 'Authentik' },
  usesDefaultLogin: false,
  devLoginEmail: null,
  endedReason: null,
};

interface Banner {
  tone: 'warning' | 'error';
  message: string;
}

function bannerFor(reason: SessionEndedReason): Banner {
  return reason === 'ACCOUNT_DISABLED'
    ? { tone: 'error', message: ACCOUNT_DISABLED_MESSAGE }
    : { tone: 'warning', message: SESSION_ENDED_MESSAGE };
}

function readLinkRoute(): { purpose: LinkPurpose; token: string } | null {
  const match = TOKEN_PATH.exec(window.location.pathname);
  if (!match) return null;
  // A malformed token still routes to the link page, which shows the single "invalid" state.
  const token = TOKEN_SHAPE.test(match[2]) ? match[2] : 'invalid';
  return { purpose: match[1] as LinkPurpose, token };
}

export function StudioLogin() {
  const [draft,setDraft]=useState<File>();
  const transfer={
    file:draft,
    clear:()=>setDraft(undefined),
    continueWith:(file:File)=>{
      setDraft(file);
      history.replaceState(null,'','/studio#campaigns');
      setShowOverview(false);
    },
  };
  const [showOverview, setShowOverview] = useState(() =>
    window.location.pathname === '/' && !parseSsoResult(window.location.search)
  );
  const [linkRoute, setLinkRoute] = useState(readLinkRoute);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [revealPassword, setRevealPassword] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [busy, setBusy] = useState(false);
  const [enteredBySignIn, setEnteredBySignIn] = useState(false);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  // Read by the session-ended listener, which outlives renders; updated eagerly so back-to-back events see the change.
  const sessionRef = useRef<SessionResponse | null>(null);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    let alive = true;
    fetchSession().then((state) => {
      if (!alive) return;
      if (typeof state?.authenticated !== 'boolean') throw new Error('Invalid studio session response');
      // Bound before App mounts so its first requests already carry the identity (WR-C01).
      if (state.authenticated && state.user) setExpectedUser(state.user.id);
      setSession(state);
      if (state.endedReason) setBanner(bannerFor(state.endedReason));
    }).catch(() => {
      if (!alive) return;
      setSession(SIGNED_OUT);
      setError({ message: 'The studio server is unavailable. Try again when it is running.' });
    });
    const sso = parseSsoResult(window.location.search);
    if (sso) {
      setError({ message: ssoMessage(sso) });
      if (sso.email) setEmail(sso.email);
      history.replaceState(null, '', window.location.pathname);
    }
    return () => { alive = false; };
  }, []);

  // A one-time link opened in a signed-in browser is never applied, so its token must not stay in the address bar,
  // history or screenshots for the rest of the session (WR-C04). Tell the user why nothing happened.
  const signedIn = Boolean(session?.authenticated);
  useEffect(() => {
    if (!linkRoute || !signedIn) return;
    history.replaceState(null, '', '/');
    setLinkRoute(null);
    pushToast('You opened a one-time link while signed in. Sign out, then open the link again.');
  }, [linkRoute, signedIn]);

  useEffect(() => {
    // Re-read the session when the role may have changed (own demotion, or a 403 that suggests another admin changed
    // it). Only a same-user answer is applied; an ended or swapped session is left to the 401 flow (IN-C07).
    let refreshing = false;
    const refreshSessionUser = () => {
      if (refreshing || !sessionRef.current?.authenticated) return;
      refreshing = true;
      fetchSession().then((state) => {
        const current = sessionRef.current;
        if (!current?.authenticated || !current.user || !state.authenticated || !state.user) return;
        if (state.user.id !== current.user.id) return;
        if (JSON.stringify(state.user) === JSON.stringify(current.user)) return;
        const next: SessionResponse = { ...current, user: state.user };
        sessionRef.current = next;
        setSession(next);
      }).catch(() => {}).finally(() => { refreshing = false; });
    };
    const offStale = onSessionStale(refreshSessionUser);
    const offForbidden = onForbidden((correlationId) => {
      pushToast(FORBIDDEN_MESSAGE, 'error', { correlationId });
      refreshSessionUser();
    });
    const offEnded = onSessionEnded((reason) => {
      const current = sessionRef.current;
      if (!current?.authenticated) {
        // Already signed out: a late 401 (a poll or outbox flush after a deliberate sign-out, or SIGN_IN_REQUIRED after
        // the cookie was cleared) must not add a banner or downgrade "account disabled" to "session ended" (IN-C01).
        if (reason === 'ACCOUNT_DISABLED' && current?.endedReason === 'SESSION_ENDED') {
          const next = { ...current, endedReason: reason };
          sessionRef.current = next;
          setSession(next);
          setBanner(bannerFor(reason));
        }
        return;
      }
      if (current.user) setEmail(current.user.email);
      setDraft(undefined);
      const next: SessionResponse = { ...current, authenticated: false, user: null, endedReason: reason };
      sessionRef.current = next;
      setSession(next);
      setBanner(bannerFor(reason));
    });
    return () => {
      offStale();
      offForbidden();
      offEnded();
    };
  }, []);

  const showingSignIn = !(session?.authenticated && session.user) && !(linkRoute && session);
  useEffect(() => {
    if (showingSignIn) {
      document.title = showOverview && !banner
        ? 'Verio Forge · Advertising studio'
        : SIGN_IN_TITLE;
    }
  }, [showingSignIn, showOverview, banner]);

  function enterApp(user: SessionUser) {
    setEnteredBySignIn(true);
    setExpectedUser(user.id);
    // The link page already consumed and scrubbed its token; it must not be reported as "opened while signed in".
    setLinkRoute(null);
    setBanner(null);
    setError(null);
    setSession((current) => ({ ...(current ?? SIGNED_OUT), authenticated: true, user, endedReason: null }));
  }

  async function handleSignIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await signIn({ email, password });
      enterApp(result.user);
    } catch (failure) {
      if (failure instanceof StudioApiError && failure.code === 'RATE_LIMITED') {
        const details = failure.details as { retryAfterSeconds?: unknown } | undefined;
        const seconds = typeof details?.retryAfterSeconds === 'number' ? details.retryAfterSeconds : undefined;
        setError({ message: rateLimitMessage(seconds), correlationId: failure.correlationId });
      } else {
        setError(toErrorNotice(failure, 'Sign-in failed. Try again.'));
      }
      // The disabled submit button drops focus to body; hand it to a field so the error is reachable by keyboard.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active === document.body || (active instanceof HTMLButtonElement && active.type === 'submit')) {
          passwordRef.current?.focus();
        }
      });
    } finally {
      setBusy(false);
      setPassword('');
    }
  }

  async function handleSignOut() {
    await signOut();
    setDraft(undefined);
    setShowOverview(false);
    const next: SessionResponse = { ...(sessionRef.current ?? SIGNED_OUT), authenticated: false, user: null, endedReason: null };
    sessionRef.current = next;
    setSession(next);
  }

  if (session?.authenticated && session.user) {
    return (
      <>
        <SessionUserProvider user={session.user}>
          {/* Keyed by user: another identity always gets a fresh sync engine bound to its own storage namespace. */}
          <Suspense fallback={<p role="status" className="p-6">Opening studio…</p>}>
            <DraftTransfer.Provider value={transfer}>
              <App key={session.user.id} onSignOut={handleSignOut} focusHeadingOnMount={enteredBySignIn} />
            </DraftTransfer.Provider>
          </Suspense>
        </SessionUserProvider>
        <ToastRegion />
      </>
    );
  }

  if (linkRoute && session) {
    return (
      <>
        <OneTimeLinkPage purpose={linkRoute.purpose} token={linkRoute.token} oidc={session.oidc} onSignedIn={enterApp} />
        <ToastRegion />
      </>
    );
  }

  if (showOverview && !banner) {
    const loading = <p role="status" className="p-6">Loading Verio Forge…</p>;
    return session ? (
      <Suspense fallback={loading}>
        <DraftTransfer.Provider value={transfer}><Overview /></DraftTransfer.Provider>
      </Suspense>
    ) : loading;
  }

  return (
    <>
      <AuthCardShell>
        <form onSubmit={handleSignIn}>
          <div className="mm-auth-head">
            <div className="mm-auth-head__row">
              <h1>Sign in</h1>
              <span className="mm-auth-tag">
                <span
                  className={
                    session?.usesDefaultLogin
                      ? 'mm-auth-dot mm-auth-dot--gold'
                      : 'mm-auth-dot mm-auth-dot--ember'
                  }
                  aria-hidden="true"
                />
                {session?.usesDefaultLogin ? 'Local dev' : 'Invite-only beta'}
              </span>
            </div>
            <p className="mm-auth-lede">
              Open your campaigns, brand kits and publishing tools.
            </p>
          </div>

          {draft && <div className="vc-note mt-4">
            Your campaign is ready to import after sign-in. A refresh or single sign-on will clear this copy.{' '}
            <button type="button" className="vc-link" onClick={()=>void import('../campaign/export').then(({saveFile})=>saveFile(draft,draft.name))}>Download editable file</button>
          </div>}
          {banner && (
            <div role="status" className={`ember-alert ${banner.tone === 'error' ? 'ember-alert-error' : 'ember-alert-warning'} mt-5`}>
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <p className="text-sm">{banner.message}</p>
            </div>
          )}

          <div className="mm-auth-form">
            <div className="mm-auth-field">
              <label htmlFor="studio-email" className="mm-auth-label">
                Email
              </label>
              <div className="mm-auth-input-wrap">
                <span className="mm-auth-input-icon" aria-hidden="true">
                  <Mail className="size-4" />
                </span>
                <input
                  id="studio-email"
                  required
                  autoFocus
                  type="email"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'sign-in-error' : undefined}
                  inputMode="email"
                  name="email"
                  autoComplete="username"
                  placeholder="you@studio.com"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="mm-auth-input"
                />
              </div>
            </div>

            <div className="mm-auth-field">
              <label htmlFor="studio-password" className="mm-auth-label">
                Password
              </label>
              <div className="mm-auth-input-wrap">
                <span className="mm-auth-input-icon" aria-hidden="true">
                  <Lock className="size-4" />
                </span>
                <input
                  id="studio-password"
                  ref={passwordRef}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'sign-in-error' : undefined}
                  required
                  type={revealPassword ? 'text' : 'password'}
                  name="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="mm-auth-input mm-auth-input--has-action"
                />
                <button
                  type="button"
                  className="mm-auth-input-action"
                  aria-label={revealPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={revealPassword}
                  onClick={() => setRevealPassword((prev) => !prev)}
                >
                  {revealPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div role="alert" id="sign-in-error" className="ember-alert ember-alert-error mt-4">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm">{error.message}</p>
                <ErrorReference correlationId={error.correlationId} className="mt-1" />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={!session || busy}
            aria-busy={busy}
            className="mm-auth-btn mm-auth-btn--primary mm-auth-btn--lg btn-primary mt-6"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
            {busy ? 'Signing in…' : 'Sign in'}
          </button>

          {session?.oidc.enabled && (
            <>
              <div role="separator" aria-label="or" className="mm-auth-divider">
                <span>or continue with</span>
              </div>
              <a href={oidcStartUrl('signin')} className="mm-auth-btn mm-auth-btn--soft mm-auth-btn--lg mt-4">
                <ShieldCheck className="size-4" />
                Sign in with {session.oidc.label || 'Authentik'}
              </a>
            </>
          )}

          {session?.usesDefaultLogin && (
            <>
              <p role="status" className="ember-alert ember-alert-warning mt-4 text-sm">
                Local development login. Not available in production.
              </p>
              {session.devLoginEmail && (
                <p className="mt-2 text-xs text-[var(--mm-ink-secondary)]">
                  <code className="font-mono text-[var(--mm-ink-primary)]">{session.devLoginEmail}</code>
                </p>
              )}
            </>
          )}
        </form>
      </AuthCardShell>
      <ToastRegion />
    </>
  );
}
