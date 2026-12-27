import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Home,
  Zap,
  ListOrdered,
  FileText,
  Layers,
  Film,
  Send,
  Calendar,
  Clapperboard,
  BookOpen,
  Download,
  Upload,
  X,
} from 'lucide-react';
import type { PipelineStage, ProductionRun, TopicItem } from '../types/pipeline';
import { finishedStages } from '../utils/stageActions';
import { useFocusTrap } from '../utils/useFocusTrap';

interface SidebarProps {
  onSimple: () => void;
  activeStage: PipelineStage;
  onSelectStage: (stage: PipelineStage) => void;
  activeTopic: TopicItem;
  activeRun?: ProductionRun;
  /** The active topic has a video that can be published. */
  videoReady: boolean;
  totalTopics: number;
  publishedCount: number;
  generatedCount: number;
  scheduledCount?: number;
  overdueCount?: number;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
  /** Export/Import are admin-only; editors get no Workspace actions group. Required so a caller cannot forget it. */
  canTransferWorkspace: boolean;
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
  { id: 1, indexLabel: '01', label: 'The List', subtitle: 'Topic queue', icon: ListOrdered },
  { id: 2, indexLabel: '02', label: 'AI Script Writer', subtitle: 'Research & beats', icon: FileText },
  { id: 3, indexLabel: '03', label: 'AI Animator', subtitle: 'Storyboard & gate', icon: Layers },
  { id: 4, indexLabel: '04', label: 'Video Producer', subtitle: 'Render, voice & QA', icon: Film },
  { id: 5, indexLabel: '05', label: 'Publisher & Monitor', subtitle: 'Distribute & loop', icon: Send },
];

