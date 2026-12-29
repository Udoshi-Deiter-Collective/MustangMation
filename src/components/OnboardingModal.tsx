import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Clapperboard,
  Download,
  FileText,
  Film,
  FolderKanban,
  KeyRound,
  Layers,
  ListOrdered,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { useFocusTrap } from '../utils/useFocusTrap';

interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
  onOpenPillarsAdmin: () => void;
  onOpenStarterSample: () => void;
  onOpenPlaybook: () => void;
}

type TabId = 'overview' | 'library' | 'reference';

const TABS: { id: TabId; label: string; shortLabel: string; step: string }[] = [
  { id: 'overview', label: 'Overview & Pipeline', shortLabel: 'Pipeline', step: '01' },
  { id: 'library', label: 'Blank Library & First 15 Min', shortLabel: 'First 15 min', step: '02' },
  { id: 'reference', label: 'Setup, MCP & QA', shortLabel: 'Setup & QA', step: '03' },
];

const PIPELINE_STAGES = [
  {
    num: '01',
    name: 'The List',
    role: 'Topic queue',
    detail: 'Pick or pull the next prioritized topic seed.',
    guardrail: 'Archived topics stay out of queue',
    icon: ListOrdered,
  },
  {
    num: '02',
    name: 'AI Script Writer',
    role: 'Research & beats',
    detail: 'Payoff first, 3 hook variants (a/b/c), stats & timed beats (~165 WPM).',
    guardrail: 'Ban-list scan & proof <5s',
    icon: FileText,
  },
  {
    num: '03',
    name: 'AI Animator',
    role: 'Storyboard & gate',
    detail: 'Map beats to 2.5D visual templates, kinetic text & graphic labels.',
    guardrail: '6-point Critic Gate (approved unlocks render)',
    icon: Layers,
  },
  {
    num: '04',
    name: 'Video Producer',
    role: 'Render, voice & QA',
    detail: 'Voiceover, burned-in captions, ducked music & 1080×1920 MP4 render.',
    guardrail: 'FFprobe QA (FPS, codecs, loudness, silence)',
    icon: Film,
  },
  {
    num: '05',
    name: 'Publisher & Monitor',
    role: 'Distribute & loop',
    detail: 'Tailored copy for TikTok, Shorts, IG & FB Reels + 48h telemetry.',
    guardrail: 'Safe defaults (Unlisted / Inbox Draft)',
    icon: Send,
  },
] as const;

const FIRST_15_STEPS = [
  {
    num: '1',
    title: 'Sign in & secure your account',
    body: 'Local dev seeds admin@localhost / admin. In production, use your named account (created via npm run user:create or an admin invite) and update your password in Account settings.',
  },
  {
    num: '2',
    title: 'Inspect the one starter sample',
    body: 'Open Topic 013 in 01 · The List and browse Stages 2 and 3 to see how hooks, beats, and 2.5D templates connect.',
  },
  {
    num: '3',
    title: 'Render your first MP4 ($0 keys)',
    body: 'Go to 04 · Video Producer → Master MP4 (FFmpeg) on the starter sample to verify local canvas, FFmpeg, and flite speech work.',
  },
  {
    num: '4',
    title: 'Create your first pillar',
    body: 'Open Admin (top bar) → Pillars and Topics → Add pillar. Give it a code (e.g. 01), a name for your niche, and a weight.',
  },
  {
    num: '5',
    title: 'Add 3–5 topics & pearls',
    body: 'Click Add topic, pick your pillar, enter a tight title, and write a concrete Core learning pearl. They appear in The List right away.',
  },
  {
    num: '6',
    title: 'Review ban list & pick an engine',
    body: 'Customize Playbook & QA Rules for your niche. Stay $0 local with Claude Code MCP or add your first cloud API key in Admin.',
  },
] as const;

