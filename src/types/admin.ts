import type { VideoProviderReadiness } from '../utils/wholeVideo';
import type { CalendarProviderReadiness, SchedulingConfig } from './calendar';

export type CredentialCategory = 'ai-media' | 'publishing' | 'calendar' | 'studio';

export const CREDENTIALS = {
  // ── AI & Media Providers (Global LLMs & Routers) ─────
  gemini: { label: 'Google Gemini', env: 'GEMINI_API_KEY', category: 'ai-media' },
  anthropic: { label: 'Anthropic (Claude)', env: 'ANTHROPIC_API_KEY', category: 'ai-media' },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY', category: 'ai-media' },
  openrouter: { label: 'OpenRouter', env: 'OPENROUTER_API_KEY', category: 'ai-media' },
  // ── AI & Media Providers (Top Chinese Model APIs) ────
  deepseek: { label: 'DeepSeek', env: 'DEEPSEEK_API_KEY', category: 'ai-media' },
  qwen: { label: 'Alibaba Qwen (DashScope)', env: 'DASHSCOPE_API_KEY', category: 'ai-media' },
  moonshot: { label: 'Moonshot AI (Kimi)', env: 'MOONSHOT_API_KEY', category: 'ai-media' },
  zhipu: { label: 'Zhipu AI / Z.AI (GLM)', env: 'ZHIPU_API_KEY', category: 'ai-media' },
  minimax: { label: 'MiniMax', env: 'MINIMAX_API_KEY', category: 'ai-media' },
  // ── AI & Media Providers (Voice, Captions & Video) ───
  elevenlabs: { label: 'ElevenLabs', env: 'ELEVENLABS_API_KEY', category: 'ai-media' },
  deepgram: { label: 'Deepgram', env: 'DEEPGRAM_API_KEY', category: 'ai-media' },
  runway: { label: 'Runway', env: 'RUNWAYML_API_SECRET', category: 'ai-media' },
  higgsfield: { label: 'Higgsfield (key ID:secret)', env: 'HIGGSFIELD_API_KEY', category: 'ai-media' },
  fal: { label: 'fal.ai', env: 'FAL_KEY', category: 'ai-media' },
  // ── Publishing Platforms (OAuth 2.0 / Graph API) ─────
  youtubeClientId: { label: 'YouTube OAuth Client ID', env: 'YOUTUBE_CLIENT_ID', category: 'publishing' },
  youtubeClientSecret: { label: 'YouTube OAuth Client Secret', env: 'YOUTUBE_CLIENT_SECRET', category: 'publishing' },
  youtubeRefreshToken: { label: 'YouTube OAuth Refresh Token', env: 'YOUTUBE_REFRESH_TOKEN', category: 'publishing' },
  tiktokClientKey: { label: 'TikTok Client Key', env: 'TIKTOK_CLIENT_KEY', category: 'publishing' },
  tiktokClientSecret: { label: 'TikTok Client Secret', env: 'TIKTOK_CLIENT_SECRET', category: 'publishing' },
  tiktokAccessToken: { label: 'TikTok Access Token', env: 'TIKTOK_ACCESS_TOKEN', category: 'publishing' },
  tiktokRefreshToken: { label: 'TikTok Refresh Token', env: 'TIKTOK_REFRESH_TOKEN', category: 'publishing' },
  instagramAccessToken: { label: 'Instagram Graph Access Token', env: 'IG_ACCESS_TOKEN', category: 'publishing' },
  facebookPageAccessToken: { label: 'Facebook Page Access Token', env: 'FB_PAGE_ACCESS_TOKEN', category: 'publishing' },
  // ── External Calendar OAuth Apps ─────────────────────
  googleCalendarClientId: { label: 'Google Calendar OAuth Client ID', env: 'GOOGLE_CALENDAR_CLIENT_ID', category: 'calendar' },
  googleCalendarClientSecret: { label: 'Google Calendar OAuth Client Secret', env: 'GOOGLE_CALENDAR_CLIENT_SECRET', category: 'calendar' },
  outlookClientId: { label: 'Microsoft Outlook Application (Client) ID', env: 'OUTLOOK_CLIENT_ID', category: 'calendar' },
  outlookClientSecret: { label: 'Microsoft Outlook Client Secret', env: 'OUTLOOK_CLIENT_SECRET', category: 'calendar' },
  // ── Studio & Automation ──────────────────────────────
  mcp: { label: 'MCP access token', env: 'MCP_API_TOKEN', category: 'studio' },
} as const satisfies Record<string, { label: string; env: string; category: CredentialCategory }>;

