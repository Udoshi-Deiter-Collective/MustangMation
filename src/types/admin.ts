export type CredentialCategory = 'ai-media' | 'publishing' | 'studio';

export const CREDENTIALS = {
  // ── AI & Media Providers ─────────────────────────────
  gemini: { label: 'Google Gemini', env: 'GEMINI_API_KEY', category: 'ai-media' },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY', category: 'ai-media' },
  elevenlabs: { label: 'ElevenLabs', env: 'ELEVENLABS_API_KEY', category: 'ai-media' },
  deepgram: { label: 'Deepgram', env: 'DEEPGRAM_API_KEY', category: 'ai-media' },
  runway: { label: 'Runway', env: 'RUNWAYML_API_SECRET', category: 'ai-media' },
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
  // ── Studio & Automation ──────────────────────────────
  mcp: { label: 'MCP access token', env: 'MCP_API_TOKEN', category: 'studio' },
} as const satisfies Record<string, { label: string; env: string; category: CredentialCategory }>;

export type CredentialId = keyof typeof CREDENTIALS;

export type ServiceCheckId =
  | 'gemini'
  | 'openai'
  | 'elevenlabs'
  | 'deepgram'
  | 'runway'
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'mcp';

export type PublishPlatformId = 'youtube' | 'tiktok' | 'instagram' | 'facebook';

export interface PublishingAccountConfig {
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
  studio: { label: 'Mustangmation', key: null },
  gemini: { label: 'Google Gemini', key: 'gemini' },
  openai: { label: 'OpenAI', key: 'openai' },
  elevenlabs: { label: 'ElevenLabs', key: 'elevenlabs' },
  deepgram: { label: 'Deepgram', key: 'deepgram' },
  runway: { label: 'Runway Gen-4.5', key: 'runway' },
  veo: { label: 'Google Veo 3.1 Fast via Runway', key: 'runway' },
} as const satisfies Record<string, { label: string; key: CredentialId | null }>;

export const ROUTES = {
  script: { label: 'Research & script', detail: 'Script, hooks, and research draft', choices: ['gemini', 'openai'] },
  storyboard: { label: 'Animation direction', detail: 'Storyboard and critic review', choices: ['gemini', 'openai'] },
  sceneClips: { label: 'Scene clips', detail: 'Optional cloud clips for review and download', choices: ['studio', 'runway', 'veo'] },
  voiceover: { label: 'Voiceover', detail: 'Narration for Stage 4', choices: ['studio', 'gemini', 'elevenlabs'] },
  captions: { label: 'Captions', detail: 'Storyboard timing or transcription from narration in the MP4', choices: ['studio', 'deepgram', 'elevenlabs'] },
  publishing: { label: 'Metadata & feedback', detail: 'Platform copy and telemetry analysis', choices: ['gemini', 'openai'] },
} as const;

export type ProductionRoute = keyof typeof ROUTES;
export type ProductionRouting = { [R in ProductionRoute]: (typeof ROUTES)[R]['choices'][number] };

export const GEMINI_MODELS = {
  text: { label: 'Text model', detail: 'Script, storyboard, critic, metadata and feedback', env: 'GEMINI_TEXT_MODEL', fallback: 'gemini-4-carbon' },
  tts: { label: 'Voice model', detail: 'Gemini voiceover narration', env: 'GEMINI_TTS_MODEL', fallback: 'gemini-3.8-flash-lite-tts' },
} as const;

export type GeminiModelKind = keyof typeof GEMINI_MODELS;
export type GeminiModelSource = 'saved' | 'environment' | 'default';
/** Model IDs are passed to the provider as path segments; keep them to a conservative character set. */
export const GEMINI_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,79}$/;

export interface GeminiModelSetting {
  /** Value saved in Admin; empty when none is saved. */
  saved: string;
  /** Model the server will call, after applying saved → environment → default precedence. */
  effective: string;
  source: GeminiModelSource;
}

export interface GeminiModelCheck {
  model: string;
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface AdminSettings {
  routing: ProductionRouting;
  elevenLabsVoiceId: string;
  geminiModels: Record<GeminiModelKind, GeminiModelSetting>;
  publishing: PublishingAccountConfig;
  credentials: Record<CredentialId, 'saved' | 'environment' | 'missing'>;
  platformReadiness: Record<PublishPlatformId, boolean>;
}