const BRAND_SWATCHES = [
  { name: 'Deep Charcoal', hex: '#0E1117', role: 'Canvas', border: false },
  { name: 'Mint Green', hex: '#00F5A0', role: 'Growth / wins', border: false },
  { name: 'Electric Coral', hex: '#FF4D6D', role: 'Warnings / contrasts', border: false },
  { name: 'Pure White', hex: '#FFFFFF', role: 'Kinetic text', border: true },
] as const;

const DOC_GUIDES = [
  {
    title: 'New User Onboarding Guide',
    meta: '8 pp. · Quick start & summary',
    filename: 'Mustangmation_New_User_Onboarding_Guide.pdf',
    href: '/api/docs/Mustangmation_New_User_Onboarding_Guide.pdf',
  },
  {
    title: 'Admin Credentials HOWTO',
    meta: '21 pp. · 18 services & workbook',
    filename: 'Mustangmation_Admin_Credentials_HOWTO_Guide.pdf',
    href: '/api/docs/Mustangmation_Admin_Credentials_HOWTO_Guide.pdf',
  },
  {
    title: 'Zero-API MCP Authoring',
    meta: '16 pp. · Schemas & save tools',
    filename: 'Mustangmation_Zero_API_MCP_Authoring_Guide.pdf',
    href: '/api/docs/Mustangmation_Zero_API_MCP_Authoring_Guide.pdf',
  },
] as const;

