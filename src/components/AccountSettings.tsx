import { useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowLeft, Info, KeyRound, Loader2, LogOut, Moon, Monitor, Send, Sun, UserRound } from 'lucide-react';
import { changePassword, signInMethodLabel } from '../utils/accountApi';
import { toErrorNotice } from '../utils/apiError';
import { lengthStatus, localPasswordError } from '../utils/passwordHints';
import { useTheme } from '../utils/theme';
import { pushToast } from '../utils/toast';
import { ErrorReference } from './ErrorReference';
import { useSessionUser } from './SessionUserContext';
import { AccountSessionsSection } from './AccountSessionsSection';
import { AccountTokensSection } from './AccountTokensSection';
import { AccountZernioSection } from './AccountZernioSection';

export type AccountSectionId = 'profile' | 'password' | 'sessions' | 'zernio' | 'tokens';

const NAV: Array<{ id: AccountSectionId; label: string; icon: typeof UserRound }> = [
  { id: 'profile', label: 'Profile', icon: UserRound },
  { id: 'password', label: 'Password', icon: KeyRound },
  { id: 'sessions', label: 'Sessions', icon: Monitor },
  { id: 'zernio', label: 'Zernio', icon: Send },
  { id: 'tokens', label: 'MCP tokens', icon: KeyRound },
];