export function Sidebar({
  onSimple,
  activeStage,
  onSelectStage,
  activeTopic,
  activeRun,
  videoReady,
  totalTopics,
  publishedCount,
  generatedCount,
  scheduledCount = 0,
  overdueCount = 0,
  onExportWorkspace,
  onImportWorkspace,
  canTransferWorkspace,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeDrawerRef = useRef<HTMLButtonElement>(null);
  const [pipelineExpanded, setPipelineExpanded] = useState<boolean>(
    () => typeof activeStage === 'number',
  );

  useEffect(() => {
    if (typeof activeStage === 'number') {
      setPipelineExpanded(true);
    } else if (activeStage === 'home') {
      setPipelineExpanded(false);
    }
  }, [activeStage]);

  useFocusTrap({
    active: mobileOpen,
    containerRef: drawerRef,
    onEscape: onCloseMobile,
    initialFocusRef: closeDrawerRef,
  });

  // The opener lives in TopBar and the drawer can close by selecting a stage, so hand focus back explicitly.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !mobileOpen) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Open navigation menu"]')?.focus();
      });
    }
    wasOpen.current = mobileOpen;
  }, [mobileOpen]);

  const stageCompletion = finishedStages({
    hasScript: Boolean(activeRun?.stage2),
    storyboardApproved: activeRun?.stage3?.verificationStatus === 'approved',
    videoReady,
    published: activeTopic.status === 'published',
  });
  const completedStagesCount = Object.values(stageCompletion).filter(Boolean).length;

  const content = (
    <div className="studio-rail flex h-full flex-col bg-[var(--color-nav-sidebar)] border-r border-[var(--color-outline-variant)] w-[256px]">
      {/* Brand Header */}
      <div className="flex items-center justify-between px-4 h-16 border-b border-[var(--color-outline-variant)] shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectStage('home');
            onCloseMobile();
          }}
          className="flex items-center gap-3 min-w-0 text-left cursor-pointer group"
        >
          <div className="w-8 h-8 rounded-[var(--radius-md)] overflow-hidden bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] shrink-0 flex items-center justify-center">
            <img
              src="/assets/aistudio/mustangmation_0fe0acca.png"
              alt="MustangMation Studio emblem"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <span className="font-semibold text-base leading-6 tracking-[-0.005em] text-[var(--color-on-surface)] group-hover:text-[var(--color-primary-strong)] transition-colors whitespace-nowrap truncate">
            MustangMation
          </span>
        </button>
        <button
          ref={mobileOpen ? closeDrawerRef : undefined}
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          title="Close navigation menu"
          className="lg:hidden btn-icon btn-icon-sm"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Pipeline Navigation */}
      <nav aria-label="Pipeline stages" className="flex-1 overflow-y-auto p-3 space-y-1">
        {/* Studio Home — pinned to the very top of the side nav */}
        <div className="pb-3 mb-3 border-b border-[var(--color-outline-variant)]">
          <button
            type="button"
            onClick={() => {
              onSelectStage('home');
              onCloseMobile();
            }}
            aria-current={activeStage === 'home' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] text-left transition-colors cursor-pointer ${
              activeStage === 'home'
                ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <Home className="w-[18px] h-[18px] shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="block text-sm font-semibold leading-5 whitespace-nowrap truncate">
                Studio Home
              </span>
              <span
                className={`block text-xs leading-4 truncate ${
                  activeStage === 'home' ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                Overview &amp; to-dos
              </span>
            </div>
          </button>
          <button type="button" className="btn btn-primary mt-2 w-full justify-start gap-3" onClick={() => { onCloseMobile(); onSimple(); }}>
            <Zap className="size-4" /> Simple Button
          </button>
        </div>

        {/* Collapsible Active Production + 5-Stage Pipeline */}
        <div>
          <button
            type="button"
            data-testid="sidebar-active-production-toggle"
            aria-expanded={pipelineExpanded}
            aria-controls="sidebar-pipeline-stages"
            onClick={() => setPipelineExpanded((expanded) => !expanded)}
            className="w-full rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/75 hover:bg-[var(--color-surface-container)] px-3 py-2.5 text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="ember-overline text-[var(--color-on-surface-variant)]">
                Active production
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--color-on-surface-variant)] shrink-0">
                <span className="ember-data text-[11px] font-semibold">
                  {completedStagesCount}/5
                </span>
                {pipelineExpanded ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </span>
            </div>
            <p className="mt-1 text-sm font-semibold text-[var(--color-on-surface)] leading-5 line-clamp-2">
              <span className="ember-data text-[var(--color-primary-strong)] mr-1.5">
                #{activeTopic.topicCode}
              </span>
              {activeTopic.title}
            </p>
            <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] ember-data">
              {publishedCount}/{totalTopics} published · {activeRun?.format === 'rapid-30s' ? '30s Rapid' : '62–68s Master'}
            </p>
            <span className="mt-2.5 flex gap-1" aria-hidden="true">
              {STAGE_ITEMS.map(({ id }) => (
                <span key={id} className={`studio-track h-1.5 flex-1 rounded-full ${
                  typeof id === 'number' && stageCompletion[id] ? 'bg-[var(--color-success)]' : ''
                }`} />
              ))}
            </span>
          </button>

          {pipelineExpanded && (
            <div
              id="sidebar-pipeline-stages"
              data-testid="sidebar-pipeline-stages"
              className="mt-2 ml-1.5 pl-1.5 border-l border-[var(--color-outline-variant)] space-y-1"
            >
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
                    className={`w-full flex items-center gap-2 px-2 py-2 rounded-[var(--radius-md)] text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                        : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[13px] font-semibold leading-5 whitespace-nowrap truncate">
                          <span className="ember-data text-[11px] mr-1">
                            {item.indexLabel}
                          </span>
                          {item.label}
                        </span>
                        {isReady && item.id !== 1 && (
                          <span className="ember-badge ember-badge-success min-h-[18px] px-1.5 text-[10px] shrink-0">
                            Done
                          </span>
                        )}
                      </div>
                      <p
                        className={`text-xs leading-4 truncate ${
                          isActive ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                        }`}
                      >
                        {item.subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="pt-4 mt-4 border-t border-[var(--color-outline-variant)] space-y-1">
          <p className="px-3 pb-1.5 ember-overline text-[var(--color-on-surface-variant)]">
            Library & performance
          </p>
          <button
            type="button"
            onClick={() => {
              onSelectStage('calendar');
              onCloseMobile();
            }}
            aria-current={activeStage === 'calendar' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] text-left transition-colors cursor-pointer ${
              activeStage === 'calendar'
                ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <Calendar className="w-[18px] h-[18px] shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold leading-5 whitespace-nowrap truncate">
                  Schedule &amp; Calendar
                </span>
                {overdueCount > 0 ? (
                  <span className="ember-badge ember-badge-error ember-data min-h-[20px] px-1.5 text-[11px] shrink-0">
                    {overdueCount}
                  </span>
                ) : scheduledCount > 0 ? (
                  <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px] shrink-0">
                    {scheduledCount}
                  </span>
                ) : null}
              </div>
              <span
                className={`block text-xs leading-4 truncate ${
                  activeStage === 'calendar' ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                Plan, sync &amp; timeliness
              </span>
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectStage('catalogue');
              onCloseMobile();
            }}
            aria-current={activeStage === 'catalogue' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] text-left transition-colors cursor-pointer ${
              activeStage === 'catalogue'
                ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <Clapperboard className="w-[18px] h-[18px] shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold leading-5 whitespace-nowrap truncate">
                  Video Catalogue
                </span>
                {generatedCount > 0 && (
                  <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px] shrink-0">
                    {generatedCount}
                  </span>
                )}
              </div>
              <span
                className={`block text-xs leading-4 truncate ${
                  activeStage === 'catalogue' ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                Videos, masters &amp; publishing
              </span>
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectStage('analytics');
              onCloseMobile();
            }}
            aria-current={activeStage === 'analytics' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] text-left transition-colors cursor-pointer ${
              activeStage === 'analytics'
                ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <BarChart3 className="w-[18px] h-[18px] shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="block text-sm font-semibold leading-5 whitespace-nowrap truncate">
                Analytics
              </span>
              <span
                className={`block text-xs leading-4 truncate ${
                  activeStage === 'analytics' ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                Retention, charts &amp; monetization
              </span>
            </div>
          </button>
        </div>

        <div className="pt-4 mt-4 border-t border-[var(--color-outline-variant)]">
          <p className="px-3 pb-1.5 ember-overline text-[var(--color-on-surface-variant)]">
            Reference & governance
          </p>
          <button
            type="button"
            onClick={() => {
              onSelectStage('playbook');
              onCloseMobile();
            }}
            aria-current={activeStage === 'playbook' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] text-left transition-colors cursor-pointer ${
              activeStage === 'playbook'
                ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <BookOpen className="w-[18px] h-[18px] shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="block text-sm font-semibold leading-5 whitespace-nowrap truncate">
                Playbook & QA Rules
              </span>
              <span
                className={`block text-xs leading-4 truncate ${
                  activeStage === 'playbook' ? 'opacity-85' : 'text-[var(--color-on-surface-variant)]'
                }`}
              >
                Prompts, ban list & A/B tests
              </span>
            </div>
          </button>
        </div>
      </nav>

      {/* Desktop Project Bundle Actions */}
      {canTransferWorkspace && (
      <div className="p-3 border-t border-[var(--color-outline-variant)] shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onExportWorkspace}
            className="btn btn-outline btn-sm flex-1"
          >
            <Download className="size-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn btn-outline btn-sm flex-1"
          >
            <Upload className="size-3.5" />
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
      )}
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-screen sticky top-0">{content}</aside>
      {mobileOpen && (
        <div
          ref={drawerRef}
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div className="relative z-10 h-full shadow-[var(--shadow-3)]">{content}</div>
          <button
            type="button"
            aria-label="Dismiss navigation drawer"
            onClick={onCloseMobile}
            className="flex-1 ember-modal-scrim"
          />
        </div>
      )}
    </>
  );
}