export type CredentialId = keyof typeof CREDENTIALS;

export type LlmProviderId =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'deepseek'
  | 'qwen'
  | 'moonshot'
  | 'zhipu'
  | 'minimax';

export type TextProviderId = 'gemini' | 'claude-cli' | LlmProviderId;

export type ServiceCheckId =
  | 'gemini'
  | 'claude-cli'
  | LlmProviderId
  | 'elevenlabs'
  | 'deepgram'
  | 'runway'
  | 'higgsfield'
  | 'fal'
  | 'openart'
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'google-calendar'
  | 'outlook-calendar'
  | 'mcp';

export type PublishPlatformId = 'youtube' | 'tiktok' | 'instagram' | 'facebook';

export type PublishTransport = 'direct' | 'zernio';

export interface PublishingAccountConfig {
  transport: PublishTransport;
  youtubeDefaultPrivacy: 'unlisted' | 'private';
  tiktokDefaultMode: 'inbox_draft' | 'direct_private' | 'direct_public';
  instagramUserId: string;
  facebookPageId: string;
  metaGraphVersion: string;
}

export interface ServiceConnectivityResult {
  service: ServiceCheckId;
  ok: boolean;
  status:
    | 'connected'
    | 'missing_credentials'
    | 'auth_failed'
    | 'no_quota'
    | 'rate_limited'
    | 'unreachable'
    | 'error';
  latencyMs: number;
  accountLabel?: string;
  message: string;
  checkedAt: string;
}

export const PROVIDERS = {
  studio: { label: 'MustangMation', key: null },
  gemini: { label: 'Google Gemini', key: 'gemini' },
  'claude-cli': { label: 'Claude Code CLI (local)', key: null },
  anthropic: { label: 'Anthropic (Claude)', key: 'anthropic' },
  openai: { label: 'OpenAI', key: 'openai' },
  openrouter: { label: 'OpenRouter', key: 'openrouter' },
  deepseek: { label: 'DeepSeek', key: 'deepseek' },
  qwen: { label: 'Alibaba Qwen (DashScope)', key: 'qwen' },
  moonshot: { label: 'Moonshot AI (Kimi)', key: 'moonshot' },
  zhipu: { label: 'Zhipu AI / Z.AI (GLM)', key: 'zhipu' },
  minimax: { label: 'MiniMax', key: 'minimax' },
  elevenlabs: { label: 'ElevenLabs', key: 'elevenlabs' },
  deepgram: { label: 'Deepgram', key: 'deepgram' },
  'one-pass': { label: 'Automatic (first connected provider)', key: null },
  'one-pass-runway': { label: 'Runway', key: 'runway' },
  'one-pass-higgsfield': { label: 'Higgsfield', key: 'higgsfield' },
  'one-pass-fal': { label: 'fal.ai', key: 'fal' },
  'one-pass-omni': { label: 'Google Omni', key: 'gemini' },
  'one-pass-openart': { label: 'OpenArt', key: null },
} as const satisfies Record<string, { label: string; key: CredentialId | null }>;

export const TEXT_PROVIDER_CHOICES = [
  'gemini',
  'claude-cli',
  'anthropic',
  'openai',
  'openrouter',
  'deepseek',
  'qwen',
  'moonshot',
  'zhipu',
  'minimax',
] as const;

