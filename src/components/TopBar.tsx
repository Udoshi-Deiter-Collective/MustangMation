import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  HelpCircle,
  ListChecks,
  Loader2,
  LogOut,
  Moon,
  Search,
  Settings2,
  Sun,
  UserRound,
  X,
} from 'lucide-react';
import type { PipelineStage, TopicItem } from '../types/pipeline';
import { TERMINAL_JOB_STATES } from '../types/jobs';
import { useJobs, useJobTransitions } from '../hooks/useJobs';
import { announce } from '../utils/announce';
import { announcementPoliteness, announcementText, jobStartedText } from '../utils/jobFormat';
import { detectStartedJobs } from '../utils/startedJobs';
import { jobsStore } from '../utils/jobsStore';
import { useTheme } from '../utils/theme';
import { useFocusTrap } from '../utils/useFocusTrap';
import { useOptionalSessionUser } from './SessionUserContext';
import { JobsTray } from './JobsTray';

import { ProductionSearch, useSearchShortcut } from '../campaign/Search';
import type { Production, Page } from '../campaign/studio';

interface TopBarProps {
  production: Production;
  goToCampaignPage: (page: Page) => void;
  showActiveBrief: boolean;
  activeStage: PipelineStage;
  activeTopic: TopicItem;
  isAutopilotRunning: boolean;
  hasActiveWork?: boolean;
  autopilotLabel: string;
  onOpenAdmin: () => void;
  onOpenAccount?: () => void;
  onOpenTopic: (topicId: number) => void;
  onOpenOnboarding?: () => void;
  onSignOut: () => Promise<void>;
}

