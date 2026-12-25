import { useEffect, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  FolderKanban,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  ScrollText,
  Send,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Users,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  CLAUDE_CLI_MODEL,
  CREDENTIALS,
  GEMINI_MODELS,
  isLlmProviderId,
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
  PROVIDERS,
  ROUTES,
  type AdminSettings,
  type CredentialId,
  type GeminiModelCheck,
  type GeminiModelKind,
  type LlmProviderId,
  type ProductionRoute,
  type ProviderModelCheck,
  type PublishPlatformId,
  type PublishingAccountConfig,
  type ServiceCheckId,
  type ServiceConnectivityResult,
} from '../types/admin';
import {
  checkClaudeCliModelApi,
  checkProviderModelApi,
  checkServiceConnectivity,
  checkServicesConnectivity,
  fetchProviderModels,
  saveClaudeCliModel,
  saveProviderModel,
  savePublishingConfig,
} from '../utils/apiClient';
import { studioRequest } from '../utils/studioRequest';
import type { PipelineWorkspaceState } from '../types/pipeline';
import { getActivePillars, getActiveTopics } from '../utils/taxonomy';
import { useTheme } from '../utils/theme';
import { pushErrorToast, pushToast } from '../utils/toast';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { ErrorReference } from './ErrorReference';
import { AdminCredentialRow } from './AdminCredentialRow';
import { AdminRouteMetaStrip } from './AdminRouteMetaStrip';
import { AdminZernioTransportCard } from './AdminZernioTransportCard';
import { AdminPillarsTopicsPanel } from './AdminPillarsTopicsPanel';
import { AdminUsersSection } from './AdminUsersSection';
import { AdminAuditSection } from './AdminAuditSection';
import { AdminCalendarSection } from './AdminCalendarSection';
import { useOptionalSessionUser } from './SessionUserContext';
import { listUsers } from '../utils/adminUsersApi';
import { VIDEO_PROVIDERS, VIDEO_PROVIDER_IDS } from '../utils/wholeVideo';

export type AdminSectionId = 'overview' | 'pillars-topics' | 'ai-media' | 'publishing' | 'calendar' | 'studio' | 'users';

interface HealthStatus {
  ok: boolean;
  hasGeminiKey: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion?: string;
  mcpEndpoint?: string;
  mcpAuthProtected?: boolean;
}

const MODEL_SOURCE_LABELS = {
  saved: 'saved in studio',
  environment: 'server environment',
  default: 'built-in default',
} as const;

const MODEL_KINDS = Object.keys(GEMINI_MODELS) as GeminiModelKind[];

type AiServiceGroup = 'global-llm' | 'chinese-llm' | 'media';

interface AiMediaServiceEntry {
  service: ServiceCheckId;
  /** Null when the service is connected on the server instead of with a key. */
  credentialId: CredentialId | null;
  /** Steps shown in place of the key field. */
  setup?: string;
  group: AiServiceGroup;
  llmProviderId?: LlmProviderId;
  badgeLabel: string;
  name: string;
  role: string;
  endpointNote: string;
}

const AI_MEDIA_SERVICES: AiMediaServiceEntry[] = [
  // ── Global LLMs & Multi-Model Routers ──────────────────
  {
    service: 'gemini',
    credentialId: 'gemini',
    group: 'global-llm',
    badgeLabel: 'Global LLM · TTS',
    name: 'Google Gemini',
    role: 'Primary AI script writer, storyboard director, critic gate, metadata generator, and optional voiceover.',
    endpointNote: 'Verifies live access via generativelanguage.googleapis.com/v1beta/models.',
  },
  ...LLM_PROVIDER_IDS.filter((id) => LLM_PROVIDERS[id].group === 'global').map((id): AiMediaServiceEntry => ({
    service: id,
    credentialId: id,
    group: 'global-llm',
    llmProviderId: id,
    badgeLabel: id === 'openrouter' ? 'Multi-Model Router' : 'Global LLM',
    name: LLM_PROVIDERS[id].label,
    role: LLM_PROVIDERS[id].role,
    endpointNote: LLM_PROVIDERS[id].endpointNote,
  })),
  // ── Top Chinese Model Providers (Direct APIs) ──────────
  ...LLM_PROVIDER_IDS.filter((id) => LLM_PROVIDERS[id].group === 'chinese').map((id): AiMediaServiceEntry => ({
    service: id,
    credentialId: id,
    group: 'chinese-llm',
    llmProviderId: id,
    badgeLabel: 'Chinese LLM',
    name: LLM_PROVIDERS[id].label,
    role: LLM_PROVIDERS[id].role,
    endpointNote: LLM_PROVIDERS[id].endpointNote,
  })),
  // ── Voice, Captions & Video Media ──────────────────────
  {
    service: 'elevenlabs',
    credentialId: 'elevenlabs',
    group: 'media',
    badgeLabel: 'Voice & Captions',
    name: 'ElevenLabs',
    role: 'Studio neural voiceover (Stage 4) and Scribe v2 word-level caption transcription.',
    endpointNote: 'Verifies subscription tier and remaining character quota via /v1/user/subscription.',
  },
  {
    service: 'deepgram',
    credentialId: 'deepgram',
    group: 'media',
    badgeLabel: 'Captions',
    name: 'Deepgram',
    role: 'Nova-3 word-level speech-to-text alignment for frame-accurate burned-in captions.',
    endpointNote: 'Verifies token and accessible projects via api.deepgram.com/v1/projects.',
  },
  {
    service: 'runway',
    credentialId: 'runway',
    group: 'media',
    badgeLabel: 'Video',
    name: 'Runway (Muse Video 2, PixVerse V7, HappyWan, Gen-4.5 & Veo 3.1 Fast)',
    role: 'Makes the whole Stage 3 video in one pass, or optional preview clips per scene.',
    endpointNote: 'Verifies organization access and checks live credit balance via api.dev.runwayml.com/v1/organization.',
  },
  {
    service: 'higgsfield',
    credentialId: 'higgsfield',
    group: 'media',
    badgeLabel: 'Video',
    name: 'Higgsfield (Muse Video 2, Kling 4.5 & HappyWan)',
    role: 'Makes the whole Stage 3 video in one pass. Paste the key ID and the secret joined by a colon.',
    endpointNote: 'Asks for a free price estimate via api.higgsfield.ai.',
  },
  {
    service: 'fal',
    credentialId: 'fal',
    group: 'media',
    badgeLabel: 'Video',
    name: 'fal.ai (Muse Video 2, PixVerse V7, Kling 4.5, HappyWan & Seedance 2.6)',
    role: 'Makes the whole Stage 3 video in one pass, with the widest choice of models behind one key.',
    endpointNote: 'Reads model prices via api.fal.ai/v1/models/pricing.',
  },
  {
    service: 'openart',
    credentialId: null,
    setup: 'OpenArt has no API keys. Install its command-line tool on the studio server, then run “openart login” there once, as the user the studio runs as. Everyone here then spends that account’s credits.',
    group: 'media',
    badgeLabel: 'Video',
    name: 'OpenArt (Muse Video 2, PixVerse V7, Kling 4.5 & HappyWan)',
    role: 'Makes the whole Stage 3 video in one pass with OpenArt plan credits.',
    endpointNote: 'Reads the signed-in account and its credits with the OpenArt command-line tool.',
  },
];

/** OpenArt is the only service without a key; its sign-in on the server counts instead. */
const isConfigured = ({ credentialId }: AiMediaServiceEntry, settings: AdminSettings): boolean =>
  credentialId ? settings.credentials[credentialId] !== 'missing' : settings.videoProviders.openart;

const AI_SERVICE_GROUP_META: Array<{ id: AiServiceGroup; title: string; subtitle: string }> = [
  {
    id: 'global-llm',
    title: 'Global LLM & Router Providers',
    subtitle: 'Google Gemini, Anthropic (Claude), OpenAI, and OpenRouter multi-model gateway.',
  },
  {
    id: 'chinese-llm',
    title: 'Top Chinese Model Providers',
    subtitle: 'Direct international OpenAI-compatible APIs for DeepSeek, Alibaba Qwen, Moonshot Kimi, Zhipu GLM, and MiniMax.',
  },
  {
    id: 'media',
    title: 'Voice, Captions & Video Media',
    subtitle: 'Neural narration, word-level caption alignment, and cloud video generation.',
  },
];

const ALL_CONNECTIVITY_SERVICES: ServiceCheckId[] = [
  ...AI_MEDIA_SERVICES.map((item) => item.service),
  'claude-cli',
  'youtube',
  'tiktok',
  'instagram',
  'facebook',
  'google-calendar',
  'outlook-calendar',
  'mcp',
];

const SERVICE_DISPLAY_NAMES: Record<ServiceCheckId, string> = {
  gemini: 'Google Gemini',
  'claude-cli': 'Claude Code CLI (local)',
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  qwen: 'Alibaba Qwen (DashScope)',
  moonshot: 'Moonshot AI (Kimi)',
  zhipu: 'Zhipu AI / Z.AI (GLM)',
  minimax: 'MiniMax',
  elevenlabs: 'ElevenLabs',
  deepgram: 'Deepgram',
  runway: 'Runway',
  higgsfield: 'Higgsfield',
  fal: 'fal.ai',
  openart: 'OpenArt',
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
  'google-calendar': 'Google Calendar OAuth',
  'outlook-calendar': 'Microsoft Outlook OAuth',
  mcp: 'MCP Server',
};

const PUBLISHING_PLATFORMS: Array<{
  id: PublishPlatformId;
  name: string;
  apiLabel: string;
  setupHint: string;
  credentials: CredentialId[];
}> = [
  {
    id: 'youtube',
    name: 'YouTube Shorts',
    apiLabel: 'YouTube Data API v3 · OAuth 2.0 Resumable Upload',
    setupHint:
      'Create an OAuth 2.0 client in Google Cloud with YouTube Data API v3 enabled and authorize scope https://www.googleapis.com/auth/youtube.upload (plus youtube.readonly for channel checks). Defaulting to Unlisted aligns with our copyright check gate.',
    credentials: ['youtubeClientId', 'youtubeClientSecret', 'youtubeRefreshToken'],
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    apiLabel: 'TikTok Content Posting API v2 · Direct & Inbox Draft',
    setupHint:
      'Provide a TikTok Access Token, or Client Key + Client Secret + Refresh Token for automatic token refresh. Unaudited TikTok apps should keep Inbox Draft (scope video.upload); audited apps can Direct Post (scope video.publish).',
    credentials: ['tiktokAccessToken', 'tiktokClientKey', 'tiktokClientSecret', 'tiktokRefreshToken'],
  },
  {
    id: 'instagram',
    name: 'Instagram Reels',
    apiLabel: 'Meta Graph API · Resumable Reels Container Publish',
    setupHint:
      'Requires an Instagram Professional (Creator or Business) account linked to a Facebook Page, with instagram_content_publish permission. Enter the numeric IG Business Account ID and long-lived token (or set META_PAGE_ACCESS_TOKEN in server env).',
    credentials: ['instagramAccessToken'],
  },
  {
    id: 'facebook',
    name: 'Facebook Reels',
    apiLabel: 'Meta Graph API · Page Video Reels Upload',
    setupHint:
      'Requires a Facebook Page and a Page Access Token with pages_manage_posts & publish_video permissions. Enter the numeric Facebook Page ID and Page Access Token (or set META_PAGE_ACCESS_TOKEN in server env).',
    credentials: ['facebookPageAccessToken'],
  },
];