export const ROUTES = {
  parser: {
    label: 'Topic & template parser',
    detail: 'Extracts pillars, topics, and learning pearls from uploaded files',
    choices: TEXT_PROVIDER_CHOICES,
  },
  script: {
    label: 'Research & script',
    detail: 'Script, hooks, and research draft',
    choices: TEXT_PROVIDER_CHOICES,
  },
  storyboard: {
    label: 'Animation direction',
    detail: 'Storyboard and critic review',
    choices: TEXT_PROVIDER_CHOICES,
  },
  sceneClips: {
    label: 'Video generation',
    detail: 'The provider Stage 3 starts with; an editor can still pick another model there',
    choices: ['one-pass', 'one-pass-runway', 'one-pass-higgsfield', 'one-pass-fal', 'one-pass-omni', 'one-pass-openart'],
  },
  voiceover: {
    label: 'Voiceover',
    detail: 'Narration for Stage 4',
    choices: ['studio', 'gemini', 'elevenlabs'],
  },
  captions: {
    label: 'Captions',
    detail: 'Storyboard timing or transcription from narration in the MP4',
    choices: ['studio', 'deepgram', 'elevenlabs'],
  },
  publishing: {
    label: 'Metadata & feedback',
    detail: 'Platform copy and telemetry analysis',
    choices: TEXT_PROVIDER_CHOICES,
  },
} as const;

export type ProductionRoute = keyof typeof ROUTES;
export type ProductionRouting = { [R in ProductionRoute]: (typeof ROUTES)[R]['choices'][number] };

export const GEMINI_MODELS = {
  text: { label: 'Text model', detail: 'Parser, script, storyboard, critic, metadata and feedback', env: 'GEMINI_TEXT_MODEL', fallback: 'gemini-4-carbon' },
  tts: { label: 'Voice model', detail: 'Gemini voiceover narration', env: 'GEMINI_TTS_MODEL', fallback: 'gemini-3.8-flash-lite-tts' },
} as const;

export type GeminiModelKind = keyof typeof GEMINI_MODELS;
export type GeminiModelSource = 'saved' | 'environment' | 'default';
/** Model IDs are passed to the provider as path segments; keep them to a conservative character set. */
export const GEMINI_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,79}$/;

/**
 * Conservative validation for API-based LLM model IDs across Anthropic, OpenAI, OpenRouter,
 * and Chinese providers (supports vendor prefixes like `anthropic/claude-sonnet-5-5`,
 * `:free` tags on OpenRouter, and uppercase names like `MiniMax-M4`, while blocking traversal).
 */
export const LLM_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,127}$/;

export function isValidLlmModelId(value: string): boolean {
  return LLM_MODEL_ID_RE.test(value) && !value.includes('..') && !value.includes('//');
}

export type LlmProviderGroup = 'global' | 'chinese';

