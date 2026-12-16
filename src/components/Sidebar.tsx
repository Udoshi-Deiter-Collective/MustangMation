import React from 'react';
import {
  ListOrdered,
  FileText,
  Layers,
  Film,
  Send,
  BookOpen,
  Download,
  Upload,
  X,
} from 'lucide-react';
import type { PipelineStage, ProductionRun, TopicItem } from '../types/pipeline';

interface SidebarProps {
  activeStage: PipelineStage;
  onSelectStage: (stage: PipelineStage) => void;
  activeTopic: TopicItem;
  activeRun?: ProductionRun;
  totalTopics: number;
  publishedCount: number;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const STAGE_ITEMS: {
  id: PipelineStage;
  indexLabel: string;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 1, indexLabel: '01', label: 'The List', subtitle: '144-topic queue', icon: ListOrdered },
  { id: 2, indexLabel: '02', label: 'AI Script Writer', subtitle: 'Research & beats', icon: FileText },
  { id: 3, indexLabel: '03', label: 'AI Animator', subtitle: 'Storyboard & gate', icon: Layers },
  { id: 4, indexLabel: '04', label: 'Video Producer', subtitle: 'Render, voice & QA', icon: Film },
  { id: 5, indexLabel: '05', label: 'Publisher & Monitor', subtitle: 'Distribute & loop', icon: Send },
];

export function Sidebar({
  activeStage,
  onSelectStage,
  activeTopic,
  activeRun,
  totalTopics,
  publishedCount,
  onExportWorkspace,
  onImportWorkspace,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const stageCompletion: Record<number, boolean> = {
    1: true,
    2: Boolean(activeRun?.stage2),
    3: Boolean(activeRun?.stage3),
    4: Boolean(activeRun?.stage4),
    5: Boolean(activeRun?.stage5),
  };

  const content = (
    <div className="flex h-full flex-col bg-[#121620] border-r border-white/[0.08] w-[260px]">
      {/* Brand Header */}
      <div className="flex items-center justify-between px-5 h-16 border-b border-white/[0.08] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg overflow-hidden bg-[#1D0B0E] border border-white/10 shrink-0 flex items-center justify-center">
            <img
              src="/assets/aistudio/mustangmation_0fe0acca.png"
              alt="Mustangmation Studio emblem"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <span className="font-display font-semibold text-[15px] tracking-tight text-white whitespace-nowrap truncate">
            Mustangmation
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Active Production Seed Summary */}
      <div className="px-5 py-4 border-b border-white/[0.08]">
        <p className="text-[11px] font-medium text-slate-400">Active production</p>
        <p className="mt-1 text-[13px] font-medium text-slate-100 leading-snug line-clamp-2">
          <span className="font-mono tabular-nums text-[#00F5A0] mr-1.5">
            #{activeTopic.topicCode}
          </span>
          {activeTopic.title}
        </p>
        <p className="mt-1.5 text-[11px] text-slate-400 font-mono tabular-nums">
          {publishedCount}/{totalTopics} published · {activeRun?.format === 'rapid-30s' ? '30s Rapid' : '62–68s Master'}
        </p>
      </div>

      {/* Pipeline Navigation */}
      <nav aria-label="Pipeline stages" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        <p className="px-2 pb-1.5 text-[11px] font-medium text-slate-500">Five-stage pipeline</p>
        {STAGE_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeStage === item.id;
          const isReady = typeof item.id === 'number' && stageCompletion[item.id];
          return (
            <button
              key={String(item.id)}
              type="button"
              onClick={() => {
                onSelectStage(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                isActive
                  ? 'bg-[#1B2231] text-white'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.03]'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#00F5A0]' : 'text-slate-500'}`} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium whitespace-nowrap truncate">
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 mr-1.5">
                      {item.indexLabel}
                    </span>
                    {item.label}
                  </span>
                  {isReady && item.id !== 1 && (
                    <span className="text-[10px] font-mono text-[#00F5A0] shrink-0">Ready</span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 truncate">{item.subtitle}</p>
              </div>
            </button>
          );
        })}

        <div className="pt-4 mt-4 border-t border-white/[0.06]">
          <p className="px-2 pb-1.5 text-[11px] font-medium text-slate-500">Reference & governance</p>
          <button
            type="button"
            onClick={() => {
              onSelectStage('playbook');
              onCloseMobile();
            }}
            aria-current={activeStage === 'playbook' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
              activeStage === 'playbook'
                ? 'bg-[#1B2231] text-white'
                : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.03]'
            }`}
          >
            <BookOpen
              className={`w-4 h-4 shrink-0 ${
                activeStage === 'playbook' ? 'text-[#00F5A0]' : 'text-slate-500'
              }`}
            />
            <div className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium whitespace-nowrap truncate">
                Playbook & QA Rules
              </span>
              <span className="block text-[11px] text-slate-500 truncate">
                Prompts, ban list & A/B tests
              </span>
            </div>
          </button>
        </div>
      </nav>

      {/* Desktop Project Bundle Actions */}
      <div className="px-4 py-3.5 border-t border-white/[0.08] space-y-2 shrink-0">
        <a
          href="/mustangmation-studio-source.zip"
          download="mustangmation-studio-source.zip"
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-md transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          Download Project ZIP
        </a>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onExportWorkspace}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#181E2B] hover:bg-[#222A3C] border border-white/[0.08] rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#181E2B] hover:bg-[#222A3C] border border-white/[0.08] rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json"
          aria-label="Import studio workspace JSON"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportWorkspace(f);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-screen sticky top-0">{content}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="relative z-10 h-full">{content}</div>
          <button
            type="button"
            aria-label="Dismiss navigation drawer"
            onClick={onCloseMobile}
            className="flex-1 bg-black/60"
          />
        </div>
      )}
    </>
  );
}