const STAGE_TITLES: Record<PipelineStage, string> = {
  home: 'Studio Home',
  1: 'Stage 1 · The List',
  2: 'Stage 2 · AI Script Writer',
  3: 'Stage 3 · AI Animator',
  4: 'Stage 4 · Video Producer',
  5: 'Stage 5 · Publisher & Monitor',
  calendar: 'Schedule & Calendar',
  catalogue: 'Video Catalogue',
  analytics: 'Analytics',
  playbook: 'Retention Playbook & QA Rules',
};

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function TopBar({
  production,
  goToCampaignPage,
  showActiveBrief,
  activeStage,
  activeTopic,
  isAutopilotRunning,
  hasActiveWork = false,
  autopilotLabel,
  onOpenAdmin,
  onOpenAccount,
  onOpenTopic,
  onOpenOnboarding,
  onSignOut,
}: TopBarProps) {
  const user = useOptionalSessionUser();
  const [search, setSearch] = useSearchShortcut();
  const [menuOpen, setMenuOpen] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);
  // null until the store has loaded its first snapshot, so jobs already running at load are not announced as new.
  const seenRunning = useRef<Set<string> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const jobsState = useJobs();
  useJobTransitions((transition) => {
    if (user === null || transition.job.createdBy.userId !== user.id) return;
    if (!TERMINAL_JOB_STATES.includes(transition.to)) return;
    announce(announcementText(transition.job), announcementPoliteness(transition.job));
  });
  useEffect(() => {
    if (user === null) return;
    const running = jobsState.active.filter((job) => job.state === 'running' && job.createdBy.userId === user.id);
    const result = detectStartedJobs(seenRunning.current, jobsState.loaded, running.map((job) => job.id));
    seenRunning.current = result.seen;
    for (const job of running) if (result.started.includes(job.id)) announce(jobStartedText(job), 'polite');
  }, [jobsState.active, jobsState.loaded, user]);

  const activeJobs = jobsState.active.length;
  const attentionJobs = jobsState.unseenAttention;
  const jobsLabel =
    attentionJobs > 0
      ? `Jobs: ${attentionJobs} need attention`
      : activeJobs > 0
        ? `Jobs: ${activeJobs} active`
        : 'Jobs: none active';
  const jobsShown = attentionJobs > 0 ? attentionJobs : activeJobs;
  const jobsDisplay = jobsShown > 99 ? '99+' : String(jobsShown);

  const { theme, toggleTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const logoutDialogRef = useRef<HTMLDivElement>(null);
  const cancelLogoutRef = useRef<HTMLButtonElement>(null);

  // The dialog can open from the account menu item, which unmounts, so the trap's own restore has no live opener.
  const closeLogoutDialog = () => {
    setConfirmLogoutOpen(false);
    requestAnimationFrame(() => menuTriggerRef.current?.focus());
  };

  useFocusTrap({
    active: confirmLogoutOpen,
    containerRef: logoutDialogRef,
    onEscape: closeLogoutDialog,
    initialFocusRef: cancelLogoutRef,
  });

  const performSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
      closeLogoutDialog();
    }
  };

  const handleSignOutClick = () => {
    if (signingOut) return;
    if (isAutopilotRunning || hasActiveWork) {
      setConfirmLogoutOpen(true);
      return;
    }
    void performSignOut();
  };

  const openJobsTray = () => {
    setMenuOpen(false);
    jobsStore.markAttentionSeen();
    setJobsOpen(true);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    items()[0]?.focus();
    const onPointer = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !menuTriggerRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
        return;
      }
      if (event.key === 'Tab') {
        // Leaving the menu with Tab closes it; focus continues naturally from where Tab lands.
        setMenuOpen(false);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const list = items();
      if (list.length === 0) return;
      const index = list.indexOf(document.activeElement as HTMLElement);
      const nextIndex = event.key === 'ArrowDown' ? (index + 1) % list.length : (index - 1 + list.length) % list.length;
      list[nextIndex].focus();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-30 h-16 bg-[var(--color-surface)] border-b border-[var(--color-outline-variant)] px-4 sm:px-6 lg:px-8 xl:px-10 flex items-center justify-between gap-3 transition-shadow ${
        scrolled ? 'shadow-[var(--shadow-2)]' : ''
      }`}
    >
      {/* Breadcrumb trail */}
      <div className="flex items-center gap-3 min-w-0">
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
          {showActiveBrief && typeof activeStage === 'number' && (
            <>
              <span className="text-[var(--color-outline)] hidden md:inline" aria-hidden="true">
                ·
              </span>
              <span className="text-[var(--color-on-surface-variant)] truncate hidden md:inline max-w-[320px]">
                <span className="ember-data font-medium text-[var(--color-on-surface)] mr-1.5">
                  #{activeTopic.topicCode}
                </span>
                {activeTopic.title}
              </span>
            </>
          )}
        </nav>
      </div>

      {/* Studio toolbar: Help, Theme toggle, and consolidated User dropdown */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {isAutopilotRunning && autopilotLabel && (
          <span className="hidden sm:inline-flex ember-badge ember-badge-brand ember-data">
            <Loader2 className="size-3 animate-spin" />
            {autopilotLabel}
          </span>
        )}

        <button
          type="button"
          aria-label="Search Verio Forge"
          aria-keyshortcuts="Control+k Meta+k"
          title="Search Verio Forge (Ctrl or ⌘ + K)"
          onClick={() => setSearch(true)}
          className="btn-icon border border-[var(--color-outline-variant)]"
        >
          <Search className="size-4" />
        </button>
        {search && <ProductionSearch production={production} close={() => setSearch(false)} go={goToCampaignPage} />}

        {onOpenOnboarding && (
          <button
            type="button"
            onClick={onOpenOnboarding}
            aria-label="Open onboarding guide"
            title="Quick-start onboarding guide"
            className="btn-icon border border-[var(--color-outline-variant)]"
          >
            <HelpCircle className="size-4" />
          </button>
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

        {user && (
          <div className="relative">
            <button
              ref={menuTriggerRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => {
                setJobsOpen(false);
                setMenuOpen((open) => !open);
              }}
              className="btn btn-outline pl-2 pr-2.5 sm:pr-3 gap-2"
            >
              <span
                aria-hidden="true"
                className="w-6 h-6 rounded-full bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] text-[11px] font-bold flex items-center justify-center shrink-0"
              >
                {initialsOf(user.displayName)}
              </span>
              {/* The button is named by its content, so the job count below is part of the name. */}
              <span className="sr-only">{`Account: ${user.displayName}`}</span>
              <span aria-hidden="true" className="hidden sm:inline max-w-[160px] truncate">
                {user.displayName}
              </span>
              {jobsShown > 0 && (
                <span
                  data-testid="user-menu-jobs-badge"
                  aria-label={jobsLabel}
                  title={jobsLabel}
                  className={`ember-badge min-h-[18px] px-1.5 text-[11px] tabular-nums ${
                    attentionJobs > 0 ? 'ember-badge-warning' : 'ember-badge-info'
                  }`}
                >
                  {jobsDisplay}
                </span>
              )}
              <ChevronDown
                aria-hidden="true"
                className={`size-3.5 text-[var(--color-on-surface-variant)] transition-transform ${
                  menuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {menuOpen && (
              <div
                ref={menuRef}
                role="menu"
                aria-label="Account menu"
                className="absolute right-0 top-full mt-2 w-64 z-40 rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] shadow-[var(--shadow-3)] p-1.5"
              >
                {/* Profile header */}
                <div className="px-3 py-2.5 mb-1 border-b border-[var(--color-outline-variant)] flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="w-8 h-8 rounded-full bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] text-xs font-bold flex items-center justify-center shrink-0"
                  >
                    {initialsOf(user.displayName)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-[var(--color-on-surface)] truncate">
                        {user.displayName}
                      </p>
                      <span
                        className={`ember-badge min-h-[18px] px-1.5 text-[10px] shrink-0 ${
                          user.role === 'admin' ? 'ember-badge-brand' : 'ember-badge-neutral'
                        }`}
                      >
                        {user.role === 'admin' ? 'Admin' : 'Editor'}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--color-on-surface-variant)] truncate mt-0.5">
                      {user.email}
                    </p>
                  </div>
                </div>

                {/* Jobs */}
                <button
                  type="button"
                  role="menuitem"
                  data-testid="menu-jobs-item"
                  aria-label={jobsLabel}
                  className="w-full flex items-center justify-between gap-2 text-left text-sm px-3 py-2 rounded-[var(--radius-lg)] text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-low)] focus-visible:bg-[var(--color-surface-container-low)] transition-colors cursor-pointer"
                  onClick={openJobsTray}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <ListChecks className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
                    <span className="truncate">Background jobs</span>
                  </span>
                  {jobsShown > 0 ? (
                    <span
                      className={`ember-badge min-h-[18px] px-1.5 text-[11px] tabular-nums shrink-0 ${
                        attentionJobs > 0 ? 'ember-badge-warning' : 'ember-badge-info'
                      }`}
                    >
                      {jobsDisplay}
                    </span>
                  ) : (
                    <span className="text-xs text-[var(--color-on-surface-variant)] shrink-0">Idle</span>
                  )}
                </button>

                {/* Deny by default: no known user or non-admin means no Admin item (IN-C02). */}
                {user.role === 'admin' && (
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full flex items-center gap-2.5 text-left text-sm px-3 py-2 rounded-[var(--radius-lg)] text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-low)] focus-visible:bg-[var(--color-surface-container-low)] transition-colors cursor-pointer"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAdmin();
                    }}
                  >
                    <Settings2 className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
                    <span>Admin</span>
                  </button>
                )}

                {onOpenAccount && (
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full flex items-center gap-2.5 text-left text-sm px-3 py-2 rounded-[var(--radius-lg)] text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-low)] focus-visible:bg-[var(--color-surface-container-low)] transition-colors cursor-pointer"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAccount();
                    }}
                  >
                    <UserRound className="size-4 text-[var(--color-on-surface-variant)] shrink-0" aria-hidden="true" />
                    <span>Account settings</span>
                  </button>
                )}

                <div role="separator" className="my-1.5 border-t border-[var(--color-outline-variant)]" />

                <button
                  type="button"
                  role="menuitem"
                  disabled={signingOut}
                  aria-busy={signingOut}
                  className="w-full flex items-center gap-2.5 text-left text-sm px-3 py-2 rounded-[var(--radius-lg)] text-[var(--color-error)] hover:bg-[var(--color-error-container)]/35 focus-visible:bg-[var(--color-error-container)]/35 transition-colors cursor-pointer disabled:opacity-50"
                  onClick={() => {
                    setMenuOpen(false);
                    handleSignOutClick();
                  }}
                >
                  {signingOut ? (
                    <Loader2 className="size-4 animate-spin shrink-0" aria-hidden="true" />
                  ) : (
                    <LogOut className="size-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
                </button>
              </div>
            )}

            <JobsTray
              open={jobsOpen}
              onClose={() => setJobsOpen(false)}
              anchorRef={menuTriggerRef}
              onOpenTopic={onOpenTopic}
            />
          </div>
        )}
      </div>

      {confirmLogoutOpen && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="confirm-logout-title"
          aria-describedby="confirm-logout-desc"
          className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
        >
          <div ref={logoutDialogRef} className="ember-modal w-full max-w-[440px] space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="size-5 text-[var(--color-error)] shrink-0" />
                <h2
                  id="confirm-logout-title"
                  className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
                >
                  Sign out during active work?
                </h2>
              </div>
              <button
                type="button"
                onClick={closeLogoutDialog}
                aria-label="Close confirmation"
                className="btn-icon btn-icon-sm shrink-0"
              >
                <X className="size-4" />
              </button>
            </div>
            <p id="confirm-logout-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
              A pipeline generation step is currently running. Signing out ends your session immediately and may interrupt unsaved progress.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                ref={cancelLogoutRef}
                type="button"
                onClick={closeLogoutDialog}
                className="btn btn-outline"
              >
                Stay signed in
              </button>
              <button
                type="button"
                disabled={signingOut}
                aria-busy={signingOut}
                onClick={() => void performSignOut()}
                className="btn btn-destructive"
              >
                {signingOut ? 'Signing out…' : 'Sign out anyway'}
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
