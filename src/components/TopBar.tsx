import { Menu, Play, Loader2, Settings2 } from 'lucide-react';
import type { PipelineStage, TopicItem } from '../types/pipeline';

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
  return (
    <header className="sticky top-0 z-30 h-16 bg-[#0E1117]/95 backdrop-blur-sm border-b border-white/[0.08] px-4 lg:px-8 flex items-center justify-between gap-2 sm:gap-8">
      {/* Zone 1: Breadcrumb trail */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="lg:hidden p-2 -ml-2 text-slate-300 hover:text-white rounded-md"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-slate-500 whitespace-nowrap hidden sm:inline">Pipeline</span>
          <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
            /
          </span>
          <span className="truncate font-medium text-white">
            {STAGE_TITLES[activeStage]}
          </span>
          <span className="text-slate-600 hidden md:inline" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-400 truncate hidden md:inline max-w-[320px]">
            <span className="font-mono tabular-nums text-slate-300 mr-1.5">
              #{activeTopic.topicCode}
            </span>
            {activeTopic.title}
          </span>
        </div>
      </div>

      {/* Zone 3: Single primary action button */}
      <div className="flex items-center gap-3 shrink-0">
        {isAutopilotRunning && autopilotLabel && (
          <span className="hidden sm:inline text-xs font-mono text-[#00F5A0] whitespace-nowrap">
            {autopilotLabel}
          </span>
        )}
        <button type="button" onClick={onOpenAdmin} aria-label="Admin" className="inline-flex min-h-9 shrink-0 items-center gap-2 rounded-lg border border-white/15 px-2.5 text-xs text-slate-200 hover:bg-white/10">
          <Settings2 className="size-4" />
          <span className="hidden sm:inline">Admin</span>
        </button>
        <button
          type="button"
          aria-label="Prepare episode"
          title="Generate script, storyboard, narration and metadata. Render the MP4 in Stage 4."
          onClick={onRunAutopilot}
          disabled={isAutopilotRunning}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isAutopilotRunning ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current" />
          )}
          <span className="hidden sm:inline">{isAutopilotRunning ? 'Running Pipeline…' : 'Prepare episode'}</span>
        </button>
      </div>
    </header>
  );
}