function ConnectivityPill({
  result,
  testing,
}: {
  result?: ServiceConnectivityResult;
  testing?: boolean;
}) {
  if (testing) {
    return (
      <span className="ember-badge ember-badge-info inline-flex items-center gap-1.5">
        <Loader2 className="size-3 animate-spin" />
        Testing…
      </span>
    );
  }
  if (!result) {
    return <span className="ember-badge ember-badge-neutral">Not tested yet</span>;
  }
  if (result.ok) {
    return (
      <span className="ember-badge ember-badge-success inline-flex items-center gap-1">
        <CheckCircle2 className="size-3" />
        Connected
        {result.accountLabel ? ` · ${result.accountLabel}` : ''}
        <span className="ember-data opacity-80">({result.latencyMs}ms)</span>
      </span>
    );
  }
  if (result.status === 'missing_credentials') {
    return <span className="ember-badge ember-badge-warning">Missing credentials</span>;
  }
  if (result.status === 'no_quota' || result.status === 'rate_limited') {
    return (
      <span className="ember-badge ember-badge-warning inline-flex items-center gap-1">
        <AlertTriangle className="size-3" />
        {result.status === 'no_quota' ? 'No quota' : 'Rate limited'}
      </span>
    );
  }
  return (
    <span className="ember-badge ember-badge-error inline-flex items-center gap-1">
      {result.status === 'unreachable' ? <WifiOff className="size-3" /> : <XCircle className="size-3" />}
      {result.status === 'auth_failed'
        ? 'Auth failed'
        : result.status === 'unreachable'
          ? 'Unreachable'
          : 'Check failed'}
    </span>
  );
}

