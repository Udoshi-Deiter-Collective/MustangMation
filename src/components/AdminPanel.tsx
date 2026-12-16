import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Moon,
  Settings2,
  Sun,
} from 'lucide-react';
import {
  CREDENTIALS, GEMINI_MODELS, PROVIDERS, ROUTES,
  type AdminSettings, type CredentialId, type GeminiModelCheck, type GeminiModelKind, type ProductionRoute,
} from '../types/admin';
import { studioRequest } from '../utils/studioRequest';
import { useTheme } from '../utils/theme';

const statusMeta = {
  saved: { label: 'Saved in studio', badge: 'ember-badge-success' },
  environment: { label: 'From server environment', badge: 'ember-badge-info' },
  missing: { label: 'No key', badge: 'ember-badge-neutral' },
};
const modelSourceLabels = { saved: 'saved in studio', environment: 'server environment', default: 'built-in default' };
const modelKinds = Object.keys(GEMINI_MODELS) as GeminiModelKind[];

export function AdminPanel({ onClose, onSignOut }: { onClose: () => void; onSignOut: () => Promise<void> }) {
  const { theme, toggleTheme } = useTheme();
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
    return (
      <div
        role={status.error ? 'alert' : 'status'}
        className={`ember-alert mt-4 ${status.error ? 'ember-alert-error' : 'ember-alert-success'}`}
      >
        {status.error ? (
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
        ) : (
          <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
        )}
        <p className="text-sm">{status.message}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--color-background)] text-[var(--color-on-surface)]">
      <main className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            <ArrowLeft className="size-4" />
            Back to studio
          </button>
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
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy}
              onClick={() => void perform(onSignOut)}
            >
              <LogOut className="size-4" />
              Sign out
            </button>
          </div>
        </div>

        <div className="pb-6 border-b border-[var(--color-outline-variant)]">
          <p className="ember-overline text-[var(--color-primary-strong)]">Studio administration</p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            Admin
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Manage API access and choose which services receive production prompts, narration text, or audio.
          </p>
          <a href="#api-keys" className="ember-link mt-3 inline-block text-sm font-semibold xl:hidden">
            Jump to API keys
          </a>
        </div>

        {feedback()}

        {settings ? (
          <div className="mt-6 grid items-start gap-6 xl:grid-cols-[1.16fr_1fr]">
            <form onSubmit={saveRouting} className="ember-card p-6">
              <h2 className="flex items-center gap-2 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                <Settings2 className="size-5 text-[var(--color-primary-strong)]" />
                Production providers
              </h2>

              <div className="mt-4 divide-y divide-[var(--color-outline-variant)]">
                {(Object.keys(ROUTES) as ProductionRoute[]).map((task) => {
                  const route = ROUTES[task];
                  const credential = PROVIDERS[settings.routing[task]].key;
                  return (
                    <div key={task} className="grid gap-3 py-4 sm:grid-cols-[1fr_1fr] sm:items-center">
                      <div>
                        <label htmlFor={`route-${task}`} className="field-label">
                          {route.label}
                        </label>
                        <p className="field-helper mt-0.5">{route.detail}</p>
                      </div>
                      <div>
                        <select
                          id={`route-${task}`}
                          disabled={busy}
                          className="field-select"
                          value={settings.routing[task]}
                          onChange={(event) =>
                            setSettings({
                              ...settings,
                              routing: { ...settings.routing, [task]: event.target.value },
                            })
                          }
                        >
                          {route.choices.map((id) => (
                            <option key={id} value={id}>
                              {PROVIDERS[id].label}{id === 'studio' ? ' (local)' : ''}
                            </option>
                          ))}
                        </select>
                        {credential && settings.credentials[credential] === 'missing' && (
                          <span className="ember-badge ember-badge-warning mt-2">
                            API key needed
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

                {settings.routing.voiceover === 'elevenlabs' && (
                  <div className="py-4">
                    <label htmlFor="elevenlabs-voice-id" className="field-label">
                      ElevenLabs Voice ID
                    </label>
                    <input
                      id="elevenlabs-voice-id"
                      className="field-input mt-1.5 font-mono"
                      required
                      value={settings.elevenLabsVoiceId}
                      onChange={(event) =>
                        setSettings({ ...settings, elevenLabsVoiceId: event.target.value })
                      }
                    />
                  </div>
                )}

                <div
                  role="group"
                  className="py-4"
                  aria-labelledby="gemini-models-title"
                  aria-describedby="gemini-models-help"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p id="gemini-models-title" className="text-sm font-semibold text-[var(--color-on-surface)]">
                        Google Gemini models
                      </p>
                      <p id="gemini-models-help" className="field-helper mt-0.5">
                        Leave a field blank to use the server environment or the built-in default.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={modelsState.loading || settings.credentials.gemini === 'missing'}
                      aria-busy={modelsState.loading}
                      onClick={() => void loadModels()}
                    >
                      {modelsState.loading ? 'Loading models…' : 'Load available models'}
                    </button>
                  </div>

                  {settings.credentials.gemini === 'missing' && (
                    <span className="ember-badge ember-badge-warning mt-3">
                      Add a Google Gemini key to list and test models
                    </span>
                  )}

                  {modelsState.message && (
                    <div
                      role={modelsState.error ? 'alert' : 'status'}
                      className={`ember-alert mt-3 py-3 text-xs ${
                        modelsState.error ? 'ember-alert-error' : 'ember-alert-info'
                      }`}
                    >
                      <p>{modelsState.message}</p>
                    </div>
                  )}

                  {modelKinds.map((kind) => {
                    const model = settings.geminiModels[kind];
                    const candidate = model.saved.trim() || model.effective;
                    const check = checks[kind];
                    return (
                      <div key={kind} className="mt-4">
                        <label htmlFor={`gemini-${kind}`} className="field-label">
                          {GEMINI_MODELS[kind].label}
                        </label>
                        <p className="field-helper mt-0.5">{GEMINI_MODELS[kind].detail}</p>
                        <div className="mt-1.5 flex gap-2">
                          <input
                            id={`gemini-${kind}`}
                            list={`gemini-${kind}-options`}
                            autoComplete="off"
                            spellCheck={false}
                            disabled={busy}
                            className="field-input font-mono text-xs"
                            value={model.saved}
                            placeholder={GEMINI_MODELS[kind].fallback}
                            onChange={(event) => updateModel(kind, event.target.value)}
                          />
                          <button
                            type="button"
                            aria-label={`Test ${GEMINI_MODELS[kind].label.toLowerCase()}`}
                            aria-busy={Boolean(checking[kind])}
                            className="btn btn-outline shrink-0"
                            disabled={checking[kind] || settings.credentials.gemini === 'missing'}
                            onClick={() => void checkModel(kind, candidate)}
                          >
                            {checking[kind] ? 'Testing…' : 'Test'}
                          </button>
                        </div>
                        <datalist id={`gemini-${kind}-options`}>
                          {availableModels
                            .filter((entry) => entry.kind === kind)
                            .map((entry) => (
                              <option key={entry.id} value={entry.id} />
                            ))}
                        </datalist>
                        <p className="field-helper mt-1.5">
                          In use:{' '}
                          <code className="font-mono text-[var(--color-on-surface)]">{model.effective}</code>{' '}
                          ({modelSourceLabels[model.source]})
                        </p>
                        {check &&
                          ('error' in check ? (
                            <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-error)]">
                              {check.error}
                            </p>
                          ) : (
                            <p
                              role="status"
                              className={`mt-1.5 text-xs font-medium ${
                                check.ok
                                  ? 'text-[var(--color-success)]'
                                  : 'text-[var(--color-error)]'
                              }`}
                            >
                              <code className="font-mono">{check.model}</code>:{' '}
                              {check.ok
                                ? `responded in ${(check.latencyMs / 1000).toFixed(1)} s.`
                                : check.message}
                            </p>
                          ))}
                      </div>
                    );
                  })}

                  <p className="field-helper mt-3">
                    Test sends a one-word request and uses a few tokens on the account. Changes apply after Save providers.
                  </p>
                </div>

                <div className="py-4">
                  <p className="text-sm font-semibold text-[var(--color-on-surface)]">Video rendering</p>
                  <p className="field-helper mt-1">
                    The master uses local 2.5D Canvas and FFmpeg. Generate and review optional cloud clips in Stage 3.
                  </p>
                </div>
              </div>

              <button type="submit" disabled={busy} aria-busy={busy} className="btn btn-primary mt-4">
                Save providers
              </button>
              {feedback('routing')}
            </form>

            <section id="api-keys" className="ember-card scroll-mt-4 p-6">
              <h2 className="flex items-center gap-2 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                <KeyRound className="size-5 text-[var(--color-primary-strong)]" />
                API keys
              </h2>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="API credentials">
                {(Object.keys(CREDENTIALS) as CredentialId[]).map((id) => {
                  const credStatus = statusMeta[settings.credentials[id]];
                  const isSelected = selected === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={isSelected}
                      disabled={busy}
                      onClick={() => selectKey(id)}
                      className={`min-h-[72px] px-3 py-3 text-left cursor-pointer ${
                        isSelected ? 'ember-card-selected' : 'ember-card-interactive'
                      }`}
                    >
                      <span className="block text-sm font-semibold text-[var(--color-on-surface)]">
                        {CREDENTIALS[id].label}
                      </span>
                      <span className={`ember-badge mt-1.5 ${credStatus.badge}`}>
                        {credStatus.label}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mt-6 border-t border-[var(--color-outline-variant)] pt-6">
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    updateKey(newKey);
                  }}
                >
                  <label htmlFor="admin-credential-key" className="field-label">
                    {CREDENTIALS[selected].label} key
                  </label>
                  <input
                    id="admin-credential-key"
                    autoComplete="off"
                    spellCheck={false}
                    className="field-input mt-1.5 font-mono"
                    type="password"
                    value={newKey}
                    onChange={(event) => setNewKey(event.target.value)}
                    placeholder="Enter a new key"
                  />

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="submit"
                      className="btn btn-secondary"
                      disabled={busy || !newKey.trim()}
                    >
                      Save key
                    </button>
                    {settings.credentials[selected] !== 'missing' && (
                      <button
                        type="button"
                        className="btn btn-outline"
                        disabled={busy}
                        onClick={() => {
                          if (visibleKey || revealing) {
                            setVisibleKey('');
                            setPassword('');
                            setRevealing(false);
                          } else {
                            setRevealing(true);
                          }
                        }}
                      >
                        {visibleKey || revealing ? (
                          <EyeOff className="size-4" />
                        ) : (
                          <Eye className="size-4" />
                        )}
                        {visibleKey || revealing ? 'Hide key' : 'Reveal key'}
                      </button>
                    )}
                    {settings.credentials[selected] === 'saved' && (
                      <button
                        type="button"
                        className="btn btn-destructive"
                        disabled={busy}
                        onClick={() => updateKey(null)}
                      >
                        Remove saved key
                      </button>
                    )}
                  </div>
                </form>

                {revealing && (
                  <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={reveal}>
                    <div className="flex-1 min-w-[200px]">
                      <label htmlFor="admin-reveal-password" className="field-label">
                        Confirm your password
                      </label>
                      <input
                        id="admin-reveal-password"
                        required
                        autoComplete="current-password"
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        className="field-input mt-1"
                      />
                    </div>
                    <button type="submit" className="btn btn-outline" disabled={busy}>
                      Show key
                    </button>
                  </form>
                )}

                {visibleKey && (
                  <div className="mt-4">
                    <label htmlFor="admin-visible-key" className="field-label">
                      Key visible for 30 seconds
                    </label>
                    <input
                      id="admin-visible-key"
                      readOnly
                      autoComplete="off"
                      className="field-input mt-1 font-mono text-xs"
                      value={visibleKey}
                    />
                  </div>
                )}

                {feedback('keys')}
                <p className="field-helper mt-4">
                  A saved key takes precedence over its server environment value.
                </p>
              </div>
            </section>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-outline mt-6"
            disabled={busy}
            aria-busy={busy}
            onClick={() =>
              void perform(async () =>
                setSettings(await studioRequest<AdminSettings>('/api/admin/settings')),
              )
            }
          >
            {busy ? 'Loading settings…' : 'Retry settings'}
          </button>
        )}
      </main>
    </div>
  );
}
