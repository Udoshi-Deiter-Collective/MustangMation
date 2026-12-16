import { useEffect, useState } from 'react';
import { Menu, Play, Loader2, Moon, Settings2, Sun } from 'lucide-react';
import type { PipelineStage, TopicItem } from '../types/pipeline';
import { useTheme } from '../utils/theme';

interface TopBarProps {
  activeStage: PipelineStage;
  activeTopic: TopicItem;
  isAutopilotRunning: boolean;
  autopilotLabel: string;
  onRunAutopilot: () => void;
  onOpenMobileMenu: () => void;
  onOpenAdmin: () => void;
}

const STAGE_TITLES: Record<PipelineStage, string> = {
  1: 'Stage 1 · The List',
  2: 'Stage 2 · AI Script Writer',
  3: 'Stage 3 · AI Animator',
  4: 'Stage 4 · Video Producer',
  5: 'Stage 5 · Publisher & Monitor',
  playbook: 'Retention Playbook & QA Rules',
};

export function TopBar({
  activeStage,
  activeTopic,
  isAutopilotRunning,
  autopilotLabel,
  onRunAutopilot,
  onOpenMobileMenu,
  onOpenAdmin,
}: TopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-30 h-16 bg-[var(--color-surface)] border-b border-[var(--color-outline-variant)] px-4 lg:px-8 flex items-center justify-between gap-3 transition-shadow ${
        scrolled ? 'shadow-[var(--shadow-2)]' : ''
      }`}
    >
      {/* Breadcrumb trail */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          title="Open navigation menu"
          className="lg:hidden btn-icon -ml-2"
        >
          <Menu className="size-5" />
        </button>

        <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-[var(--color-on-surface-variant)] whitespace-nowrap hidden sm:inline">
            Pipeline
          </span>
          <span className="text-[var(--color-outline)] hidden sm:inline" aria-hidden="true">
            /
          </span>
          <span aria-current="page" className="truncate font-semibold text-[var(--color-on-surface)]">
            {STAGE_TITLES[activeStage]}
          </span>
          <span className="text-[var(--color-outline)] hidden md:inline" aria-hidden="true">
            ·
          </span>
          <span className="text-[var(--color-on-surface-variant)] truncate hidden md:inline max-w-[320px]">
            <span className="ember-data font-medium text-[var(--color-on-surface)] mr-1.5">
              #{activeTopic.topicCode}
            </span>
            {activeTopic.title}
          </span>
        </nav>
      </div>

      {/* Studio toolbar actions */}
      <div className="flex items-center gap-2 shrink-0">
        {isAutopilotRunning && autopilotLabel && (
          <span className="hidden sm:inline-flex ember-badge ember-badge-brand ember-data">
            <Loader2 className="size-3 animate-spin" />
            {autopilotLabel}
          </span>
        )}

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="btn-icon border border-[var(--color-outline-variant)]"
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>

        <button
          type="button"
          onClick={onOpenAdmin}
          aria-label="Admin"
          className="btn btn-outline px-3"
        >
          <Settings2 className="size-4" />
          <span className="hidden sm:inline">Admin</span>
        </button>

        {/* Secondary charcoal fill so the active stage owns the single Ember Orange primary CTA */}
        <button
          type="button"
          aria-label="Prepare episode"
          aria-busy={isAutopilotRunning}
          title="Generate script, storyboard, narration and metadata. Render the MP4 in Stage 4."
          onClick={onRunAutopilot}
          disabled={isAutopilotRunning}
          className="btn btn-secondary"
        >
          {isAutopilotRunning ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Play className="size-4 fill-current" />
          )}
          <span className="hidden sm:inline">
            {isAutopilotRunning ? 'Running pipeline…' : 'Prepare episode'}
          </span>
        </button>
      </div>
    </header>
  );
}
