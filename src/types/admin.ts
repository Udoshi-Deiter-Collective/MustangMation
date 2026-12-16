export const CREDENTIALS = {
  gemini: { label: 'Google Gemini', env: 'GEMINI_API_KEY' },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY' },
  elevenlabs: { label: 'ElevenLabs', env: 'ELEVENLABS_API_KEY' },
  deepgram: { label: 'Deepgram', env: 'DEEPGRAM_API_KEY' },
  runway: { label: 'Runway', env: 'RUNWAYML_API_SECRET' },
  mcp: { label: 'MCP access token', env: 'MCP_API_TOKEN' },
} as const;

export type CredentialId = keyof typeof CREDENTIALS;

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

export interface AdminSettings {
  routing: ProductionRouting;
  elevenLabsVoiceId: string;
  credentials: Record<CredentialId, 'saved' | 'environment' | 'missing'>;
}
