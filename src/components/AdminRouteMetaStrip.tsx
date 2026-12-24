import { CheckCircle2, Cpu, Gauge, Terminal, Wallet } from 'lucide-react';
import type { AdminSettings, CredentialId, ProductionRoute } from '../types/admin';

interface ProviderProfile {
  speed: 'Local' | 'Fast' | 'Balanced' | 'Deep';
  cost: 'Free / Local' | '$' | '$$' | '$$$';
  strength: string;
}

const PROVIDER_PROFILES: Record<string, ProviderProfile> = {
  gemini: {
    speed: 'Fast',
    cost: '$',
    strength: 'Web search grounding · 1M context',
  },
  'claude-cli': {
    speed: 'Balanced',
    cost: 'Free / Local',
    strength: 'Local Pro subscription CLI · No API key',
  },
  anthropic: {
    speed: 'Balanced',
    cost: '$$',
    strength: 'Nuanced script craft & critic review',
  },
  openai: {
    speed: 'Fast',
    cost: '$$',
    strength: 'Structured JSON & tight formatting',
  },
  openrouter: {
    speed: 'Balanced',
    cost: '$$',
    strength: 'Multi-model gateway & fallback',
  },
  deepseek: {
    speed: 'Fast',
    cost: '$',
    strength: 'Low-cost reasoning & synthesis',
  },
  qwen: {
    speed: 'Fast',
    cost: '$',
    strength: 'Fast multilingual JSON generation',
  },
  moonshot: {
    speed: 'Balanced',
    cost: '$',
    strength: 'Long-context research synthesis',
  },
  zhipu: {
    speed: 'Fast',
    cost: '$',
    strength: 'High-throughput structured scripts',
  },
  minimax: {
    speed: 'Fast',
    cost: '$',
    strength: 'Fast conversational pacing',
  },
  elevenlabs: {
    speed: 'Fast',
    cost: '$$',
    strength: 'Studio neural TTS & Scribe v2 captions',
  },
  deepgram: {
    speed: 'Fast',
    cost: '$',
    strength: 'Nova-3 word-accurate timestamps',
  },
  'one-pass': {
    speed: 'Deep',
    cost: '$$',
    strength: 'Whole 30 to 65 s film as one video · model chosen in Stage 3',
  },
  omni: {
    speed: 'Deep',
    cost: '$$',
    strength: 'Omni video with narration · 1080p 9:16 scenes',
  },
  runway: {
    speed: 'Deep',
    cost: '$$$',
    strength: 'Gen-4.5 / Veo 3.1 cloud video clips',
  },
  studio: {
    speed: 'Local',
    cost: 'Free / Local',
    strength: 'On-machine FFmpeg / Canvas · Zero API spend',
  },
  none: {
    speed: 'Local',
    cost: 'Free / Local',
    strength: 'Disabled for this route',
  },
};

interface AdminRouteMetaStripProps {
  task: ProductionRoute;
  selected: string;
  activeModelLabel: string | null;
  credential: CredentialId | null;
  credentialState: AdminSettings['credentials'][CredentialId] | null;
  /** For a route several providers can serve: the ones that are connected. */
  connected?: string[];
  onConfigureKey: () => void;
}

export function AdminRouteMetaStrip({
  task,
  selected,
  activeModelLabel,
  credential,
  credentialState,
  connected,
  onConfigureKey,
}: AdminRouteMetaStripProps) {
  const profile = PROVIDER_PROFILES[selected] ?? {
    speed: 'Balanced' as const,
    cost: '$$' as const,
    strength: 'Configured studio provider',
  };

  const keyMissing = connected ? connected.length === 0 : Boolean(credential && credentialState === 'missing');
  const keyReady = connected ? connected.length > 0 : Boolean(credential && credentialState && credentialState !== 'missing');

  return (
    <div
      data-testid={`route-meta-${task}`}
      className="mt-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/75 px-3 py-2 space-y-1.5"
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {activeModelLabel && (
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[var(--color-on-surface)]">
            <Cpu className="size-3 text-[var(--color-primary-strong)] shrink-0" aria-hidden="true" />
            {activeModelLabel}
          </span>
        )}
        <span className="ember-badge ember-badge-neutral min-h-[20px] px-1.5 text-[11px] inline-flex items-center gap-1">
          <Gauge className="size-3 shrink-0" aria-hidden="true" />
          {profile.speed}
        </span>
        <span className="ember-badge ember-badge-neutral min-h-[20px] px-1.5 text-[11px] inline-flex items-center gap-1 ember-data">
          <Wallet className="size-3 shrink-0" aria-hidden="true" />
          {profile.cost}
        </span>
        {selected === 'claude-cli' && (
          <button
            type="button"
            onClick={onConfigureKey}
            className="ember-badge ember-badge-info min-h-[20px] px-1.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
          >
            <Terminal className="size-3 shrink-0" aria-hidden="true" />
            Local Pro CLI · No API key
          </button>
        )}
        {keyReady && (
          <span className="ember-badge ember-badge-success min-h-[20px] px-1.5 text-[11px] inline-flex items-center gap-1">
            <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
            {connected ? `${connected.join(', ')} ready` : 'Key ready'}
          </span>
        )}
        {keyMissing && (
          <button
            type="button"
            onClick={onConfigureKey}
            className="ember-badge ember-badge-warning min-h-[20px] px-1.5 text-[11px] cursor-pointer"
          >
            {connected ? 'No provider connected · Configure' : 'API key needed · Configure'}
          </button>
        )}
      </div>
      <p className="text-[11px] text-[var(--color-on-surface-variant)] leading-4">
        {profile.strength}
      </p>
    </div>
  );
}