function ProfileSection() {
  const user = useSessionUser();
  const rows: Array<[string, React.ReactNode]> = [
    ['Name', user.displayName],
    ['Email', user.email],
    ['Role', <span key="r" className={`ember-badge ${user.role === 'admin' ? 'ember-badge-brand' : 'ember-badge-neutral'}`}>{user.role === 'admin' ? 'Admin' : 'Editor'}</span>],
    ['Sign-in method', signInMethodLabel(user.signInMethods)],
  ];
  return (
    <section aria-labelledby="account-profile-title" className="ember-card p-5 sm:p-6 space-y-4">
      <h2 id="account-profile-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">Profile</h2>
      <dl className="divide-y divide-[var(--color-outline-variant)]">
        {rows.map(([label, value]) => (
          <div key={label} className="py-3 grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 sm:gap-4">
            <dt className="text-sm text-[var(--color-on-surface-variant)]">{label}</dt>
            <dd className="text-sm font-normal text-[var(--color-on-surface)] break-all">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function PasswordSection() {
  const user = useSessionUser();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [nextError, setNextError] = useState<string | null>(null);
  const [formError, setFormError] = useState<{ message: string; correlationId?: string } | null>(null);
  const [ssoOnly, setSsoOnly] = useState<string | null>(null);
  const currentRef = useRef<HTMLInputElement>(null);

  if (!user.signInMethods.password || ssoOnly) {
    return (
      <section aria-labelledby="account-password-title" className="ember-card p-5 sm:p-6 space-y-4">
        <h2 id="account-password-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">Password</h2>
        <div role="status" className="ember-alert ember-alert-info">
          <Info className="size-4 shrink-0 mt-0.5" />
          <p>{ssoOnly ?? 'You sign in with Authentik, so there is no studio password to change.'}</p>
        </div>
      </section>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setCurrentError(null);
    setNextError(null);
    setFormError(null);
    if (!current) {
      setCurrentError('Enter your current password.');
      return;
    }
    const local = localPasswordError(next, confirm);
    if (local) {
      setNextError(local);
      return;
    }
    setBusy(true);
    try {
      await changePassword(current, next);
      pushToast('Password updated. Your other devices have been signed out.', 'success');
      setCurrent('');
      setNext('');
      setConfirm('');
      currentRef.current?.focus();
    } catch (err) {
      const e = err as { code?: string; status?: number };
      const notice = toErrorNotice(err, 'Could not update your password.');
      if (e.code === 'WRONG_CURRENT_PASSWORD') setCurrentError("Your current password isn't right.");
      else if (e.code?.startsWith('PASSWORD_')) setNextError(notice.message);
      else if (e.status === 409) setSsoOnly(notice.message);
      else setFormError(notice);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="account-password-title" className="ember-card p-5 sm:p-6">
      <form onSubmit={(e) => void submit(e)} className="space-y-4 max-w-md" noValidate>
        <h2 id="account-password-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">Password</h2>
        <div>
          <label htmlFor="acct-current" className="field-label">Current password</label>
          <input
            id="acct-current"
            ref={currentRef}
            autoFocus
            type="password"
            autoComplete="current-password"
            className="field-input mt-1"
            value={current}
            aria-invalid={currentError ? true : undefined}
            aria-describedby={currentError ? 'acct-current-error' : undefined}
            onChange={(e) => setCurrent(e.target.value)}
          />
          {currentError && <p id="acct-current-error" role="alert" className="mt-1 text-xs text-[var(--color-error)]">{currentError}</p>}
        </div>
        <div>
          <label htmlFor="acct-new" className="field-label">New password</label>
          <input
            id="acct-new"
            type="password"
            autoComplete="new-password"
            className="field-input mt-1"
            value={next}
            aria-invalid={nextError ? true : undefined}
            aria-describedby={nextError ? 'acct-new-error acct-new-help' : 'acct-new-help'}
            onChange={(e) => setNext(e.target.value)}
          />
          <p id="acct-new-help" className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
            At least 12 characters. A few random words works well.
          </p>
          <p role="status" aria-live="polite" className="text-xs text-[var(--color-on-surface-variant)]">{lengthStatus(next)}</p>
          {nextError && <p id="acct-new-error" role="alert" className="mt-1 text-xs text-[var(--color-error)]">{nextError}</p>}
        </div>
        <div>
          <label htmlFor="acct-confirm" className="field-label">Confirm new password</label>
          <input
            id="acct-confirm"
            type="password"
            autoComplete="new-password"
            className="field-input mt-1"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
        {formError && (
          <div role="alert" className="ember-alert ember-alert-error">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div>
              <p>{formError.message}</p>
              <ErrorReference correlationId={formError.correlationId} />
            </div>
          </div>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Update password
        </button>
      </form>
    </section>
  );
}

export function AccountSettings({
  initialSection = 'profile',
  onClose,
  onSignOut,
}: {
  initialSection?: AccountSectionId;
  onClose: () => void;
  onSignOut: () => Promise<void>;
}) {
  const { theme, toggleTheme } = useTheme();
  const [section, setSection] = useState<AccountSectionId>(initialSection);
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--color-background)] text-[var(--color-on-surface)] flex flex-col">
      <header className="h-14 sticky top-0 z-20 bg-[var(--color-surface)]/95 backdrop-blur-md border-b border-[var(--color-outline-variant)] px-4 sm:px-6 lg:px-8 xl:px-10 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            <ArrowLeft className="size-4" />
            Back to studio
          </button>
          <div className="h-5 w-px bg-[var(--color-outline-variant)] hidden sm:block" />
          <h1 className="hidden sm:block text-sm font-semibold truncate">Account</h1>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="btn-icon border border-[var(--color-outline-variant)] bg-[var(--color-surface)]"
          >
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
          <button type="button" className="btn btn-outline btn-sm" disabled={signingOut} aria-busy={signingOut} onClick={() => void signOut()}>
            <LogOut className="size-4" />
            Sign out
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row items-start gap-6 w-full px-4 sm:px-6 lg:px-8 xl:px-10 pt-6 pb-10">
        <aside
          aria-label="Account sections"
          className="w-full lg:w-[312px] shrink-0 lg:sticky lg:top-20 rounded-[var(--radius-2xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] shadow-[var(--shadow-1)] p-4"
        >
          <nav className="flex lg:flex-col gap-2 overflow-x-auto lg:overflow-visible pb-1 lg:pb-0">
            {NAV.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setSection(item.id)}
                  className={`shrink-0 lg:w-full text-left rounded-[var(--radius-xl)] px-3.5 py-3 transition-colors cursor-pointer flex items-center gap-3 border ${
                    active
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary-strong)]/35 shadow-[var(--shadow-1)]'
                      : 'bg-transparent border-transparent text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-low)] hover:border-[var(--color-outline-variant)]'
                  }`}
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="text-sm font-semibold leading-5">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 w-full space-y-6">
          {section === 'profile' && <ProfileSection />}
          {section === 'password' && <PasswordSection />}
          {section === 'sessions' && <AccountSessionsSection />}
          {section === 'zernio' && <AccountZernioSection />}
          {section === 'tokens' && <AccountTokensSection />}
        </main>
      </div>
    </div>
  );
}
