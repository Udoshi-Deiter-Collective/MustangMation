import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowRight, Loader2, Moon, Sun } from 'lucide-react';
import App from '../App';
import { studioRequest } from '../utils/studioRequest';
import { useTheme } from '../utils/theme';
import { ToastRegion } from './ToastRegion';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { StudioLoginBackground } from './StudioLoginBackground';

interface Session {
  authenticated: boolean;
  usesDefaultLogin: boolean;
}

export function StudioLogin() {
  const { theme, toggleTheme } = useTheme();
  const [session, setSession] = useState<Session | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ErrorNotice | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void studioRequest<Session>('/api/auth/session').then((state) => {
      if (alive) setSession(state);
    }).catch(() => {
      if (alive) {
        setSession({ authenticated: false, usesDefaultLogin: false });
        setError({ message: 'The studio server is unavailable. Try again when it is running.' });
      }
    });
    return () => { alive = false; };
  }, []);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await studioRequest('/api/auth/login', 'POST', { username, password });
      setSession((current) => ({ authenticated: true, usesDefaultLogin: current?.usesDefaultLogin ?? false }));
    } catch (failure) {
      setError(toErrorNotice(failure, 'Sign-in failed. Try again.'));
    } finally {
      setBusy(false);
      setPassword('');
    }
  }

  async function signOut() {
    await studioRequest('/api/auth/logout', 'POST');
    setSession((current) => ({ authenticated: false, usesDefaultLogin: current?.usesDefaultLogin ?? false }));
  }

  if (session?.authenticated) {
    return (
      <>
        <App onSignOut={signOut} />
        <ToastRegion />
      </>
    );
  }

  return (
    <>
      <main className="relative grid min-h-dvh place-items-center bg-[var(--color-background)] p-4 text-[var(--color-on-surface)] sm:p-8">
      <StudioLoginBackground />
      <div className="fixed top-4 right-4 z-10">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="btn-icon border border-[var(--color-outline-variant)] bg-[var(--color-surface)]"
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
      </div>

      <div className="relative grid w-full max-w-[880px] overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] shadow-[var(--shadow-3)] backdrop-blur-sm md:grid-cols-[1fr_1.08fr]">
        <div className="flex items-center gap-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/90 p-6 md:min-h-[480px] md:flex-col md:justify-center md:border-b-0 md:border-r md:p-12 md:text-center">
          <div className="h-14 w-14 md:h-36 md:w-36 shrink-0 overflow-hidden rounded-[var(--radius-2xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] shadow-[var(--shadow-1)]">
            <img
              src="/assets/aistudio/mustangmation_0fe0acca.png"
              alt="Mustangmation Studio emblem"
              className="h-full w-full object-cover"
            />
          </div>
          <div>
            <p className="text-xl md:text-[24px] md:leading-[32px] font-semibold tracking-[-0.01em] text-[var(--color-on-surface)]">
              Mustangmation Studio
            </p>
            <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
              Comprehensive short-form video pipeline
            </p>
          </div>
        </div>

        <form onSubmit={signIn} className="content-center bg-[var(--color-surface)]/90 p-6 sm:p-8 md:p-12">
          <h1 className="text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Sign in
          </h1>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
            Open your production workspace.
          </p>

          <div className="mt-8 space-y-4">
            <div>
              <label htmlFor="studio-username" className="field-label">
                Username
              </label>
              <input
                id="studio-username"
                required
                name="username"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                className="field-input mt-1"
              />
            </div>

            <div>
              <label htmlFor="studio-password" className="field-label">
                Password
              </label>
              <input
                id="studio-password"
                required
                type="password"
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="field-input mt-1"
              />
            </div>
          </div>

          {error && (
            <div role="alert" className="ember-alert ember-alert-error mt-4">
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
            className="btn btn-primary btn-lg mt-6 w-full"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
            {busy ? 'Signing in…' : 'Sign in'}
          </button>

          {session?.usesDefaultLogin && (
            <p className="mt-4 text-xs text-[var(--color-on-surface-variant)]">
              Local prototype login · <code className="font-mono text-[var(--color-on-surface)]">admin</code> / <code className="font-mono text-[var(--color-on-surface)]">admin</code>
            </p>
          )}
        </form>
      </div>
      </main>
      <ToastRegion />
    </>
  );
}
