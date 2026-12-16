import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import App from '../App';
import { studioRequest } from '../utils/studioRequest';

interface Session {
  authenticated: boolean;
  usesDefaultLogin: boolean;
}

export function StudioLogin() {
  const [session, setSession] = useState<Session | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void studioRequest<Session>('/api/auth/session').then((state) => {
      if (alive) setSession(state);
    }).catch(() => {
      if (alive) {
        setSession({ authenticated: false, usesDefaultLogin: false });
        setError('The studio server is unavailable. Try again when it is running.');
      }
    });
    return () => { alive = false; };
  }, []);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await studioRequest('/api/auth/login', 'POST', { username, password });
      setSession((current) => ({ authenticated: true, usesDefaultLogin: current?.usesDefaultLogin ?? false }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
      setPassword('');
    }
  }

  async function signOut() {
    await studioRequest('/api/auth/logout', 'POST');
    setSession((current) => ({ authenticated: false, usesDefaultLogin: current?.usesDefaultLogin ?? false }));
  }

  if (session?.authenticated) return <App onSignOut={signOut} />;

  return (
    <main className="min-h-screen grid place-items-center p-5 sm:p-10 bg-[#0E1117]">
      <div className="grid w-full max-w-[880px] overflow-hidden rounded-3xl border border-white/10 bg-[#141923] shadow-2xl md:grid-cols-[1fr_1.08fr]">
        <div className="flex items-center gap-5 border-b border-white/10 bg-[radial-gradient(ellipse_at_center,#16342F,#141923_70%)] p-6 md:min-h-[490px] md:flex-col md:justify-center md:border-b-0 md:border-r md:p-12">
          <img src="/assets/aistudio/mustangmation_0fe0acca.png" alt="" className="h-14 w-14 rounded-2xl object-cover md:h-40 md:w-40" />
          <p className="font-display text-xl font-semibold tracking-tight text-white md:text-3xl">Mustangmation Studio</p>
        </div>
        <form onSubmit={signIn} className="self-center p-6 sm:p-10 md:p-12">
          <h1 className="font-display text-3xl font-semibold text-white">Sign in</h1>
          <p className="mt-2 text-sm text-slate-400">Open your production workspace.</p>
          <label className="mt-7 block text-sm font-medium text-slate-200">
            Username
            <input required name="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} className="mt-2 block w-full rounded-lg border border-white/15 bg-[#0E1117] px-3 py-2.5 text-white focus:border-[#00F5A0] focus:outline-none" />
          </label>
          <label className="mt-4 block text-sm font-medium text-slate-200">
            Password
            <input required type="password" name="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-2 block w-full rounded-lg border border-white/15 bg-[#0E1117] px-3 py-2.5 text-white focus:border-[#00F5A0] focus:outline-none" />
          </label>
          {error && <p role="alert" className="mt-3 text-sm text-[#FF9CAF]">{error}</p>}
          <button disabled={!session || busy} className="mt-6 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#00F5A0] px-4 py-2 text-sm font-semibold text-[#0E1117] disabled:opacity-50">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          {session?.usesDefaultLogin && <p className="mt-4 text-xs text-slate-400">Local prototype login · admin / admin</p>}
        </form>
      </div>
    </main>
  );
}