export function AdminPanel({
  onClose,
  onSignOut,
  initialSection = 'overview',
  onSettingsUpdated,
  workspace,
  onUpdateWorkspace,
  syncNotice,
  mode,
  pendingReauthReveal = null,
  onReauthRevealConsumed,
}: {
  onClose: () => void;
  onSignOut: () => Promise<void>;
  initialSection?: AdminSectionId;
  onSettingsUpdated?: (settings: AdminSettings) => void;
  workspace: PipelineWorkspaceState;
  onUpdateWorkspace: Dispatch<SetStateAction<PipelineWorkspaceState>>;
  syncNotice?: string | null;
  /** Editors only see Pillars and Topics and never call /api/admin/*; the server stays authoritative. */
  mode: 'admin' | 'editor';
  /** Credential to reveal automatically after an SSO re-authentication round trip. */
  pendingReauthReveal?: CredentialId | null;
  /** The reauth marker is single-use server-side: clear the pending reveal once it is sent (WR-C03). */
  onReauthRevealConsumed?: () => void;
}) {
  const { theme, toggleTheme } = useTheme();
  const isAdminMode = mode === 'admin';
  const sessionUser = useOptionalSessionUser();
  const [activeUserCount, setActiveUserCount] = useState<number | null>(null);
  const [section, setSection] = useState<AdminSectionId>(isAdminMode ? initialSection : 'pillars-topics');
  const [usersTab, setUsersTab] = useState<'users' | 'audit'>('users');
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [publishingDraft, setPublishingDraft] = useState<PublishingAccountConfig | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<ErrorNotice | null>(null);
  const [routingStatus, setRoutingStatus] = useState<{ message: string; error: boolean; correlationId?: string }>({ message: '', error: false });
  const [publishingStatus, setPublishingStatus] = useState<{ message: string; error: boolean; correlationId?: string }>({ message: '', error: false });

  // Gemini model discovery & probe state
  const [availableModels, setAvailableModels] = useState<{ id: string; kind: GeminiModelKind }[]>([]);
  const [modelsState, setModelsState] = useState<{ loading: boolean; message: string; error: boolean; correlationId?: string }>({
    loading: false,
    message: '',
    error: false,
  });
  const [checkingModel, setCheckingModel] = useState<Partial<Record<GeminiModelKind, boolean>>>({});
  const [modelChecks, setModelChecks] = useState<Partial<Record<GeminiModelKind, GeminiModelCheck | { error: string; correlationId?: string }>>>({});

  // API LLM providers: filter, live model discovery, save, and per-model probe state
  const [aiGroupFilter, setAiGroupFilter] = useState<'all' | AiServiceGroup>('all');
  const [providerCatalogs, setProviderCatalogs] = useState<Partial<Record<LlmProviderId, string[]>>>({});
  const [providerCatalogState, setProviderCatalogState] = useState<
    Partial<Record<LlmProviderId, { loading: boolean; message: string; error: boolean; correlationId?: string }>>
  >({});
  const [checkingProviderModel, setCheckingProviderModel] = useState<Partial<Record<LlmProviderId, boolean>>>({});
  const [savingProviderModel, setSavingProviderModel] = useState<Partial<Record<LlmProviderId, boolean>>>({});
  const [providerModelChecks, setProviderModelChecks] = useState<
    Partial<Record<LlmProviderId, ProviderModelCheck | { error: string; correlationId?: string }>>
  >({});

  // Local Claude Code CLI model save & check state
  const [checkingClaudeCli, setCheckingClaudeCli] = useState(false);
  const [savingClaudeCli, setSavingClaudeCli] = useState(false);
  const [claudeCliCheck, setClaudeCliCheck] = useState<
    ProviderModelCheck | { error: string; correlationId?: string } | null
  >(null);

  // Live service connectivity results
  const [connectivity, setConnectivity] = useState<Partial<Record<ServiceCheckId, ServiceConnectivityResult>>>({});
  const [testingServices, setTestingServices] = useState<Partial<Record<ServiceCheckId, boolean>>>({});
  const [batchTesting, setBatchTesting] = useState(false);

  function applySettings(next: AdminSettings) {
    setSettings(next);
    setPublishingDraft(next.publishing);
    onSettingsUpdated?.(next);
  }

  async function loadInitialData() {
    setBusy(true);
    setLoadError(null);
    try {
      const [loadedSettings, loadedHealth] = await Promise.all([
        studioRequest<AdminSettings>('/api/admin/settings'),
        fetch('/api/health', { cache: 'no-store' })
          .then((r) => (r.ok ? (r.json() as Promise<HealthStatus>) : null))
          .catch(() => null),
      ]);
      applySettings(loadedSettings);
      if (loadedHealth) setHealth(loadedHealth);
    } catch (error) {
      setLoadError(toErrorNotice(error, 'Could not load admin settings.'));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (mode !== 'admin') return;
    void loadInitialData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    if (mode !== 'admin') return;
    let cancelled = false;
    listUsers({ filter: 'active' })
      .then((res) => {
        if (!cancelled) setActiveUserCount(res.users.length);
      })
      .catch(() => {
        if (!cancelled) setActiveUserCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  async function handleSaveCredential(id: CredentialId, value: string | null) {
    const saved = await studioRequest<AdminSettings>(`/api/admin/keys/${id}`, 'PUT', { value });
    applySettings(saved);
    pushToast(
      value === null
        ? `Removed saved ${CREDENTIALS[id].label}.`
        : `Saved ${CREDENTIALS[id].label}.`,
      'success',
    );
  }

  async function handleRevealCredential(id: CredentialId, proof: { password: string } | { reauth: true }): Promise<string> {
    const { value } = await studioRequest<{ value: string }>(`/api/admin/keys/${id}/reveal`, 'POST', proof);
    return value;
  }

  async function handleSaveRouting(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);
    setRoutingStatus({ message: '', error: false });
    try {
      const saved = await studioRequest<AdminSettings>('/api/admin/settings', 'PUT', {
        routing: settings.routing,
        elevenLabsVoiceId: settings.elevenLabsVoiceId,
        geminiModels: Object.fromEntries(MODEL_KINDS.map((kind) => [kind, settings.geminiModels[kind].saved.trim()])),
        providerModels: Object.fromEntries(
          LLM_PROVIDER_IDS.map((provider) => [provider, settings.providerModels[provider].saved.trim()]),
        ),
        claudeCliModel: settings.claudeCliModel.saved.trim(),
      });
      applySettings(saved);
      setRoutingStatus({ message: 'Production providers saved.', error: false });
      pushToast('Production providers saved.', 'success');
    } catch (error) {
      const notice = toErrorNotice(error, 'Could not save production providers.');
      setRoutingStatus({ message: notice.message, error: true, correlationId: notice.correlationId });
      pushErrorToast(error, 'Could not save production providers.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePublishingConfig(event?: FormEvent) {
    event?.preventDefault();
    if (!publishingDraft) return;
    setBusy(true);
    setPublishingStatus({ message: '', error: false });
    try {
      const saved = await savePublishingConfig(publishingDraft);
      applySettings(saved);
      setPublishingStatus({ message: 'Publishing account configuration saved.', error: false });
      pushToast('Publishing account configuration saved.', 'success');
    } catch (error) {
      const notice = toErrorNotice(error, 'Could not save publishing account configuration.');
      setPublishingStatus({ message: notice.message, error: true, correlationId: notice.correlationId });
      pushErrorToast(error, 'Could not save publishing account configuration.');
    } finally {
      setBusy(false);
    }
  }

  async function runSingleConnectivityTest(service: ServiceCheckId) {
    setTestingServices((prev) => ({ ...prev, [service]: true }));
    try {
      const result = await checkServiceConnectivity(service);
      setConnectivity((prev) => ({ ...prev, [service]: result }));
      if (result.ok) {
        pushToast(result.message, 'success');
      } else {
        pushToast(result.message, 'default');
      }
    } catch (error) {
      const msg = toErrorNotice(error, 'Connectivity test failed.').message;
      setConnectivity((prev) => ({
        ...prev,
        [service]: {
          service,
          ok: false,
          status: 'error',
          latencyMs: 0,
          message: msg,
          checkedAt: new Date().toISOString(),
        },
      }));
      pushErrorToast(error, 'Connectivity test failed.');
    } finally {
      setTestingServices((prev) => ({ ...prev, [service]: false }));
    }
  }

  async function runBatchConnectivityTest(services: ServiceCheckId[], groupLabel: string) {
    setBatchTesting(true);
    const marking: Partial<Record<ServiceCheckId, boolean>> = {};
    for (const s of services) marking[s] = true;
    setTestingServices((prev) => ({ ...prev, ...marking }));
    try {
      const { results } = await checkServicesConnectivity(services);
      const nextMap: Partial<Record<ServiceCheckId, ServiceConnectivityResult>> = {};
      for (const r of results) nextMap[r.service] = r;
      setConnectivity((prev) => ({ ...prev, ...nextMap }));
      const passed = results.filter((r) => r.ok).length;
      if (passed === results.length) {
        pushToast(`All ${passed} ${groupLabel} connected.`, 'success');
      } else {
        pushToast(`${passed} of ${results.length} ${groupLabel} connected. Review cards below for details.`, 'default');
      }
    } catch (error) {
      pushErrorToast(error, 'Connectivity test batch failed.');
    } finally {
      const cleared: Partial<Record<ServiceCheckId, boolean>> = {};
      for (const s of services) cleared[s] = false;
      setTestingServices((prev) => ({ ...prev, ...cleared }));
      setBatchTesting(false);
    }
  }

  async function loadModels() {
    setModelsState({ loading: true, message: '', error: false });
    try {
      const { models } = await studioRequest<{ models: { id: string; kind: GeminiModelKind }[] }>(
        '/api/admin/gemini-models',
      );
      setAvailableModels(models);
      setModelsState({
        loading: false,
        message: `${models.length} Gemini models visible to this key. Listing does not confirm quota; use Test.`,
        error: false,
      });
    } catch (error) {
      const notice = toErrorNotice(error, 'Could not load Gemini models.');
      setModelsState({ loading: false, message: notice.message, error: true, correlationId: notice.correlationId });
    }
  }

  async function checkModel(kind: GeminiModelKind, model: string) {
    setCheckingModel((current) => ({ ...current, [kind]: true }));
    try {
      const result = await studioRequest<GeminiModelCheck>('/api/admin/gemini-models/check', 'POST', { kind, model });
      setModelChecks((current) => ({ ...current, [kind]: result }));
    } catch (error) {
      setModelChecks((current) => ({
        ...current,
        [kind]: (() => {
          const notice = toErrorNotice(error, 'Model check failed.');
          return { error: notice.message, correlationId: notice.correlationId };
        })(),
      }));
    } finally {
      setCheckingModel((current) => ({ ...current, [kind]: false }));
    }
  }

  function updateModel(kind: GeminiModelKind, value: string) {
    if (!settings) return;
    setSettings({
      ...settings,
      geminiModels: {
        ...settings.geminiModels,
        [kind]: { ...settings.geminiModels[kind], saved: value },
      },
    });
  }

  function updateProviderModelDraft(provider: LlmProviderId, value: string) {
    if (!settings) return;
    setSettings({
      ...settings,
      providerModels: {
        ...settings.providerModels,
        [provider]: { ...settings.providerModels[provider], saved: value },
      },
    });
  }

  async function handleSaveProviderModel(provider: LlmProviderId) {
    if (!settings) return;
    const raw = settings.providerModels[provider].saved.trim();
    setSavingProviderModel((prev) => ({ ...prev, [provider]: true }));
    try {
      const saved = await saveProviderModel(provider, raw);
      applySettings(saved);
      pushToast(
        raw
          ? `Saved ${LLM_PROVIDERS[provider].label} model (${raw}).`
          : `Reset ${LLM_PROVIDERS[provider].label} model to ${saved.providerModels[provider].effective}.`,
        'success',
      );
    } catch (error) {
      pushErrorToast(error, `Could not save ${LLM_PROVIDERS[provider].label} model.`);
    } finally {
      setSavingProviderModel((prev) => ({ ...prev, [provider]: false }));
    }
  }

  async function loadProviderModels(provider: LlmProviderId) {
    setProviderCatalogState((prev) => ({
      ...prev,
      [provider]: { loading: true, message: '', error: false },
    }));
    try {
      const { models } = await fetchProviderModels(provider);
      setProviderCatalogs((prev) => ({ ...prev, [provider]: models }));
      setProviderCatalogState((prev) => ({
        ...prev,
        [provider]: {
          loading: false,
          message: `${models.length} models visible to this key. Select from the dropdown or type any ID, then click Test model.`,
          error: false,
        },
      }));
    } catch (error) {
      const notice = toErrorNotice(error, `Could not load ${LLM_PROVIDERS[provider].label} models.`);
      setProviderCatalogState((prev) => ({
        ...prev,
        [provider]: { loading: false, message: notice.message, error: true, correlationId: notice.correlationId },
      }));
    }
  }

  async function checkLlmProviderModel(provider: LlmProviderId, model: string) {
    setCheckingProviderModel((prev) => ({ ...prev, [provider]: true }));
    try {
      const result = await checkProviderModelApi(provider, model);
      setProviderModelChecks((prev) => ({ ...prev, [provider]: result }));
    } catch (error) {
      const notice = toErrorNotice(error, `${LLM_PROVIDERS[provider].label} model check failed.`);
      setProviderModelChecks((prev) => ({
        ...prev,
        [provider]: { error: notice.message, correlationId: notice.correlationId },
      }));
    } finally {
      setCheckingProviderModel((prev) => ({ ...prev, [provider]: false }));
    }
  }

  function updateClaudeCliModelDraft(value: string) {
    if (!settings) return;
    setSettings({
      ...settings,
      claudeCliModel: { ...settings.claudeCliModel, saved: value },
    });
  }

  async function handleSaveClaudeCliModel() {
    if (!settings) return;
    const raw = settings.claudeCliModel.saved.trim();
    setSavingClaudeCli(true);
    try {
      const saved = await saveClaudeCliModel(raw);
      applySettings(saved);
      pushToast(
        raw
          ? `Saved Claude Code CLI model (${raw}).`
          : `Reset Claude Code CLI model to ${saved.claudeCliModel.effective}.`,
        'success',
      );
    } catch (error) {
      pushErrorToast(error, 'Could not save Claude Code CLI model.');
    } finally {
      setSavingClaudeCli(false);
    }
  }

  async function handleCheckClaudeCliModel(model: string) {
    setCheckingClaudeCli(true);
    try {
      const result = await checkClaudeCliModelApi(model);
      setClaudeCliCheck(result);
    } catch (error) {
      const notice = toErrorNotice(error, 'Claude Code CLI model check failed.');
      setClaudeCliCheck({ error: notice.message, correlationId: notice.correlationId });
    } finally {
      setCheckingClaudeCli(false);
    }
  }

  const aiConfiguredCount = settings
    ? AI_MEDIA_SERVICES.filter((item) => isConfigured(item, settings)).length
    : 0;
  const platformsReadyCount = settings
    ? (Object.values(settings.platformReadiness).filter(Boolean).length)
    : 0;
  const mcpConfigured = settings ? settings.credentials.mcp !== 'missing' : false;
  const liveConnectedCount = Object.values(connectivity).filter((r) => r?.ok).length;
  const liveTestedCount = Object.values(connectivity).filter(Boolean).length;

  const activePillarsCount = getActivePillars(workspace.pillars).length;
  const activeTopicsCount = getActiveTopics(workspace.topics).length;
  const archivedItemsCount =
    workspace.pillars.length - activePillarsCount + (workspace.topics.length - activeTopicsCount);

  const routedLlmProviders: LlmProviderId[] = settings
    ? Array.from(
        new Set(
          (['parser', 'script', 'storyboard', 'publishing'] as const)
            .map((route) => settings.routing[route])
            .filter((choice): choice is LlmProviderId => isLlmProviderId(choice)),
        ),
      )
    : [];
  const claudeCliRouted = settings
    ? (['parser', 'script', 'storyboard', 'publishing'] as const).some((route) => settings.routing[route] === 'claude-cli')
    : false;
  const configurableCredentialServiceCount = AI_MEDIA_SERVICES.length + PUBLISHING_PLATFORMS.length + 1;

  // SSO-only admins (no local password) re-authenticate with Authentik to reveal (D-19).
  const revealProps = (id: CredentialId) => ({
    revealMode: (sessionUser && !sessionUser.signInMethods.password ? 'sso' : 'password') as 'sso' | 'password',
    returnSection: section,
    autoReveal: pendingReauthReveal === id,
    onAutoRevealStarted: onReauthRevealConsumed,
  });

  const allNavItems: Array<{
    id: AdminSectionId;
    label: string;
    subtitle: string;
    icon: typeof Settings2;
    badge: string;
    badgeTone: string;
  }> = [
    {
      id: 'overview',
      label: 'Overview & Routing',
      subtitle: 'Provider routing & models',
      icon: Settings2,
      badge: `${aiConfiguredCount + platformsReadyCount + (mcpConfigured ? 1 : 0)}/${configurableCredentialServiceCount}`,
      badgeTone: 'ember-badge-neutral',
    },
    {
      id: 'pillars-topics',
      label: 'Pillars and Topics',
      subtitle: 'Add, archive & delete taxonomy',
      icon: FolderKanban,
      badge: `${activePillarsCount}P · ${activeTopicsCount}T`,
      badgeTone: 'ember-badge-brand',
    },
    {
      id: 'ai-media',
      label: 'AI & Media Services',
      subtitle: 'LLMs, routers, Chinese models & media',
      icon: Sparkles,
      badge: `${aiConfiguredCount}/${AI_MEDIA_SERVICES.length}`,
      badgeTone: aiConfiguredCount > 0 ? 'ember-badge-info' : 'ember-badge-warning',
    },
    {
      id: 'publishing',
      label: 'Publishing Platforms',
      subtitle: 'YT Shorts, TikTok, IG & FB Reels',
      icon: Send,
      badge: `${platformsReadyCount}/4 ready`,
      badgeTone: platformsReadyCount > 0 ? 'ember-badge-success' : 'ember-badge-neutral',
    },
    {
      id: 'calendar',
      label: 'Calendar & Scheduling',
      subtitle: 'Google, Outlook, iCal & timeliness',
      icon: Calendar,
      badge: settings
        ? `${[settings.calendarProviderReadiness.google, settings.calendarProviderReadiness.outlook].filter(Boolean).length}/2 OAuth`
        : '0/2 OAuth',
      badgeTone:
        settings && (settings.calendarProviderReadiness.google || settings.calendarProviderReadiness.outlook)
          ? 'ember-badge-success'
          : 'ember-badge-neutral',
    },
    {
      id: 'studio',
      label: 'Studio & Automation',
      subtitle: 'MCP token, Zernio & FFmpeg health',
      icon: Server,
      badge: mcpConfigured ? 'Deprecated' : 'Unset',
      badgeTone: mcpConfigured ? 'ember-badge-warning' : 'ember-badge-neutral',
    },
    {
      id: 'users',
      label: 'Users & access',
      subtitle: 'Invites, roles, sessions & audit',
      icon: Users,
      badge: activeUserCount === null ? '' : String(activeUserCount),
      badgeTone: 'ember-badge-neutral',
    },
  ];
  const navItems = isAdminMode ? allNavItems : allNavItems.filter((item) => item.id === 'pillars-topics');

  return (
    <div className="min-h-screen bg-[var(--color-background)] text-[var(--color-on-surface)] flex flex-col">
      {/* Sticky Admin Header */}
      <header className="h-14 sticky top-0 z-20 bg-[var(--color-surface)]/95 backdrop-blur-md border-b border-[var(--color-outline-variant)] px-4 sm:px-6 lg:px-8 xl:px-10 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            <ArrowLeft className="size-4" />
            Back to studio
          </button>
          <div className="h-5 w-px bg-[var(--color-outline-variant)] hidden sm:block" />
          <div className="hidden sm:flex items-center gap-2 min-w-0">
            <ShieldCheck className="size-4 text-[var(--color-primary-strong)] shrink-0" />
            <span className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
              {isAdminMode ? 'Studio Administration' : 'Pillars and Topics'}
            </span>
          </div>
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
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busy}
            onClick={() => void onSignOut()}
          >
            <LogOut className="size-4" />
            Sign out
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row items-start gap-6 w-full px-4 sm:px-6 lg:px-8 xl:px-10 pt-6 pb-10">
        {/* Categorized Side Navigation */}
        <aside
          aria-label="Admin categories"
          className="w-full lg:w-[312px] xl:w-[336px] shrink-0 lg:sticky lg:top-20 rounded-[var(--radius-2xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] shadow-[var(--shadow-1)] p-4"
        >
          <div className="px-2 pb-3 mb-3 border-b border-[var(--color-outline-variant)]">
            <p className="ember-overline text-[var(--color-on-surface-variant)]">
              Studio Administration
            </p>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
              Manage content taxonomy, provider routes, encrypted credentials, and live connectivity.
            </p>
          </div>

          <nav className="flex lg:flex-col gap-2 overflow-x-auto lg:overflow-visible pb-1 lg:pb-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setSection(item.id)}
                  className={`shrink-0 lg:shrink lg:w-full text-left rounded-[var(--radius-xl)] px-3.5 py-3 transition-colors cursor-pointer flex items-start gap-3 border ${
                    active
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary-strong)]/35 shadow-[var(--shadow-1)]'
                      : 'bg-transparent border-transparent text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-low)] hover:border-[var(--color-outline-variant)]'
                  }`}
                >
                  <span
                    className={`mt-0.5 size-8 rounded-[var(--radius-lg)] flex items-center justify-center shrink-0 ${
                      active
                        ? 'bg-[var(--color-surface)]/70 text-[var(--color-primary-strong)]'
                        : 'bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)]'
                    }`}
                  >
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1 text-left">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm font-semibold leading-5">{item.label}</span>
                      {item.badge && <span className={`ember-badge ember-data shrink-0 ${item.badgeTone}`}>{item.badge}</span>}
                    </div>
                    <p
                      className={`text-xs leading-5 mt-1 hidden lg:block ${
                        active ? 'text-[var(--color-on-primary-container)]/85' : 'text-[var(--color-on-surface-variant)]'
                      }`}
                    >
                      {item.subtitle}
                    </p>
                  </div>
                </button>
              );
            })}
          </nav>

          {/* Compact Security Callout in Side Rail */}
          <div className="mt-5 hidden lg:block rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
            <p className="text-xs font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
              <ShieldCheck className="size-4 text-[var(--color-success)] shrink-0" />
              AES-256-GCM Encrypted
            </p>
            <p className="mt-1.5 text-xs leading-5 text-[var(--color-on-surface-variant)]">
              Saved tokens are encrypted at rest on the studio server and override server environment variables.
              Connectivity tests verify live credentials without exposing secrets.
            </p>
          </div>
        </aside>

        {/* Main Admin Content Pane */}
        <main className="flex-1 min-w-0 w-full">
          <div className="w-full">
            {isAdminMode && loadError && (
              <div role="alert" className="ember-alert ember-alert-error mb-6">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="text-sm font-medium">{loadError.message}</p>
                  <ErrorReference correlationId={loadError.correlationId} className="mt-1" />
                  <button
                    type="button"
                    className="btn btn-outline btn-sm mt-2"
                    onClick={() => void loadInitialData()}
                  >
                    Retry loading settings
                  </button>
                </div>
              </div>
            )}

            {isAdminMode && section === 'users' ? (
              <div className="space-y-6">
                <div
                  role="tablist"
                  aria-label="Users and audit views"
                  className="flex flex-wrap items-center gap-2 border-b border-[var(--color-outline-variant)] pb-3"
                >
                  <button
                    type="button"
                    role="tab"
                    id="admin-users-tab"
                    aria-selected={usersTab === 'users'}
                    aria-controls="admin-users-tabpanel"
                    onClick={() => setUsersTab('users')}
                    className={`btn btn-sm ${usersTab === 'users' ? 'btn-secondary' : 'btn-outline'}`}
                  >
                    <Users className="size-3.5" aria-hidden="true" />
                    Users &amp; access
                    {activeUserCount !== null && (
                      <span className="ember-badge ember-badge-neutral ember-data text-[10px] ml-1">
                        {activeUserCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="admin-audit-tab"
                    aria-selected={usersTab === 'audit'}
                    aria-controls="admin-audit-tabpanel"
                    onClick={() => setUsersTab('audit')}
                    className={`btn btn-sm ${usersTab === 'audit' ? 'btn-secondary' : 'btn-outline'}`}
                  >
                    <ScrollText className="size-3.5" aria-hidden="true" />
                    Audit trail
                  </button>
                </div>
                {usersTab === 'users' ? (
                  <div role="tabpanel" id="admin-users-tabpanel" aria-labelledby="admin-users-tab">
                    <AdminUsersSection />
                  </div>
                ) : (
                  <div role="tabpanel" id="admin-audit-tabpanel" aria-labelledby="admin-audit-tab">
                    <AdminAuditSection />
                  </div>
                )}
              </div>
            ) : section === 'pillars-topics' ? (
              <AdminPillarsTopicsPanel
                workspace={workspace}
                onUpdateWorkspace={onUpdateWorkspace}
                syncNotice={syncNotice}
                canDeleteArtifacts={mode === 'admin'}
              />
            ) : !settings ? (
              !loadError && (
                <div className="ember-card p-8 flex items-center gap-3 text-sm text-[var(--color-on-surface-variant)]">
                  <Loader2 className="size-4 animate-spin text-[var(--color-primary-strong)]" />
                  Loading administration settings…
                </div>
              )
            ) : (
              <>
                {/* ── SECTION 1: OVERVIEW & ROUTING ─────────────────────────────── */}
                {section === 'overview' && (
                  <div className="space-y-6">
                    <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[var(--color-outline-variant)]">
                      <div>
                        <p className="ember-overline text-[var(--color-primary-strong)]">Overview & Routing</p>
                        <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
                          Service health & provider routing
                        </h1>
                        <p className="mt-1 text-sm text-[var(--color-on-surface-variant)] max-w-[68ch]">
                          Review configured accounts across AI production and social publishing, test connectivity, and assign providers to each pipeline stage.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={batchTesting}
                        aria-busy={batchTesting}
                        onClick={() =>
                          void runBatchConnectivityTest(ALL_CONNECTIVITY_SERVICES, 'services')
                        }
                        className="btn btn-outline shrink-0"
                      >
                        {batchTesting ? <Loader2 className="size-4 animate-spin" /> : <Wifi className="size-4" />}
                        {batchTesting ? 'Testing all…' : 'Test all services'}
                      </button>
                    </div>

                    {/* KPI Summary Cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                      <button
                        type="button"
                        onClick={() => setSection('pillars-topics')}
                        className="ember-card-interactive p-4 text-left cursor-pointer"
                      >
                        <div className="flex items-center justify-between">
                          <span className="ember-overline text-[var(--color-on-surface-variant)]">Pillars &amp; Topics</span>
                          <FolderKanban className="size-4 text-[var(--color-primary-strong)]" />
                        </div>
                        <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
                          {activePillarsCount}{' '}
                          <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">
                            / {activeTopicsCount} topics
                          </span>
                        </p>
                        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                          {archivedItemsCount > 0
                            ? `${archivedItemsCount} archived · Add, archive or delete`
                            : 'Add, archive or delete pillars & topics'}
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSection('ai-media')}
                        className="ember-card-interactive p-4 text-left cursor-pointer"
                      >
                        <div className="flex items-center justify-between">
                          <span className="ember-overline text-[var(--color-on-surface-variant)]">AI & Media</span>
                          <Sparkles className="size-4 text-[var(--color-primary-strong)]" />
                        </div>
                        <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
                          {aiConfiguredCount}{' '}
                          <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">
                            / {AI_MEDIA_SERVICES.length} services
                          </span>
                        </p>
                        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                          Gemini, Anthropic, OpenAI, OpenRouter, Chinese LLMs &amp; media
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSection('publishing')}
                        className="ember-card-interactive p-4 text-left cursor-pointer"
                      >
                        <div className="flex items-center justify-between">
                          <span className="ember-overline text-[var(--color-on-surface-variant)]">One-Click Publishing</span>
                          <Send className="size-4 text-[var(--color-primary-strong)]" />
                        </div>
                        <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
                          {platformsReadyCount}{' '}
                          <span className="text-sm font-normal text-[var(--color-on-surface-variant)]">/ 4 platforms</span>
                        </p>
                        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                          YouTube Shorts, TikTok, Instagram Reels & Facebook Reels
                        </p>
                      </button>

                      <div className="ember-card p-4">
                        <div className="flex items-center justify-between">
                          <span className="ember-overline text-[var(--color-on-surface-variant)]">Live Connectivity</span>
                          <Activity className="size-4 text-[var(--color-success)]" />
                        </div>
                        <p className="mt-2 text-2xl font-bold ember-data text-[var(--color-on-surface)]">
                          {liveTestedCount > 0 ? `${liveConnectedCount} / ${liveTestedCount}` : 'Unchecked'}
                        </p>
                        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                          {liveTestedCount > 0
                            ? 'Verified live in this admin session'
                            : 'Click "Test all services" to run live probes'}
                        </p>
                      </div>
                    </div>

                    {/* Batch test results preview if any tested */}
                    {liveTestedCount > 0 && (
                      <section className="ember-card p-5">
                        <h2 className="text-sm font-semibold text-[var(--color-on-surface)] mb-3">
                          Latest connectivity checks
                        </h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-2.5">
                          {ALL_CONNECTIVITY_SERVICES
                            .filter((id) => Boolean(connectivity[id]))
                            .map((id) => {
                              const r = connectivity[id]!;
                              return (
                                <div
                                  key={id}
                                  className="rounded-[10px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] px-3 py-2.5 flex items-start justify-between gap-2"
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-[var(--color-on-surface)]">
                                      {SERVICE_DISPLAY_NAMES[id]}
                                    </p>
                                    <p className="text-[11px] text-[var(--color-on-surface-variant)] mt-0.5 line-clamp-2">
                                      {r.message}
                                    </p>
                                  </div>
                                  <ConnectivityPill result={r} testing={testingServices[id]} />
                                </div>
                              );
                            })}
                        </div>
                      </section>
                    )}

                    {/* Production Providers Routing Form */}
                    <form onSubmit={handleSaveRouting} className="ember-card p-6">
                      <h2 className="flex items-center gap-2 text-[18px] leading-[26px] font-semibold text-[var(--color-on-surface)]">
                        <Settings2 className="size-5 text-[var(--color-primary-strong)]" />
                        Production provider routing
                      </h2>

                      <div className="mt-4 divide-y divide-[var(--color-outline-variant)]">
                        {(Object.keys(ROUTES) as ProductionRoute[]).map((task) => {
                          const route = ROUTES[task];
                          const selected = settings.routing[task];
                          // Video is only made in one pass, so there is nothing to choose here (D-04).
                          const fixed = task === 'sceneClips';
                          const credential = PROVIDERS[selected].key;
                          const isTextRoute =
                            task === 'parser' || task === 'script' || task === 'storyboard' || task === 'publishing';
                          const activeModelLabel =
                            selected === 'gemini'
                              ? task === 'voiceover'
                                ? settings.geminiModels.tts.effective
                                : settings.geminiModels.text.effective
                              : selected === 'claude-cli'
                                ? settings.claudeCliModel.saved.trim() || settings.claudeCliModel.effective
                                : isLlmProviderId(selected)
                                  ? settings.providerModels[selected].saved.trim() || settings.providerModels[selected].effective
                                  : null;
                          return (
                            <div key={task} className="grid gap-3 py-4 sm:grid-cols-[1fr_1fr] sm:items-center">
                              <div>
                                {fixed ? (
                                  <p className="field-label">{route.label}</p>
                                ) : (
                                  <label htmlFor={`route-${task}`} className="field-label">
                                    {route.label}
                                  </label>
                                )}
                                <p className="field-helper mt-0.5">{route.detail}</p>
                              </div>
                              <div>
                                {fixed ? (
                                  <p className="text-sm text-[var(--color-on-surface)]">Video is generated in one pass</p>
                                ) : (
                                  <select
                                    id={`route-${task}`}
                                    disabled={busy}
                                    className="field-select"
                                    value={selected}
                                    onChange={(event) =>
                                      setSettings({
                                        ...settings,
                                        routing: { ...settings.routing, [task]: event.target.value },
                                      })
                                    }
                                  >
                                    {isTextRoute ? (
                                      <>
                                        <optgroup label="Local Subscription CLI (This Machine Only)">
                                          <option value="claude-cli">{PROVIDERS['claude-cli'].label}</option>
                                        </optgroup>
                                        <optgroup label="Global LLM & Router Providers">
                                          {(['gemini', 'anthropic', 'openai', 'openrouter'] as const).map((id) => (
                                            <option key={id} value={id}>
                                              {PROVIDERS[id].label}
                                            </option>
                                          ))}
                                        </optgroup>
                                        <optgroup label="Top Chinese Model Providers">
                                          {(['deepseek', 'qwen', 'moonshot', 'zhipu', 'minimax'] as const).map((id) => (
                                            <option key={id} value={id}>
                                              {PROVIDERS[id].label}
                                            </option>
                                          ))}
                                        </optgroup>
                                      </>
                                    ) : (
                                      route.choices.map((id) => (
                                        <option key={id} value={id}>
                                          {PROVIDERS[id].label}
                                          {id === 'studio' ? ' (local)' : ''}
                                        </option>
                                      ))
                                    )}
                                  </select>
                                )}
                                <AdminRouteMetaStrip
                                  task={task}
                                  selected={selected}
                                  activeModelLabel={activeModelLabel}
                                  credential={credential ?? null}
                                  credentialState={credential ? settings.credentials[credential] : null}
                                  connected={selected === 'one-pass' ? VIDEO_PROVIDER_IDS.filter((id) => settings.videoProviders[id]).map((id) => VIDEO_PROVIDERS[id].label) : undefined}
                                  onConfigureKey={() => setSection('ai-media')}
                                />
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
                                Leave blank to use the server environment variable or built-in default.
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
                            <span className="ember-badge ember-badge-warning mt-3 whitespace-normal max-w-full leading-4">
                              Add a Google Gemini key in AI &amp; Media Services to list and test models
                            </span>
                          )}

                          {modelsState.message && (
                            <div
                              role={modelsState.error ? 'alert' : 'status'}
                              className={`ember-alert mt-3 py-3 text-xs ${
                                modelsState.error ? 'ember-alert-error' : 'ember-alert-info'
                              }`}
                            >
                              <div>
                                <p>{modelsState.message}</p>
                                {modelsState.error && <ErrorReference correlationId={modelsState.correlationId} className="mt-1" />}
                              </div>
                            </div>
                          )}

                          {MODEL_KINDS.map((kind) => {
                            const model = settings.geminiModels[kind];
                            const candidate = model.saved.trim() || model.effective;
                            const check = modelChecks[kind];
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
                                    aria-busy={Boolean(checkingModel[kind])}
                                    className="btn btn-outline shrink-0"
                                    disabled={checkingModel[kind] || settings.credentials.gemini === 'missing'}
                                    onClick={() => void checkModel(kind, candidate)}
                                  >
                                    {checkingModel[kind] ? 'Testing…' : 'Test'}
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
                                  <code className="font-mono text-[var(--color-on-surface)]">{model.effective}</code> (
                                  {MODEL_SOURCE_LABELS[model.source]})
                                </p>
                                {check &&
                                  ('error' in check ? (
                                    <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-error)]">
                                      {check.error}{' '}
                                      <ErrorReference correlationId={check.correlationId} />
                                    </p>
                                  ) : (
                                    <p
                                      role="status"
                                      className={`mt-1.5 text-xs font-medium ${
                                        check.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'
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
                        </div>

                        {(routedLlmProviders.length > 0 || claudeCliRouted) && (
                          <div className="py-4 space-y-4">
                            <div>
                              <p className="text-sm font-semibold text-[var(--color-on-surface)]">
                                Routed text provider models
                              </p>
                              <p className="field-helper mt-0.5">
                                Override the model ID for any routed provider below, or configure all providers in AI &amp; Media Services.
                              </p>
                            </div>
                            {claudeCliRouted && (
                              <div>
                                <label htmlFor="overview-model-claude-cli" className="field-label">
                                  Claude Code CLI (local) model
                                </label>
                                <div className="mt-1.5 flex gap-2">
                                  <input
                                    id="overview-model-claude-cli"
                                    list="overview-model-claude-cli-options"
                                    autoComplete="off"
                                    spellCheck={false}
                                    disabled={busy}
                                    className="field-input font-mono text-xs"
                                    value={settings.claudeCliModel.saved}
                                    placeholder={CLAUDE_CLI_MODEL.fallback}
                                    onChange={(event) => updateClaudeCliModelDraft(event.target.value)}
                                  />
                                  <button
                                    type="button"
                                    aria-label="Test Claude Code CLI model"
                                    aria-busy={checkingClaudeCli}
                                    className="btn btn-outline shrink-0"
                                    disabled={checkingClaudeCli}
                                    onClick={() =>
                                      void handleCheckClaudeCliModel(
                                        settings.claudeCliModel.saved.trim() || settings.claudeCliModel.effective,
                                      )
                                    }
                                  >
                                    {checkingClaudeCli ? 'Testing…' : 'Test'}
                                  </button>
                                </div>
                                <datalist id="overview-model-claude-cli-options">
                                  {CLAUDE_CLI_MODEL.suggestions.map((id) => (
                                    <option key={id} value={id} />
                                  ))}
                                </datalist>
                                <p className="field-helper mt-1.5">
                                  In use:{' '}
                                  <code className="font-mono text-[var(--color-on-surface)]">
                                    {settings.claudeCliModel.effective}
                                  </code>{' '}
                                  ({MODEL_SOURCE_LABELS[settings.claudeCliModel.source]}) · Uses local Claude Pro login (no API key)
                                </p>
                                {claudeCliCheck &&
                                  ('error' in claudeCliCheck ? (
                                    <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-error)]">
                                      {claudeCliCheck.error}{' '}
                                      <ErrorReference correlationId={claudeCliCheck.correlationId} />
                                    </p>
                                  ) : (
                                    <p
                                      role="status"
                                      className={`mt-1.5 text-xs font-medium ${
                                        claudeCliCheck.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'
                                      }`}
                                    >
                                      <code className="font-mono">{claudeCliCheck.model}</code>:{' '}
                                      {claudeCliCheck.ok
                                        ? `responded in ${(claudeCliCheck.latencyMs / 1000).toFixed(1)} s.`
                                        : claudeCliCheck.message}
                                    </p>
                                  ))}
                              </div>
                            )}
                            {routedLlmProviders.map((provider) => {
                              const meta = LLM_PROVIDERS[provider];
                              const setting = settings.providerModels[provider];
                              const candidate = setting.saved.trim() || setting.effective;
                              const check = providerModelChecks[provider];
                              const liveOptions = providerCatalogs[provider] ?? [];
                              const datalistOptions = Array.from(new Set([...meta.suggestions, ...liveOptions]));
                              return (
                                <div key={provider}>
                                  <label htmlFor={`overview-model-${provider}`} className="field-label">
                                    {meta.label} model
                                  </label>
                                  <div className="mt-1.5 flex gap-2">
                                    <input
                                      id={`overview-model-${provider}`}
                                      list={`overview-model-${provider}-options`}
                                      autoComplete="off"
                                      spellCheck={false}
                                      disabled={busy}
                                      className="field-input font-mono text-xs"
                                      value={setting.saved}
                                      placeholder={meta.fallback}
                                      onChange={(event) => updateProviderModelDraft(provider, event.target.value)}
                                    />
                                    <button
                                      type="button"
                                      aria-label={`Test ${meta.label} model`}
                                      aria-busy={Boolean(checkingProviderModel[provider])}
                                      className="btn btn-outline shrink-0"
                                      disabled={checkingProviderModel[provider] || settings.credentials[provider] === 'missing'}
                                      onClick={() => void checkLlmProviderModel(provider, candidate)}
                                    >
                                      {checkingProviderModel[provider] ? 'Testing…' : 'Test'}
                                    </button>
                                  </div>
                                  <datalist id={`overview-model-${provider}-options`}>
                                    {datalistOptions.map((id) => (
                                      <option key={id} value={id} />
                                    ))}
                                  </datalist>
                                  <p className="field-helper mt-1.5">
                                    In use:{' '}
                                    <code className="font-mono text-[var(--color-on-surface)]">{setting.effective}</code> (
                                    {MODEL_SOURCE_LABELS[setting.source]})
                                  </p>
                                  {check &&
                                    ('error' in check ? (
                                      <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-error)]">
                                        {check.error} <ErrorReference correlationId={check.correlationId} />
                                      </p>
                                    ) : (
                                      <p
                                        role="status"
                                        className={`mt-1.5 text-xs font-medium ${
                                          check.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'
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
                          </div>
                        )}
                      </div>

                      <button type="submit" disabled={busy} aria-busy={busy} className="btn btn-primary mt-4">
                        Save providers
                      </button>

                      {routingStatus.message && (
                        <div
                          role={routingStatus.error ? 'alert' : 'status'}
                          className={`ember-alert mt-4 ${routingStatus.error ? 'ember-alert-error' : 'ember-alert-success'}`}
                        >
                          {routingStatus.error ? (
                            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                          ) : (
                            <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
                          )}
                          <div>
                            <p className="text-sm">{routingStatus.message}</p>
                            {routingStatus.error && <ErrorReference correlationId={routingStatus.correlationId} className="mt-1" />}
                          </div>
                        </div>
                      )}
                    </form>
                  </div>
                )}

                {/* ── SECTION 2: AI & MEDIA SERVICES ────────────────────────────── */}
                {section === 'ai-media' && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[var(--color-outline-variant)]">
                      <div>
                        <p className="ember-overline text-[var(--color-primary-strong)]">AI & Media Services</p>
                        <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
                          Generation, voice &amp; caption keys
                        </h1>
                        <p className="mt-1 text-sm text-[var(--color-on-surface-variant)] max-w-[68ch]">
                          Configure API keys and model IDs for Google Gemini, Anthropic, OpenAI, OpenRouter, and top Chinese model providers alongside voice, caption, and video engines.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={batchTesting}
                        aria-busy={batchTesting}
                        onClick={() =>
                          void runBatchConnectivityTest(
                            [...AI_MEDIA_SERVICES.map((item) => item.service), 'claude-cli'],
                            'AI & media services',
                          )
                        }
                        className="btn btn-primary shrink-0"
                      >
                        {batchTesting ? <Loader2 className="size-4 animate-spin" /> : <Wifi className="size-4" />}
                        {batchTesting ? 'Testing…' : 'Test all AI services'}
                      </button>
                    </div>

                    {/* Provider Group Filter */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div role="group" aria-label="Filter AI and media providers" className="ember-segmented">
                        {(
                          [
                            { id: 'all', label: `All (${AI_MEDIA_SERVICES.length + 1})` },
                            {
                              id: 'global-llm',
                              label: `Global LLMs (${AI_MEDIA_SERVICES.filter((s) => s.group === 'global-llm').length + 1})`,
                            },
                            {
                              id: 'chinese-llm',
                              label: `Chinese Models (${AI_MEDIA_SERVICES.filter((s) => s.group === 'chinese-llm').length})`,
                            },
                            {
                              id: 'media',
                              label: `Voice & Video (${AI_MEDIA_SERVICES.filter((s) => s.group === 'media').length})`,
                            },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            aria-pressed={aiGroupFilter === tab.id}
                            onClick={() => setAiGroupFilter(tab.id)}
                            className={`ember-segmented-btn ${
                              aiGroupFilter === tab.id ? 'ember-segmented-btn-active' : ''
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                      <p className="text-xs text-[var(--color-on-surface-variant)] ember-data">
                        {aiConfiguredCount} of {AI_MEDIA_SERVICES.length} services configured · + local Claude CLI
                      </p>
                    </div>

                    <div className="space-y-7">
                      {AI_SERVICE_GROUP_META.filter(
                        (group) => aiGroupFilter === 'all' || aiGroupFilter === group.id,
                      ).map((group) => {
                        const groupItems = AI_MEDIA_SERVICES.filter((item) => item.group === group.id);
                        return (
                          <div key={group.id} className="space-y-3.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div>
                                <h2 className="text-sm font-semibold text-[var(--color-on-surface)]">
                                  {group.title}
                                </h2>
                                <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
                                  {group.subtitle}
                                </p>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4 items-start">
                              {group.id === 'global-llm' && (
                                <section className="ember-card p-5 space-y-3.5">
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <h3 className="text-base font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                                          <Terminal className="size-4 text-[var(--color-primary-strong)] shrink-0" />
                                          Claude Code CLI (local)
                                        </h3>
                                        <span className="ember-badge ember-badge-info">Local Pro CLI · No API Key</span>
                                        <ConnectivityPill
                                          result={connectivity['claude-cli']}
                                          testing={Boolean(testingServices['claude-cli'])}
                                        />
                                      </div>
                                      <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                                        Offloads Stage 2 scripts, Stage 3 storyboards, Critic Gate, and Stage 5 publishing packages to your local{' '}
                                        <code className="font-mono">claude -p</code> Pro subscription login on this machine without an Anthropic API key.
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={Boolean(testingServices['claude-cli']) || batchTesting}
                                      aria-busy={Boolean(testingServices['claude-cli'])}
                                      onClick={() => void runSingleConnectivityTest('claude-cli')}
                                      className="btn btn-outline btn-sm shrink-0"
                                    >
                                      {testingServices['claude-cli'] ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                      ) : (
                                        <RefreshCw className="size-3.5" />
                                      )}
                                      Detect CLI
                                    </button>
                                  </div>

                                  {connectivity['claude-cli'] && (
                                    <div
                                      role={connectivity['claude-cli'].ok ? 'status' : 'alert'}
                                      className={`rounded-[10px] px-3 py-2 text-xs font-medium ${
                                        connectivity['claude-cli'].ok
                                          ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                                          : connectivity['claude-cli'].status === 'missing_credentials'
                                            ? 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]'
                                            : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                                      }`}
                                    >
                                      {connectivity['claude-cli'].message}
                                    </div>
                                  )}

                                  <form
                                    onSubmit={(event) => {
                                      event.preventDefault();
                                      void handleSaveClaudeCliModel();
                                    }}
                                    className="rounded-[12px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2.5"
                                  >
                                    <label htmlFor="claude-cli-model" className="field-label text-xs">
                                      Claude Code model alias or ID
                                    </label>
                                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                                      <input
                                        id="claude-cli-model"
                                        list="claude-cli-model-options"
                                        autoComplete="off"
                                        spellCheck={false}
                                        disabled={busy || savingClaudeCli}
                                        value={settings.claudeCliModel.saved}
                                        placeholder={CLAUDE_CLI_MODEL.fallback}
                                        onChange={(event) => updateClaudeCliModelDraft(event.target.value)}
                                        className="field-input font-mono text-xs flex-1 min-w-[200px]"
                                      />
                                      <datalist id="claude-cli-model-options">
                                        {CLAUDE_CLI_MODEL.suggestions.map((id) => (
                                          <option key={id} value={id} />
                                        ))}
                                      </datalist>
                                      <button
                                        type="button"
                                        disabled={checkingClaudeCli}
                                        aria-busy={checkingClaudeCli}
                                        onClick={() =>
                                          void handleCheckClaudeCliModel(
                                            settings.claudeCliModel.saved.trim() || settings.claudeCliModel.effective,
                                          )
                                        }
                                        className="btn btn-outline btn-sm shrink-0"
                                      >
                                        {checkingClaudeCli ? 'Testing…' : 'Test model'}
                                      </button>
                                      <button
                                        type="submit"
                                        disabled={busy || savingClaudeCli}
                                        aria-busy={savingClaudeCli}
                                        className="btn btn-secondary btn-sm shrink-0"
                                      >
                                        {savingClaudeCli ? 'Saving…' : 'Save model'}
                                      </button>
                                    </div>

                                    <p className="field-helper">
                                      In use:{' '}
                                      <code className="font-mono text-[var(--color-on-surface)]">
                                        {settings.claudeCliModel.effective}
                                      </code>{' '}
                                      ({MODEL_SOURCE_LABELS[settings.claudeCliModel.source]}) · Env:{' '}
                                      <code className="font-mono">{CLAUDE_CLI_MODEL.env}</code>
                                    </p>

                                    {claudeCliCheck &&
                                      ('error' in claudeCliCheck ? (
                                        <p role="alert" className="text-xs font-medium text-[var(--color-error)]">
                                          {claudeCliCheck.error}{' '}
                                          <ErrorReference correlationId={claudeCliCheck.correlationId} />
                                        </p>
                                      ) : (
                                        <p
                                          role="status"
                                          className={`text-xs font-medium ${
                                            claudeCliCheck.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'
                                          }`}
                                        >
                                          <code className="font-mono">{claudeCliCheck.model}</code>:{' '}
                                          {claudeCliCheck.ok
                                            ? `responded in ${(claudeCliCheck.latencyMs / 1000).toFixed(1)} s.`
                                            : claudeCliCheck.message}
                                        </p>
                                      ))}
                                  </form>

                                  <p className="text-xs text-[var(--color-on-surface-variant)]">
                                    Strips <code className="font-mono">ANTHROPIC_API_KEY</code> from the CLI child process so Claude Code uses your local Pro login. Automatically blocked if <code className="font-mono">STUDIO_ORIGIN</code> points to a remote host.
                                  </p>
                                </section>
                              )}
                              {groupItems.map((item) => {
                                const probe = connectivity[item.service];
                                const isTesting = Boolean(testingServices[item.service]);
                                const llmId = item.llmProviderId;
                                const llmMeta = llmId ? LLM_PROVIDERS[llmId] : null;
                                const llmSetting = llmId ? settings.providerModels[llmId] : null;
                                const llmCatalog = llmId ? providerCatalogs[llmId] ?? [] : [];
                                const llmCatalogStatus = llmId ? providerCatalogState[llmId] : undefined;
                                const llmCheck = llmId ? providerModelChecks[llmId] : undefined;
                                const hasKey = isConfigured(item, settings);

                                return (
                                  <section key={item.service} className="ember-card p-5 space-y-3.5">
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                                            {item.name}
                                          </h3>
                                          <span className="ember-badge ember-badge-neutral">{item.badgeLabel}</span>
                                          <ConnectivityPill result={probe} testing={isTesting} />
                                        </div>
                                        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">{item.role}</p>
                                      </div>
                                      <button
                                        type="button"
                                        disabled={isTesting || batchTesting}
                                        aria-busy={isTesting}
                                        onClick={() => void runSingleConnectivityTest(item.service)}
                                        className="btn btn-outline btn-sm shrink-0"
                                      >
                                        {isTesting ? (
                                          <Loader2 className="size-3.5 animate-spin" />
                                        ) : (
                                          <RefreshCw className="size-3.5" />
                                        )}
                                        Test connection
                                      </button>
                                    </div>

                                    {probe && (
                                      <div
                                        role={probe.ok ? 'status' : 'alert'}
                                        className={`rounded-[10px] px-3 py-2 text-xs font-medium ${
                                          probe.ok
                                            ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                                            : probe.status === 'missing_credentials' || probe.status === 'no_quota' || probe.status === 'rate_limited'
                                              ? 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]'
                                              : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                                        }`}
                                      >
                                        {probe.message}
                                      </div>
                                    )}

                                    {item.credentialId ? (
                                      <AdminCredentialRow
                                        credentialId={item.credentialId}
                                        state={settings.credentials[item.credentialId]}
                                        busy={busy}
                                        onSave={handleSaveCredential}
                                        onReveal={handleRevealCredential}
                                        {...revealProps(item.credentialId)}
                                      />
                                    ) : (
                                      <p className="text-sm text-[var(--color-on-surface-variant)]">{item.setup}</p>
                                    )}

                                    {llmId && llmMeta && llmSetting && (
                                      <form
                                        onSubmit={(event) => {
                                          event.preventDefault();
                                          void handleSaveProviderModel(llmId);
                                        }}
                                        className="rounded-[12px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2.5"
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <label htmlFor={`provider-model-${llmId}`} className="field-label text-xs">
                                            Model ID
                                          </label>
                                          <button
                                            type="button"
                                            className="btn btn-outline btn-sm"
                                            disabled={Boolean(llmCatalogStatus?.loading) || !hasKey}
                                            aria-busy={Boolean(llmCatalogStatus?.loading)}
                                            onClick={() => void loadProviderModels(llmId)}
                                          >
                                            {llmCatalogStatus?.loading ? 'Loading models…' : 'Load available models'}
                                          </button>
                                        </div>

                                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                                          <input
                                            id={`provider-model-${llmId}`}
                                            list={`provider-model-${llmId}-options`}
                                            autoComplete="off"
                                            spellCheck={false}
                                            disabled={busy || Boolean(savingProviderModel[llmId])}
                                            value={llmSetting.saved}
                                            placeholder={llmMeta.fallback}
                                            onChange={(event) => updateProviderModelDraft(llmId, event.target.value)}
                                            className="field-input font-mono text-xs flex-1 min-w-[200px]"
                                          />
                                          <datalist id={`provider-model-${llmId}-options`}>
                                            {Array.from(new Set([...llmMeta.suggestions, ...llmCatalog])).map((id) => (
                                              <option key={id} value={id} />
                                            ))}
                                          </datalist>
                                          <button
                                            type="button"
                                            disabled={Boolean(checkingProviderModel[llmId]) || !hasKey}
                                            aria-busy={Boolean(checkingProviderModel[llmId])}
                                            onClick={() =>
                                              void checkLlmProviderModel(
                                                llmId,
                                                llmSetting.saved.trim() || llmSetting.effective,
                                              )
                                            }
                                            className="btn btn-outline btn-sm shrink-0"
                                          >
                                            {checkingProviderModel[llmId] ? 'Testing…' : 'Test model'}
                                          </button>
                                          <button
                                            type="submit"
                                            disabled={busy || Boolean(savingProviderModel[llmId])}
                                            aria-busy={Boolean(savingProviderModel[llmId])}
                                            className="btn btn-secondary btn-sm shrink-0"
                                          >
                                            {savingProviderModel[llmId] ? 'Saving…' : 'Save model'}
                                          </button>
                                        </div>

                                        <p className="field-helper">
                                          In use:{' '}
                                          <code className="font-mono text-[var(--color-on-surface)]">
                                            {llmSetting.effective}
                                          </code>{' '}
                                          ({MODEL_SOURCE_LABELS[llmSetting.source]}) · Env:{' '}
                                          <code className="font-mono">{llmMeta.env}</code>
                                        </p>

                                        {llmCatalogStatus?.message && (
                                          <div
                                            role={llmCatalogStatus.error ? 'alert' : 'status'}
                                            className={`ember-alert py-2.5 text-xs ${
                                              llmCatalogStatus.error ? 'ember-alert-error' : 'ember-alert-info'
                                            }`}
                                          >
                                            <div>
                                              <p>{llmCatalogStatus.message}</p>
                                              {llmCatalogStatus.error && (
                                                <ErrorReference
                                                  correlationId={llmCatalogStatus.correlationId}
                                                  className="mt-1"
                                                />
                                              )}
                                            </div>
                                          </div>
                                        )}

                                        {llmCheck &&
                                          ('error' in llmCheck ? (
                                            <p role="alert" className="text-xs font-medium text-[var(--color-error)]">
                                              {llmCheck.error} <ErrorReference correlationId={llmCheck.correlationId} />
                                            </p>
                                          ) : (
                                            <p
                                              role="status"
                                              className={`text-xs font-medium ${
                                                llmCheck.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'
                                              }`}
                                            >
                                              <code className="font-mono">{llmCheck.model}</code>:{' '}
                                              {llmCheck.ok
                                                ? `responded in ${(llmCheck.latencyMs / 1000).toFixed(1)} s.`
                                                : llmCheck.message}
                                            </p>
                                          ))}
                                      </form>
                                    )}

                                    <p className="text-xs text-[var(--color-on-surface-variant)]">{item.endpointNote}</p>
                                  </section>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ── SECTION 3: PUBLISHING PLATFORMS ───────────────────────────── */}
                {section === 'publishing' && publishingDraft && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[var(--color-outline-variant)]">
                      <div>
                        <p className="ember-overline text-[var(--color-primary-strong)]">Publishing Platforms</p>
                        <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
                          One-click official social accounts
                        </h1>
                        <p className="mt-1 text-sm text-[var(--color-on-surface-variant)] max-w-[68ch]">
                          Configure official API credentials for YouTube Shorts, TikTok, Instagram Reels, and Facebook Reels (or switch to Zernio in Studio &amp; Automation). Once verified, upload to any or all connected platforms in one click from Stage 5 or the Video Catalogue.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={batchTesting}
                        aria-busy={batchTesting}
                        onClick={() =>
                          void runBatchConnectivityTest(
                            ['youtube', 'tiktok', 'instagram', 'facebook'],
                            'publishing platforms',
                          )
                        }
                        className="btn btn-primary shrink-0"
                      >
                        {batchTesting ? <Loader2 className="size-4 animate-spin" /> : <Wifi className="size-4" />}
                        {batchTesting ? 'Testing…' : 'Test all platforms'}
                      </button>
                    </div>

                    {publishingStatus.message && (
                      <div
                        role={publishingStatus.error ? 'alert' : 'status'}
                        className={`ember-alert ${publishingStatus.error ? 'ember-alert-error' : 'ember-alert-success'}`}
                      >
                        {publishingStatus.error ? (
                          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                        ) : (
                          <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <p className="text-sm">{publishingStatus.message}</p>
                          {publishingStatus.error && <ErrorReference correlationId={publishingStatus.correlationId} className="mt-1" />}
                        </div>
                      </div>
                    )}

                    <div role="note" className="ember-alert ember-alert-info">
                      <Send className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <p className="text-sm">
                          {publishingDraft.transport === 'zernio'
                            ? 'Publishing goes through each user\'s own Zernio account, so the platform credentials below are not used. Readiness here is your own.'
                            : 'Publishing uses the platform credentials below. Zernio is an alternative transport.'}
                        </p>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => setSection('studio')}>
                          Zernio settings
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 2xl:grid-cols-2 gap-5 items-start">
                      {PUBLISHING_PLATFORMS.map((platform) => {
                        const ready = settings.platformReadiness[platform.id];
                        const probe = connectivity[platform.id];
                        const isTesting = Boolean(testingServices[platform.id]);

                        return (
                          <section key={platform.id} className="ember-card p-5 space-y-4">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
                                    {platform.name}
                                  </h2>
                                  <span
                                    className={`ember-badge ${ready ? 'ember-badge-success' : 'ember-badge-neutral'}`}
                                  >
                                    {ready ? 'Ready for 1-click upload' : 'Setup incomplete'}
                                  </span>
                                  <ConnectivityPill result={probe} testing={isTesting} />
                                </div>
                                <p className="mt-1 text-xs font-medium text-[var(--color-primary-strong)]">
                                  {platform.apiLabel}
                                </p>
                                <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
                                  {platform.setupHint}
                                </p>
                              </div>

                              <button
                                type="button"
                                disabled={isTesting || batchTesting}
                                aria-busy={isTesting}
                                onClick={() => void runSingleConnectivityTest(platform.id)}
                                className="btn btn-outline btn-sm shrink-0"
                              >
                                {isTesting ? (
                                  <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                  <RefreshCw className="size-3.5" />
                                )}
                                Test connection
                              </button>
                            </div>

                            {probe && (
                              <div
                                role={probe.ok ? 'status' : 'alert'}
                                className={`rounded-[10px] px-3 py-2 text-xs font-medium ${
                                  probe.ok
                                    ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                                    : probe.status === 'missing_credentials' || probe.status === 'rate_limited'
                                      ? 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]'
                                      : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                                }`}
                              >
                                {probe.message}
                              </div>
                            )}

                            {/* Non-secret Account IDs & Default Upload Modes */}
                            <form
                              onSubmit={handleSavePublishingConfig}
                              className="rounded-[12px] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-3.5 flex flex-wrap items-end gap-3"
                            >
                              {platform.id === 'youtube' && (
                                <div className="flex-1 min-w-[220px]">
                                  <label htmlFor="yt-default-privacy" className="field-label text-xs">
                                    Default YouTube upload visibility
                                  </label>
                                  <select
                                    id="yt-default-privacy"
                                    value={publishingDraft.youtubeDefaultPrivacy}
                                    onChange={(e) =>
                                      setPublishingDraft({
                                        ...publishingDraft,
                                        youtubeDefaultPrivacy: e.target.value as 'unlisted' | 'private',
                                      })
                                    }
                                    className="field-select mt-1 text-xs"
                                  >
                                    <option value="unlisted">Unlisted — copyright &amp; Content ID gate (Recommended)</option>
                                    <option value="private">Private — internal studio review only</option>
                                  </select>
                                </div>
                              )}

                              {platform.id === 'tiktok' && (
                                <div className="flex-1 min-w-[220px]">
                                  <label htmlFor="tt-default-mode" className="field-label text-xs">
                                    Default TikTok posting mode
                                  </label>
                                  <select
                                    id="tt-default-mode"
                                    value={publishingDraft.tiktokDefaultMode}
                                    onChange={(e) =>
                                      setPublishingDraft({
                                        ...publishingDraft,
                                        tiktokDefaultMode: e.target.value as PublishingAccountConfig['tiktokDefaultMode'],
                                      })
                                    }
                                    className="field-select mt-1 text-xs"
                                  >
                                    <option value="inbox_draft">Inbox Draft (Recommended — works before TikTok app audit)</option>
                                    <option value="direct_private">Direct Post — Private (SELF_ONLY)</option>
                                    <option value="direct_public">Direct Post — Public (requires audited TikTok app)</option>
                                  </select>
                                </div>
                              )}

                              {platform.id === 'instagram' && (
                                <>
                                  <div className="flex-1 min-w-[200px]">
                                    <label htmlFor="ig-user-id" className="field-label text-xs">
                                      Instagram Professional Account ID (numeric)
                                    </label>
                                    <input
                                      id="ig-user-id"
                                      type="text"
                                      inputMode="numeric"
                                      spellCheck={false}
                                      value={publishingDraft.instagramUserId}
                                      onChange={(e) =>
                                        setPublishingDraft({ ...publishingDraft, instagramUserId: e.target.value })
                                      }
                                      placeholder="e.g. 17841400008460056"
                                      className="field-input mt-1 font-mono text-xs"
                                    />
                                  </div>
                                  <div className="w-32">
                                    <label htmlFor="ig-graph-ver" className="field-label text-xs">
                                      Graph API
                                    </label>
                                    <input
                                      id="ig-graph-ver"
                                      type="text"
                                      spellCheck={false}
                                      value={publishingDraft.metaGraphVersion}
                                      onChange={(e) =>
                                        setPublishingDraft({ ...publishingDraft, metaGraphVersion: e.target.value })
                                      }
                                      placeholder="v21.0"
                                      className="field-input mt-1 font-mono text-xs"
                                    />
                                  </div>
                                </>
                              )}

                              {platform.id === 'facebook' && (
                                <>
                                  <div className="flex-1 min-w-[200px]">
                                    <label htmlFor="fb-page-id" className="field-label text-xs">
                                      Facebook Page ID (numeric)
                                    </label>
                                    <input
                                      id="fb-page-id"
                                      type="text"
                                      inputMode="numeric"
                                      spellCheck={false}
                                      value={publishingDraft.facebookPageId}
                                      onChange={(e) =>
                                        setPublishingDraft({ ...publishingDraft, facebookPageId: e.target.value })
                                      }
                                      placeholder="e.g. 104291837462519"
                                      className="field-input mt-1 font-mono text-xs"
                                    />
                                  </div>
                                  <div className="w-32">
                                    <label htmlFor="fb-graph-ver" className="field-label text-xs">
                                      Graph API
                                    </label>
                                    <input
                                      id="fb-graph-ver"
                                      type="text"
                                      spellCheck={false}
                                      value={publishingDraft.metaGraphVersion}
                                      onChange={(e) =>
                                        setPublishingDraft({ ...publishingDraft, metaGraphVersion: e.target.value })
                                      }
                                      placeholder="v21.0"
                                      className="field-input mt-1 font-mono text-xs"
                                    />
                                  </div>
                                </>
                              )}

                              <button type="submit" disabled={busy} className="btn btn-secondary btn-sm shrink-0">
                                Save account settings
                              </button>
                            </form>

                            {/* Encrypted OAuth / API Credentials */}
                            <div className="space-y-2.5">
                              {platform.credentials.map((credId) => (
                                <AdminCredentialRow
                                  key={credId}
                                  credentialId={credId}
                                  state={settings.credentials[credId]}
                                  busy={busy}
                                  onSave={handleSaveCredential}
                                  onReveal={handleRevealCredential}
                                  {...revealProps(credId)}
                                />
                              ))}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ── SECTION 3B: CALENDAR & SCHEDULING ─────────────────────────── */}
                {section === 'calendar' && (
                  <AdminCalendarSection
                    settings={settings}
                    busy={busy}
                    connectivity={connectivity}
                    testingServices={testingServices}
                    onSaveCredential={handleSaveCredential}
                    onRevealCredential={handleRevealCredential}
                    revealProps={revealProps}
                    onRunConnectivity={runSingleConnectivityTest}
                    onRunBatchConnectivity={runBatchConnectivityTest}
                    onSettingsSaved={applySettings}
                  />
                )}

                {/* ── SECTION 4: STUDIO & AUTOMATION ────────────────────────────── */}
                {section === 'studio' && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[var(--color-outline-variant)]">
                      <div>
                        <p className="ember-overline text-[var(--color-primary-strong)]">Studio &amp; Automation</p>
                        <h1 className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
                          MCP access, Zernio &amp; local media engine
                        </h1>
                        <p className="mt-1 text-sm text-[var(--color-on-surface-variant)] max-w-[68ch]">
                          MCP agents connect with personal tokens that each person creates in Account settings. This section holds the legacy shared MCP token, the choice between direct and Zernio publishing, and the local FFmpeg/FFprobe media binaries.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(testingServices.mcp)}
                        aria-busy={Boolean(testingServices.mcp)}
                        onClick={() => void runSingleConnectivityTest('mcp')}
                        className="btn btn-primary shrink-0"
                      >
                        {testingServices.mcp ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
                        Verify status
                      </button>
                    </div>

                    <section className="ember-card p-5 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h2 className="text-base font-semibold text-[var(--color-on-surface)]">
                              MCP Server Access Token
                            </h2>
                            <ConnectivityPill result={connectivity.mcp} testing={testingServices.mcp} />
                            {mcpConfigured && <span className="ember-badge ember-badge-warning">Deprecated</span>}
                          </div>
                          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                            Protects <code className="font-mono">/api/mcp</code> Streamable HTTP JSON-RPC calls with a constant-time Bearer token check.
                          </p>
                        </div>
                      </div>

                      {mcpConfigured && (
                        <div role="status" className="ember-alert ember-alert-warning">
                          <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
                          <p className="text-sm font-semibold">
                            The shared MCP token is deprecated. Move each person to a personal token, then remove this one.
                          </p>
                        </div>
                      )}

                      {connectivity.mcp && (
                        <div
                          role={connectivity.mcp.ok ? 'status' : 'alert'}
                          className={`rounded-[10px] px-3 py-2 text-xs font-medium ${
                            connectivity.mcp.ok
                              ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                              : 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]'
                          }`}
                        >
                          {connectivity.mcp.message}
                        </div>
                      )}

                      <AdminCredentialRow
                        credentialId="mcp"
                        state={settings.credentials.mcp}
                        busy={busy}
                        onSave={handleSaveCredential}
                        onReveal={handleRevealCredential}
                        {...revealProps('mcp')}
                      />
                    </section>

                    {publishingDraft && (
                    <AdminZernioTransportCard
                      draft={publishingDraft}
                      onDraftChange={setPublishingDraft}
                      onSave={handleSavePublishingConfig}
                      busy={busy}
                      status={publishingStatus}
                    />
                    )}

                    <section className="ember-card p-5">
                      <div className="flex items-center justify-between gap-3">
                        <h2 className="text-base font-semibold text-[var(--color-on-surface)] flex items-center gap-2">
                          <Server className="size-4 text-[var(--color-primary-strong)]" />
                          Local Runtime &amp; Media Engine
                        </h2>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => void loadInitialData()}
                        >
                          <RefreshCw className="size-3.5" />
                          Refresh health
                        </button>
                      </div>

                      {health ? (
                        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="rounded-[10px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5">
                            <p className="ember-overline text-[var(--color-on-surface-variant)]">FFmpeg</p>
                            <p className="mt-1.5 text-sm font-semibold text-[var(--color-on-surface)]">
                              {health.ffmpegAvailable ? 'Available' : 'Missing'}
                            </p>
                            {health.ffmpegVersion && (
                              <p className="mt-1 font-mono text-[11px] text-[var(--color-on-surface-variant)] truncate">
                                {health.ffmpegVersion}
                              </p>
                            )}
                          </div>
                          <div className="rounded-[10px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5">
                            <p className="ember-overline text-[var(--color-on-surface-variant)]">FFprobe QA</p>
                            <p className="mt-1.5 text-sm font-semibold text-[var(--color-on-surface)]">
                              {health.ffprobeAvailable ? 'Available' : 'Missing'}
                            </p>
                            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                              Validates 1080×1920, FPS, loudness &amp; duration
                            </p>
                          </div>
                          <div className="rounded-[10px] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5">
                            <p className="ember-overline text-[var(--color-on-surface-variant)]">MCP Endpoint</p>
                            <p className="mt-1.5 font-mono text-sm font-semibold text-[var(--color-on-surface)]">
                              {health.mcpEndpoint || '/api/mcp'}
                            </p>
                            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                              Per-user token auth active
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="mt-3 text-xs text-[var(--color-on-surface-variant)]">
                          Runtime health snapshot is currently unavailable.
                        </p>
                      )}
                    </section>
                  </div>
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