export const LLM_PROVIDERS = {
  anthropic: {
    label: 'Anthropic (Claude)',
    group: 'global',
    env: 'ANTHROPIC_MODEL',
    fallback: 'claude-sonnet-5-5',
    suggestions: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
    role: 'Claude Messages API for high-craft scripts, storyboards, critic reviews, and publishing copy.',
    endpointNote: 'Verifies credentials & models via api.anthropic.com/v1/models and generates via /v1/messages.',
  },
  openai: {
    label: 'OpenAI',
    group: 'global',
    env: 'OPENAI_MODEL',
    fallback: 'gpt-6.2-sol',
    suggestions: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna', 'gpt-4.1-mini'],
    role: 'OpenAI Chat Completions API for Stage 2 scripts, Stage 3 storyboards, and Stage 5 metadata & feedback.',
    endpointNote: 'Verifies API key and visible models via api.openai.com/v1/models.',
  },
  openrouter: {
    label: 'OpenRouter',
    group: 'global',
    env: 'OPENROUTER_MODEL',
    fallback: 'anthropic/claude-sonnet-5-5',
    suggestions: [
      'anthropic/claude-sonnet-5-5',
      'openai/gpt-6.2-sol',
      'deepseek/deepseek-chat',
      'qwen/qwen-plus',
      'moonshotai/kimi-k2.5',
      'z-ai/glm-4.7',
      'minimax/minimax-m4',
    ],
    role: 'Unified multi-provider gateway routing 300+ frontier and open-weight models through one API key.',
    endpointNote: 'Verifies key status & remaining credits via openrouter.ai/api/v1/key and lists models via /api/v1/models.',
  },
  deepseek: {
    label: 'DeepSeek',
    group: 'chinese',
    env: 'DEEPSEEK_MODEL',
    fallback: 'deepseek-chat',
    suggestions: ['deepseek-chat', 'deepseek-reasoner'],
    role: 'DeepSeek V3 / R1 / V4 family — fast, cost-efficient script writing and analytical reasoning.',
    endpointNote: 'Uses OpenAI-compatible API at api.deepseek.com/v1 (verifies access via /v1/models).',
  },
  qwen: {
    label: 'Alibaba Qwen (DashScope)',
    group: 'chinese',
    env: 'QWEN_MODEL',
    fallback: 'qwen-plus',
    suggestions: ['qwen-plus', 'qwen-max', 'qwen3.8-max', 'qwen3.7-plus', 'qwen-turbo'],
    role: 'Alibaba Cloud Model Studio international endpoint for Qwen-Max, Qwen-Plus, and Qwen3 models.',
    endpointNote: 'Uses international DashScope OpenAI-compatible API at dashscope-intl.aliyuncs.com/compatible-mode/v1.',
  },
  moonshot: {
    label: 'Moonshot AI (Kimi)',
    group: 'chinese',
    env: 'MOONSHOT_MODEL',
    fallback: 'kimi-k2.5',
    suggestions: ['kimi-k2.5', 'kimi-k2.6', 'kimi-k3'],
    role: 'Moonshot AI international platform for long-context Kimi K2 / K3 script and storyboard generation.',
    endpointNote: 'Uses OpenAI-compatible API at api.moonshot.ai/v1 (verifies access via /v1/models).',
  },
  zhipu: {
    label: 'Zhipu AI / Z.AI (GLM)',
    group: 'chinese',
    env: 'ZHIPU_MODEL',
    fallback: 'glm-4.7',
    suggestions: ['glm-4.7', 'glm-4.5', 'glm-4.5-air'],
    role: 'Z.AI international API for Zhipu GLM flagship text and reasoning models.',
    endpointNote: 'Uses OpenAI-compatible API at api.z.ai/api/paas/v4 (verifies access via /models).',
  },
  minimax: {
    label: 'MiniMax',
    group: 'chinese',
    env: 'MINIMAX_MODEL',
    fallback: 'MiniMax-M4',
    suggestions: ['MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash', 'MiniMax-M3'],
    role: 'MiniMax international platform for M3 / M4 series high-throughput text generation.',
    endpointNote: 'Uses OpenAI-compatible API at api.minimax.io/v1 (verifies access via /v1/models).',
  },
} as const satisfies Record<
  LlmProviderId,
  {
    label: string;
    group: LlmProviderGroup;
    env: string;
    fallback: string;
    suggestions: readonly string[];
    role: string;
    endpointNote: string;
  }
>;

export const LLM_PROVIDER_IDS = Object.keys(LLM_PROVIDERS) as LlmProviderId[];

export function isLlmProviderId(value: string): value is LlmProviderId {
  return Object.hasOwn(LLM_PROVIDERS, value);
}

export interface GeminiModelSetting {
  /** Value saved in Admin; empty when none is saved. */
  saved: string;
  /** Model the server will call, after applying saved → environment → default precedence. */
  effective: string;
  source: GeminiModelSource;
}

export type ProviderModelSetting = GeminiModelSetting;

export interface GeminiModelCheck {
  model: string;
  ok: boolean;
  latencyMs: number;
  message: string;
}

export type ProviderModelCheck = GeminiModelCheck;

export const CLAUDE_CLI_MODEL = {
  label: 'Claude Code CLI model',
  detail: 'Alias (sonnet, opus, haiku) or full Claude model ID passed to local `claude -p`',
  env: 'CLAUDE_CLI_MODEL',
  fallback: 'sonnet',
  suggestions: ['sonnet', 'opus', 'haiku', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'] as const,
} as const;

export interface AdminSettings {
  routing: ProductionRouting;
  elevenLabsVoiceId: string;
  geminiModels: Record<GeminiModelKind, GeminiModelSetting>;
  providerModels: Record<LlmProviderId, ProviderModelSetting>;
  claudeCliModel: ProviderModelSetting;
  publishing: PublishingAccountConfig;
  scheduling: SchedulingConfig;
  credentials: Record<CredentialId, 'saved' | 'environment' | 'missing'>;
  platformReadiness: Record<PublishPlatformId, boolean>;
  /** Which providers the whole-video mode can use. */
  videoProviders: VideoProviderReadiness;
  calendarProviderReadiness: CalendarProviderReadiness;
}
