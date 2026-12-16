import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, LogOut, Settings2 } from 'lucide-react';
import {
  CREDENTIALS, GEMINI_MODELS, PROVIDERS, ROUTES,
  type AdminSettings, type CredentialId, type GeminiModelCheck, type GeminiModelKind, type ProductionRoute,
} from '../types/admin';
import { studioRequest } from '../utils/studioRequest';

const panel = 'rounded-2xl border border-white/10 bg-[#141923]';
const input = 'min-h-10 w-full rounded-lg border border-white/15 bg-[#0E1117] px-3 py-2 text-sm text-slate-100 focus-visible:border-[#00F5A0] focus-visible:outline-none';
const secondary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-200 hover:bg-white/10 disabled:opacity-50';
const primary = 'min-h-10 rounded-lg bg-[#00F5A0] px-4 py-2 text-sm font-semibold text-[#0E1117] disabled:opacity-50';
const statusLabels = { saved: 'Saved in studio', environment: 'From server environment', missing: 'No key' };
const modelSourceLabels = { saved: 'saved in studio', environment: 'server environment', default: 'built-in default' };
const modelKinds = Object.keys(GEMINI_MODELS) as GeminiModelKind[];

export function AdminPanel({ onClose, onSignOut }: { onClose: () => void; onSignOut: () => Promise<void> }) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [selected, setSelected] = useState<CredentialId>('gemini');
  const [newKey, setNewKey] = useState('');
  const [password, setPassword] = useState('');
  const [revealing, setRevealing] = useState(false);
  const [visibleKey, setVisibleKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ message: string; error: boolean; scope?: 'keys' | 'routing' }>({ message: '', error: false });
  const [availableModels, setAvailableModels] = useState<{ id: string; kind: GeminiModelKind }[]>([]);
  const [modelsState, setModelsState] = useState<{ loading: boolean; message: string; error: boolean }>({ loading: false, message: '', error: false });
  const [checking, setChecking] = useState<Partial<Record<GeminiModelKind, boolean>>>({});
  const [checks, setChecks] = useState<Partial<Record<GeminiModelKind, GeminiModelCheck | { error: string }>>>({});

  async function perform(action: () => Promise<void>, scope?: 'keys' | 'routing') {
    setBusy(true);
    setStatus({ message: '', error: false });
    try {
      await action();
    } catch (error) {
      setStatus({ message: (error as Error).message, error: true, scope });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void perform(async () => setSettings(await studioRequest<AdminSettings>('/api/admin/settings')));
  }, []);

  useEffect(() => {
    if (!visibleKey) return;
    const timer = setTimeout(() => setVisibleKey(''), 30000);
    const clearHidden = () => { if (document.hidden) setVisibleKey(''); };
    document.addEventListener('visibilitychange', clearHidden);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', clearHidden);
    };
  }, [visibleKey]);

  function selectKey(id: CredentialId) {
    setSelected(id);
    setNewKey('');
    setPassword('');
    setRevealing(false);
    setVisibleKey('');
    setStatus({ message: '', error: false });
  }

  function updateKey(value: string | null) {
    void perform(async () => {
      const saved = await studioRequest<AdminSettings>(`/api/admin/keys/${selected}`, 'PUT', { value });
      setSettings((current) => current && { ...current, credentials: saved.credentials });
      setNewKey('');
      setVisibleKey('');
      setPassword('');
      setRevealing(false);
      setStatus({ message: value === null ? 'Saved key removed.' : 'Key saved.', error: false, scope: 'keys' });
    }, 'keys');
  }

  function reveal(event: FormEvent) {
    event.preventDefault();
    void perform(async () => {
      try {
        const { value } = await studioRequest<{ value: string }>(`/api/admin/keys/${selected}/reveal`, 'POST', { password });
        setVisibleKey(value);
        setRevealing(false);
      } finally {
        setPassword('');
      }
    }, 'keys');
  }

  function saveRouting(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    void perform(async () => {
      setSettings(await studioRequest<AdminSettings>('/api/admin/settings', 'PUT', {
        routing: settings.routing,
        elevenLabsVoiceId: settings.elevenLabsVoiceId,
        geminiModels: Object.fromEntries(modelKinds.map((kind) => [kind, settings.geminiModels[kind].saved.trim()])),
      }));
      setStatus({ message: 'Production providers saved.', error: false, scope: 'routing' });
    }, 'routing');
  }

  // Model checks run outside perform() so a slow provider does not lock the rest of the form.
  async function loadModels() {
    setModelsState({ loading: true, message: '', error: false });
    try {
      const { models } = await studioRequest<{ models: { id: string; kind: GeminiModelKind }[] }>('/api/admin/gemini-models');
      setAvailableModels(models);
      setModelsState({ loading: false, message: `${models.length} Gemini models visible to this key. Listing does not confirm quota; use Test.`, error: false });
    } catch (error) {
      setModelsState({ loading: false, message: (error as Error).message, error: true });
    }
  }

  async function checkModel(kind: GeminiModelKind, model: string) {
    setChecking((current) => ({ ...current, [kind]: true }));
    try {
      const result = await studioRequest<GeminiModelCheck>('/api/admin/gemini-models/check', 'POST', { kind, model });
      setChecks((current) => ({ ...current, [kind]: result }));
    } catch (error) {
      setChecks((current) => ({ ...current, [kind]: { error: (error as Error).message } }));
    } finally {
      setChecking((current) => ({ ...current, [kind]: false }));
    }
  }

  function updateModel(kind: GeminiModelKind, value: string) {
    if (!settings) return;
    setSettings({ ...settings, geminiModels: { ...settings.geminiModels, [kind]: { ...settings.geminiModels[kind], saved: value } } });
  }

  function feedback(scope?: 'keys' | 'routing') {
    if (!status.message || status.scope !== scope) return null;
    return <p role={status.error ? 'alert' : 'status'} className={`mt-3 text-sm ${status.error ? 'text-[#FF9CAF]' : 'text-[#00F5A0]'}`}>{status.message}</p>;
  }

  return (
    <main className="mx-auto max-w-[1250px] px-4 py-7 sm:px-8 sm:py-10">
      <div className="mb-7 flex justify-between gap-3">
        <button className={secondary} onClick={onClose}><ArrowLeft className="size-4" /> Back to studio</button>
        <button className={secondary} disabled={busy} onClick={() => void perform(onSignOut)}><LogOut className="size-4" /> Sign out</button>
      </div>
      <h1 className="font-display text-4xl font-semibold tracking-tight text-white">Admin</h1>
      <p className="mt-2 text-sm text-slate-400">Manage API access and choose which services receive production prompts, narration text, or audio.</p>
      <a href="#api-keys" className="mt-3 inline-block text-sm text-[#00F5A0] underline xl:hidden">Jump to API keys</a>
      {feedback()}

      {settings ? <div className="mt-6 grid items-start gap-5 xl:grid-cols-[1.16fr_1fr]">
        <form onSubmit={saveRouting} className={`${panel} p-5 sm:p-6`}>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-white"><Settings2 className="size-5 text-[#00F5A0]" /> Production providers</h2>
          <div className="mt-4 divide-y divide-white/10">
            {(Object.keys(ROUTES) as ProductionRoute[]).map((task) => {
              const route = ROUTES[task];
              const credential = PROVIDERS[settings.routing[task]].key;
              return <div key={task} className="grid gap-2 py-3 sm:grid-cols-[1fr_1fr] sm:items-center">
                <div>
                  <label htmlFor={`route-${task}`} className="text-sm font-medium text-slate-100">{route.label}</label>
                  <p className="text-xs text-slate-400">{route.detail}</p>
                </div>
                <div>
                  <select id={`route-${task}`} disabled={busy} className={input} value={settings.routing[task]} onChange={(event) => setSettings({ ...settings, routing: { ...settings.routing, [task]: event.target.value } })}>
                    {route.choices.map((id) => <option key={id} value={id}>{PROVIDERS[id].label}{id === 'studio' ? ' (local)' : ''}</option>)}
                  </select>
                  {credential && settings.credentials[credential] === 'missing' && <p className="mt-1 text-xs text-amber-300">API key needed</p>}
                </div>
              </div>;
            })}
            {settings.routing.voiceover === 'elevenlabs' && <label className="block py-3 text-sm text-slate-200">
              ElevenLabs Voice ID
              <input className={`${input} mt-2`} required value={settings.elevenLabsVoiceId} onChange={(event) => setSettings({ ...settings, elevenLabsVoiceId: event.target.value })} />
            </label>}
            <div role="group" className="py-3" aria-labelledby="gemini-models-title" aria-describedby="gemini-models-help">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p id="gemini-models-title" className="text-sm font-medium text-slate-100">Google Gemini models</p>
                  <p id="gemini-models-help" className="text-xs text-slate-400">Leave a field blank to use the server environment or the built-in default.</p>
                </div>
                <button type="button" className={secondary} disabled={modelsState.loading || settings.credentials.gemini === 'missing'} onClick={() => void loadModels()}>
                  {modelsState.loading ? 'Loading models…' : 'Load available models'}
                </button>
              </div>
              {settings.credentials.gemini === 'missing' && <p className="mt-2 text-xs text-amber-300">Add a Google Gemini key to list and test models.</p>}
              {modelsState.message && <p role={modelsState.error ? 'alert' : 'status'} className={`mt-2 text-xs ${modelsState.error ? 'text-[#FF9CAF]' : 'text-slate-300'}`}>{modelsState.message}</p>}
              {modelKinds.map((kind) => {
                const model = settings.geminiModels[kind];
                const candidate = model.saved.trim() || model.effective;
                const check = checks[kind];
                return <div key={kind} className="mt-4">
                  <label htmlFor={`gemini-${kind}`} className="text-sm text-slate-200">{GEMINI_MODELS[kind].label}</label>
                  <p className="text-xs text-slate-400">{GEMINI_MODELS[kind].detail}</p>
                  <div className="mt-2 flex gap-2">
                    <input id={`gemini-${kind}`} list={`gemini-${kind}-options`} autoComplete="off" spellCheck={false} disabled={busy}
                      className={`${input} font-mono`} value={model.saved} placeholder={GEMINI_MODELS[kind].fallback}
                      onChange={(event) => updateModel(kind, event.target.value)} />
                    <button type="button" aria-label={`Test ${GEMINI_MODELS[kind].label.toLowerCase()}`} className={secondary} disabled={checking[kind] || settings.credentials.gemini === 'missing'} onClick={() => void checkModel(kind, candidate)}>
                      {checking[kind] ? 'Testing…' : 'Test'}
                    </button>
                  </div>
                  <datalist id={`gemini-${kind}-options`}>
                    {availableModels.filter((entry) => entry.kind === kind).map((entry) => <option key={entry.id} value={entry.id} />)}
                  </datalist>
                  <p className="mt-1 text-xs text-slate-400">In use: <span className="font-mono text-slate-300">{model.effective}</span> ({modelSourceLabels[model.source]})</p>
                  {check && ('error' in check
                    ? <p role="alert" className="mt-1 text-xs text-[#FF9CAF]">{check.error}</p>
                    : <p role="status" className={`mt-1 text-xs ${check.ok ? 'text-[#00F5A0]' : 'text-[#FF9CAF]'}`}>
                        <span className="font-mono">{check.model}</span>: {check.ok ? `responded in ${(check.latencyMs / 1000).toFixed(1)} s.` : check.message}
                      </p>)}
                </div>;
              })}
              <p className="mt-3 text-xs text-slate-400">Test sends a one-word request and uses a few tokens on the account. Changes apply after Save providers.</p>
            </div>
            <div className="py-3">
              <p className="text-sm font-medium text-slate-100">Video rendering</p>
              <p className="mt-1 text-xs text-slate-400">The master uses local 2.5D Canvas and FFmpeg. Generate and review optional cloud clips in Stage 3.</p>
            </div>
          </div>
          <button disabled={busy} className={`${primary} mt-3`}>Save providers</button>
          {feedback('routing')}
        </form>

        <section id="api-keys" className={`${panel} scroll-mt-4 p-5 sm:p-6`}>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-white"><KeyRound className="size-5 text-[#00F5A0]" /> API keys</h2>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="API credentials">
            {(Object.keys(CREDENTIALS) as CredentialId[]).map((id) => <button key={id} type="button" aria-pressed={selected === id} disabled={busy} onClick={() => selectKey(id)} className={`min-h-16 rounded-lg border px-3 py-2 text-left ${selected === id ? 'border-[#00F5A0]/60 bg-[#00F5A0]/5' : 'border-white/10 hover:border-white/30'}`}>
              <span className="block text-sm font-medium text-slate-100">{CREDENTIALS[id].label}</span>
              <span className="block text-xs text-slate-400">{statusLabels[settings.credentials[id]]}</span>
            </button>)}
          </div>
          <div className="mt-5 border-t border-white/10 pt-4">
            <form onSubmit={(event) => { event.preventDefault(); updateKey(newKey); }}>
              <label className="block text-sm font-medium text-slate-200">
                {CREDENTIALS[selected].label} key
                <input autoComplete="off" spellCheck={false} className={`${input} mt-2`} type="password" value={newKey} onChange={(event) => setNewKey(event.target.value)} placeholder="Enter a new key" />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className={primary} disabled={busy || !newKey.trim()}>Save key</button>
                {settings.credentials[selected] !== 'missing' && <button type="button" className={secondary} disabled={busy} onClick={() => {
                  if (visibleKey || revealing) { setVisibleKey(''); setPassword(''); setRevealing(false); }
                  else setRevealing(true);
                }}>
                  {visibleKey || revealing ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  {visibleKey || revealing ? 'Hide key' : 'Reveal key'}
                </button>}
                {settings.credentials[selected] === 'saved' && <button type="button" className={secondary} disabled={busy} onClick={() => updateKey(null)}>Remove saved key</button>}
              </div>
            </form>
            {revealing && <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={reveal}>
              <label className="flex-1 text-sm text-slate-200">Confirm your password
                <input required autoComplete="current-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} className={`${input} mt-1`} />
              </label>
              <button className={secondary} disabled={busy}>Show key</button>
            </form>}
            {visibleKey && <label className="mt-4 block text-sm text-slate-200">Key visible for 30 seconds
              <input readOnly autoComplete="off" className={`${input} mt-1 font-mono`} value={visibleKey} />
            </label>}
            {feedback('keys')}
            <p className="mt-4 text-xs text-slate-400">A saved key takes precedence over its server environment value.</p>
          </div>
        </section>
      </div> : <button className={`${secondary} mt-4`} disabled={busy} onClick={() => void perform(async () => setSettings(await studioRequest<AdminSettings>('/api/admin/settings')))}>{busy ? 'Loading settings…' : 'Retry settings'}</button>}
    </main>
  );
}