export function OnboardingModal({
  open,
  onClose,
  onOpenPillarsAdmin,
  onOpenStarterSample,
  onOpenPlaybook,
}: OnboardingModalProps) {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) setActiveTab('overview');
  }, [open]);

  useEffect(() => {
    if (open && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [open, activeTab]);

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: closeButtonRef,
  });

  if (!open) return null;

  const activeIndex = TABS.findIndex((t) => t.id === activeTab);
  const isFirst = activeIndex === 0;
  const isLast = activeIndex === TABS.length - 1;

  const goPrev = () => {
    if (!isFirst) setActiveTab(TABS[activeIndex - 1].id);
  };

  const goNext = () => {
    if (!isLast) {
      setActiveTab(TABS[activeIndex + 1].id);
    } else {
      onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-modal-title"
      data-testid="onboarding-modal"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-3 sm:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="ember-modal w-full max-w-[780px] max-h-[calc(100vh-24px)] sm:max-h-[calc(100vh-40px)] flex flex-col !p-0 overflow-hidden outline-none"
      >
        {/* Header */}
        <div className="px-5 pt-5 pb-4 sm:px-6 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-[var(--radius-md)] overflow-hidden border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] shrink-0">
                <img
                  src="/assets/aistudio/mustangmation_0fe0acca.png"
                  alt="MustangMation Studio emblem"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <p className="ember-overline text-[var(--color-primary-strong)]">
                  New User Onboarding &middot; Quick Start
                </p>
                <h2
                  id="onboarding-modal-title"
                  className="text-lg sm:text-[20px] leading-tight font-semibold tracking-[-0.01em] text-[var(--color-on-surface)] truncate"
                >
                  Welcome to MustangMation Studio
                </h2>
              </div>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Close onboarding guide"
              title="Close onboarding guide"
              className="btn-icon btn-icon-sm shrink-0"
            >
              <X className="size-4" />
            </button>
          </div>

          <p className="mt-2.5 text-xs sm:text-sm text-[var(--color-on-surface-variant)] leading-relaxed">
            A concise summary of the{' '}
            <a
              href={DOC_GUIDES[0].href}
              download={DOC_GUIDES[0].filename}
              className="font-medium text-[var(--color-on-surface)] underline decoration-[var(--color-outline)] underline-offset-2 hover:text-[var(--color-primary-strong)] hover:decoration-current"
            >
              New User Onboarding Guide
            </a>
            , plus the{' '}
            <a
              href={DOC_GUIDES[1].href}
              download={DOC_GUIDES[1].filename}
              className="font-medium text-[var(--color-on-surface)] underline decoration-[var(--color-outline)] underline-offset-2 hover:text-[var(--color-primary-strong)] hover:decoration-current"
            >
              Admin Credentials HOWTO
            </a>{' '}
            and{' '}
            <a
              href={DOC_GUIDES[2].href}
              download={DOC_GUIDES[2].filename}
              className="font-medium text-[var(--color-on-surface)] underline decoration-[var(--color-outline)] underline-offset-2 hover:text-[var(--color-primary-strong)] hover:decoration-current"
            >
              Zero-API MCP Authoring
            </a>{' '}
            PDFs (click any title to download).
          </p>

          {/* Step tabs */}
          <div
            role="tablist"
            aria-label="Onboarding guide sections"
            className="mt-4 grid grid-cols-3 gap-2"
          >
            {TABS.map((tab) => {
              const selected = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  id={`onboarding-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`onboarding-panel-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 rounded-[var(--radius-md)] border px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer min-w-0 ${
                    selected
                      ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary-strong)]/40'
                      : 'bg-[var(--color-surface)] text-[var(--color-on-surface-variant)] border-[var(--color-outline-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                  }`}
                >
                  <span className="ember-data text-[11px] shrink-0">{tab.step}</span>
                  <span className="truncate hidden sm:inline">{tab.label}</span>
                  <span className="truncate sm:hidden">{tab.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          ref={bodyRef}
          // Focusable so the keyboard can scroll it; the tabpanel inside carries the name.
          tabIndex={0}
          className="flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5 space-y-5"
        >
          {activeTab === 'overview' && (
            <div
              role="tabpanel"
              id="onboarding-panel-overview"
              aria-labelledby="onboarding-tab-overview"
              className="space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">
                  From single idea to QA-verified 9:16 vertical video
                </h3>
                <p className="mt-1 text-xs sm:text-sm text-[var(--color-on-surface-variant)] leading-relaxed">
                  MustangMation is a local-first studio for short educational videos (
                  <span className="ember-data font-medium text-[var(--color-on-surface)]">1080&times;1920, 30fps, H.264/AAC</span>
                  ) built for <strong className="text-[var(--color-on-surface)]">TikTok</strong>,{' '}
                  <strong className="text-[var(--color-on-surface)]">YouTube Shorts</strong>,{' '}
                  <strong className="text-[var(--color-on-surface)]">Instagram Reels</strong>, and{' '}
                  <strong className="text-[var(--color-on-surface)]">Facebook Reels</strong>. It pairs retention rules
                  and automated quality checks with a local rendering engine (canvas, FFmpeg, FFprobe, and{' '}
                  <code className="ember-data text-xs">flite</code> speech) plus optional cloud AI and publishing.
                </p>
              </div>

              {/* 5-Stage Pipeline */}
              <div className="space-y-2">
                <p className="ember-overline text-[var(--color-on-surface-variant)]">
                  The 5-Stage Production Pipeline (Left Sidebar)
                </p>
                <ol className="space-y-2">
                  {PIPELINE_STAGES.map((stage) => {
                    const Icon = stage.icon;
                    return (
                      <li
                        key={stage.num}
                        className="flex items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3"
                      >
                        <div className="flex items-center justify-center w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] text-[var(--color-primary-strong)] shrink-0 mt-0.5">
                          <Icon className="size-3.5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="ember-data text-xs font-semibold text-[var(--color-primary-strong)]">
                              {stage.num}
                            </span>
                            <span className="text-xs sm:text-sm font-semibold text-[var(--color-on-surface)]">
                              {stage.name}
                            </span>
                            <span className="text-[11px] text-[var(--color-on-surface-variant)]">
                              &middot; {stage.role}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                            {stage.detail}
                          </p>
                        </div>
                        <span className="hidden md:inline-flex ember-badge ember-badge-neutral text-[10px] shrink-0 mt-0.5">
                          {stage.guardrail}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>

              {/* 2 Formats */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <code className="ember-data text-xs font-semibold text-[var(--color-on-surface)]">
                      crosspost-65s
                    </code>
                    <span className="ember-badge ember-badge-success text-[10px]">Default master</span>
                  </div>
                  <p className="mt-1.5 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                    <strong className="text-[var(--color-on-surface)]">62&ndash;68s</strong> &middot; 13&ndash;16 shots &middot; 160&ndash;185 words.
                    Clears TikTok&rsquo;s &gt;1:00 Creator Rewards gate while cross-posting cleanly.
                  </p>
                </div>
                <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <code className="ember-data text-xs font-semibold text-[var(--color-on-surface)]">
                      rapid-30s
                    </code>
                    <span className="ember-badge ember-badge-brand text-[10px]">30-second format</span>
                  </div>
                  <p className="mt-1.5 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                    <strong className="text-[var(--color-on-surface)]">27&ndash;32s</strong> &middot; 4&ndash;7 scenes &middot; 72&ndash;85 words.
                    Fast single-mechanism explainer; used by the included starter sample.
                  </p>
                </div>
              </div>

              {/* Other areas + 3 ways */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-2.5">
                  <p className="font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                    <Clapperboard className="size-3.5 text-[var(--color-primary-strong)]" aria-hidden="true" />
                    Video Catalogue
                  </p>
                  <p className="mt-1 text-[var(--color-on-surface-variant)] leading-snug">
                    Browse renders, stats, and monetization readiness.
                  </p>
                </div>
                <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-2.5">
                  <p className="font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                    <BookOpen className="size-3.5 text-[var(--color-primary-strong)]" aria-hidden="true" />
                    Playbook &amp; QA
                  </p>
                  <p className="mt-1 text-[var(--color-on-surface-variant)] leading-snug">
                    Master prompt, ban list, learned hooks &amp; A/B tests.
                  </p>
                </div>
                <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-2.5">
                  <p className="font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                    <Sparkles className="size-3.5 text-[var(--color-primary-strong)]" aria-hidden="true" />
                    3 Authoring Modes
                  </p>
                  <p className="mt-1 text-[var(--color-on-surface-variant)] leading-snug">
                    $0 Claude Code MCP, local Claude CLI, or cloud APIs.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'library' && (
            <div
              role="tabpanel"
              id="onboarding-panel-library"
              aria-labelledby="onboarding-tab-library"
              className="space-y-4"
            >
              {/* Blank library callout */}
              <div className="ember-alert ember-alert-warning items-start">
                <FolderKanban className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="text-xs sm:text-sm leading-relaxed">
                  <p className="font-semibold">You start with a blank library &mdash; plus one starter sample.</p>
                  <p className="mt-1 opacity-95">
                    New workspaces do <strong>not</strong> come pre-filled with pillars, topics, or learning pearls so you
                    can build your own niche from scratch. Only <strong>one starter sample</strong> is included (
                    <strong>Topic 013:</strong> <em>Why Ice Floats</em>, 30 seconds), ready to inspect and render end-to-end with <strong>zero API keys</strong>.
                  </p>
                </div>
              </div>

              {/* 3-level hierarchy */}
              <div>
                <p className="ember-overline text-[var(--color-on-surface-variant)] mb-2">
                  How Pillars, Topics &amp; Pearls Fit Together (Admin &rarr; Pillars and Topics &middot; No Keys Needed)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3">
                    <span className="ember-badge ember-badge-neutral text-[10px]">1 &middot; Themes</span>
                    <h4 className="mt-1.5 text-sm font-semibold text-[var(--color-on-surface)]">Pillars</h4>
                    <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                      Broad subject buckets with a <strong>code</strong>, <strong>name</strong>, and{' '}
                      <strong>priority weight</strong>. Start with 3&ndash;5 focused pillars.
                    </p>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3">
                    <span className="ember-badge ember-badge-brand text-[10px]">2 &middot; Episodes</span>
                    <h4 className="mt-1.5 text-sm font-semibold text-[var(--color-on-surface)]">Topics</h4>
                    <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                      Individual video ideas inside a pillar (<strong>title</strong>, <strong>status</strong>, and{' '}
                      <strong>queue placement</strong>). Use Topic 013 as a structural template.
                    </p>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3">
                    <span className="ember-badge ember-badge-success text-[10px]">3 &middot; Takeaways</span>
                    <h4 className="mt-1.5 text-sm font-semibold text-[var(--color-on-surface)]">Core Learning Pearls</h4>
                    <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                      The single crisp insight each video teaches, entered when adding a topic and expanded in Stage 2.
                      Never copy starter sample numbers into new episodes.
                    </p>
                  </div>
                </div>
              </div>

              {/* First 15-minute walkthrough */}
              <div>
                <p className="ember-overline text-[var(--color-on-surface-variant)] mb-2">
                  Your First 15-Minute Walkthrough
                </p>
                <ol className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {FIRST_15_STEPS.map((step) => (
                    <li
                      key={step.num}
                      className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3"
                    >
                      <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] ember-data text-xs font-bold shrink-0 mt-0.5">
                        {step.num}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[var(--color-on-surface)]">{step.title}</p>
                        <p className="mt-0.5 text-xs text-[var(--color-on-surface-variant)] leading-snug">
                          {step.body}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}

          {activeTab === 'reference' && (
            <div
              role="tabpanel"
              id="onboarding-panel-reference"
              aria-labelledby="onboarding-tab-reference"
              className="space-y-4"
            >
              {/* Admin HOWTO Summary */}
              <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                    <KeyRound className="size-4 text-[var(--color-primary-strong)]" aria-hidden="true" />
                    Admin Credentials &amp; 18 Services
                  </h3>
                  <span className="ember-badge ember-badge-neutral text-[10px]">Admin HOWTO &middot; 21 pp.</span>
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
                  You don&rsquo;t need all 18 services on Day 1. Start with <strong className="text-[var(--color-on-surface)]">Phase A</strong>{' '}
                  (one text AI: Google Gemini or local Claude Code CLI, plus optional ElevenLabs/Deepgram), add{' '}
                  <strong className="text-[var(--color-on-surface)]">Phase B</strong> publishing only for channels you post to
                  (YouTube Shorts defaults to <em>Unlisted</em>; TikTok to <em>Inbox Draft</em>; IG &amp; FB Reels share one Meta App),
                  and optional <strong className="text-[var(--color-on-surface)]">Phase C</strong> power-ups (OpenRouter gives 1 key for
                  300+ models; Runway for AI B-roll; MCP Bearer token).
                </p>
                <p className="text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
                  Secrets are encrypted at rest with <strong className="text-[var(--color-on-surface)]">AES-256-GCM</strong>{' '}
                  (back up <code className="ember-data text-[11px]">data/admin-settings.key</code>). For Chinese LLMs, always use
                  international portals (Alibaba <strong>Singapore</strong> region). Switch Google OAuth consent to{' '}
                  <em>In production</em> to avoid 7-day token expiry, and click <strong>Test all services</strong> to verify.
                </p>
              </div>

              {/* Zero-API MCP Summary */}
              <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                    <Terminal className="size-4 text-[var(--color-primary-strong)]" aria-hidden="true" />
                    Zero-API MCP Authoring (Claude Code)
                  </h3>
                  <span className="ember-badge ember-badge-success text-[10px]">$0 LLM API &middot; 16 pp.</span>
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
                  Connect Claude Code (Pro/Max) over local stdio (<code className="ember-data text-[11px]">npm run mcp</code>,
                  no token) or HTTP (<code className="ember-data text-[11px]">POST /api/mcp</code>, Bearer token). Keep
                  Voiceover and Captions set to <strong className="text-[var(--color-on-surface)]">Studio (local)</strong> for
                  true zero-API rendering via FFmpeg <code className="ember-data text-[11px]">flite</code>.
                </p>
                <p className="text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
                  Claude Code reads <code className="ember-data text-[11px]">mustangmation://playbook/authoring-guide</code>,
                  pulls the next topic, writes JSON through 4 Zod-validated save tools (
                  <code className="ember-data text-[11px]">save_script</code>,{' '}
                  <code className="ember-data text-[11px]">save_storyboard</code>,{' '}
                  <code className="ember-data text-[11px]">save_publish_package</code>,{' '}
                  <code className="ember-data text-[11px]">save_feedback_actions</code>), and runs{' '}
                  <code className="ember-data text-[11px]">render_master_mp4</code> +{' '}
                  <code className="ember-data text-[11px]">run_qa_gate</code>.
                </p>
              </div>

              {/* Visual Bible & QA */}
              <div className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3.5 space-y-2.5">
                <h3 className="text-sm font-semibold text-[var(--color-on-surface)] flex items-center gap-1.5">
                  <ShieldCheck className="size-4 text-[var(--color-primary-strong)]" aria-hidden="true" />
                  Brand Visual Bible &amp; 8-Check QA Gate
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {BRAND_SWATCHES.map((swatch) => (
                    <div
                      key={swatch.hex}
                      className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-1.5"
                    >
                      <span
                        className={`w-5 h-5 rounded shrink-0 ${swatch.border ? 'border border-[var(--color-outline)]' : ''}`}
                        style={{ backgroundColor: swatch.hex }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold text-[var(--color-on-surface)] truncate leading-tight">
                          {swatch.name}
                        </p>
                        <p className="ember-data text-[10px] text-[var(--color-on-surface-variant)] leading-tight">
                          {swatch.hex}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
                  Keep key visuals inside the 9:16 safe zone (<span className="ember-data">x 90&ndash;990, y 270&ndash;1250</span>)
                  and captions at <span className="ember-data">y 950&ndash;1250</span> (&le;2 lines). Every episode is checked for
                  duration window, frame-1 speech, proof &lt;5s, shot count, caption length, ban-list matches, and a non-face
                  2.5D shot before 30s. After a YouTube upload, check there for copyright claims before making it public.
                </p>
              </div>

              {/* Companion PDF direct downloads */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Download Full PDF Guides (docs/)
                  </p>
                  <span className="text-[11px] text-[var(--color-on-surface-variant)]">
                    Reopen anytime via <strong>?</strong> in the top bar
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {DOC_GUIDES.map((doc) => (
                    <a
                      key={doc.filename}
                      href={doc.href}
                      download={doc.filename}
                      className="group flex items-start justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-2.5 transition-colors hover:border-[var(--color-primary-strong)]/50 hover:bg-[var(--color-surface-container)]"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[var(--color-on-surface)] group-hover:text-[var(--color-primary-strong)] leading-snug">
                          {doc.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-[var(--color-on-surface-variant)]">
                          {doc.meta}
                        </p>
                      </div>
                      <Download
                        className="size-3.5 text-[var(--color-on-surface-variant)] group-hover:text-[var(--color-primary-strong)] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    </a>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 sm:px-6 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            {activeTab === 'library' ? (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={onOpenPillarsAdmin}
              >
                Open Pillars &amp; Topics
              </button>
            ) : activeTab === 'overview' ? (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={onOpenStarterSample}
              >
                Open starter sample
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={onOpenPlaybook}
              >
                View Playbook &amp; QA
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!isFirst && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={goPrev}
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                Back
              </button>
            )}
            <button
              type="button"
              data-testid="onboarding-next"
              className="btn btn-primary btn-sm"
              onClick={goNext}
            >
              {isLast ? (
                'Get started'
              ) : (
                <>
                  Next
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
