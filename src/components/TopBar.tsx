import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, HelpCircle, Menu, Play, Loader2, LogOut, Moon, Settings2, Sun, UserRound, X } from 'lucide-react';
import type { PipelineStage, TopicItem } from '../types/pipeline';
import { useTheme } from '../utils/theme';
import { useFocusTrap } from '../utils/useFocusTrap';
import { useOptionalSessionUser } from './SessionUserContext';
import { JobsIndicator } from './JobsIndicator';

interface TopBarProps {
  activeStage: PipelineStage;
  activeTopic: TopicItem;
  isAutopilotRunning: boolean;
  hasActiveWork?: boolean;
  autopilotLabel: string;
  onRunAutopilot: () => void;
  onOpenMobileMenu: () => void;
  onOpenAdmin: () => void;
  onOpenAccount?: () => void;
  onOpenTopic: (topicId: number) => void;
  onOpenOnboarding?: () => void;
  onSignOut: () => Promise<void>;
}

const STAGE_TITLES: Record<PipelineStage, string> = {
  1: 'Stage 1 · The List',
  2: 'Stage 2 · AI Script Writer',
  3: 'Stage 3 · AI Animator',
  4: 'Stage 4 · Video Producer',
  5: 'Stage 5 · Publisher & Monitor',
  catalogue: 'Video Catalogue',
  playbook: 'Retention Playbook & QA Rules',
};

export function TopBar({
  activeStage,
  activeTopic,
  isAutopilotRunning,
  hasActiveWork = false,
  autopilotLabel,
  onRunAutopilot,
  onOpenMobileMenu,
  onOpenAdmin,
  onOpenAccount,
  onOpenTopic,
  onOpenOnboarding,
  onSignOut,
}: TopBarProps) {
  const user = useOptionalSessionUser();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const { theme, toggleTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const logoutDialogRef = useRef<HTMLDivElement>(null);
  const cancelLogoutRef = useRef<HTMLButtonElement>(null);
  const signOutButtonRef = useRef<HTMLButtonElement>(null);

  // The dialog can open from the account menu item, which unmounts, so the trap's own restore has no live opener.
  const closeLogoutDialog = () => {
    setConfirmLogoutOpen(false);
    requestAnimationFrame(() => signOutButtonRef.current?.focus());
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
          {typeof activeStage === 'number' && (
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

      {/* Studio toolbar actions */}
      <div className="flex items-center gap-2 shrink-0">
        {isAutopilotRunning && autopilotLabel && (
          <span className="hidden sm:inline-flex ember-badge ember-badge-brand ember-data">
            <Loader2 className="size-3 animate-spin" />
            {autopilotLabel}
          </span>
        )}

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

        {/* Deny by default: no known user means no Admin button (IN-C02). */}
        {user?.role === 'admin' && (
          <button
            type="button"
            onClick={onOpenAdmin}
            aria-label="Admin"
            className="btn btn-outline px-3"
          >
            <Settings2 className="size-4" />
            <span className="hidden sm:inline">Admin</span>
          </button>
        )}

        {/* Secondary charcoal fill so the active stage owns the single Ember Orange primary CTA */}
        <button
          type="button"
          aria-label="Prepare episode"
          aria-busy={isAutopilotRunning}
          title="Generate script, storyboard, narration and metadata. Render the MP4 in Stage 4."
          onClick={onRunAutopilot}
          disabled={isAutopilotRunning}
          className="btn btn-secondary px-3 sm:px-4"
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

        <span
          aria-hidden="true"
          className="hidden sm:inline-block h-5 w-px bg-[var(--color-outline-variant)] mx-0.5"
        />

        {user && <JobsIndicator onOpenTopic={onOpenTopic} />}

        {user && (
          <div className="relative">
            <button
              ref={menuTriggerRef}
              type="button"
              aria-label={`Account: ${user.displayName}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
              className="btn btn-outline px-3"
            >
              <UserRound className="size-4" />
              <span className="hidden sm:inline">
                {user.displayName.length > 20 ? `${user.displayName.slice(0, 20)}…` : user.displayName}
              </span>
            </button>
            {menuOpen && (
              <div
                ref={menuRef}
                role="menu"
                aria-label="Account menu"
                className="absolute right-0 top-full mt-2 w-56 z-40 rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] shadow-[var(--shadow-2)] p-1.5"
              >
                <div className="px-3 py-2">
                  <span className={`ember-badge ${user.role === 'admin' ? 'ember-badge-brand' : 'ember-badge-neutral'}`}>
                    {user.role === 'admin' ? 'Admin' : 'Editor'}
                  </span>
                </div>
                {onOpenAccount && (
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full text-left text-sm px-3 py-2 rounded-[var(--radius-lg)] hover:bg-[var(--color-surface-container-low)] focus-visible:bg-[var(--color-surface-container-low)] cursor-pointer"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAccount();
                    }}
                  >
                    Account settings
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="w-full text-left text-sm px-3 py-2 rounded-[var(--radius-lg)] hover:bg-[var(--color-surface-container-low)] focus-visible:bg-[var(--color-surface-container-low)] cursor-pointer"
                  onClick={() => {
                    setMenuOpen(false);
                    handleSignOutClick();
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          ref={signOutButtonRef}
          onClick={handleSignOutClick}
          disabled={signingOut}
          aria-label="Sign out"
          aria-busy={signingOut}
          title="Sign out"
          className="btn btn-outline px-3"
        >
          {signingOut ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <LogOut className="size-4" />
          )}
          <span className="hidden sm:inline">
            {signingOut ? 'Signing out…' : 'Sign out'}
          </span>
        </button>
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
