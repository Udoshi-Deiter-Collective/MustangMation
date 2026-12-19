import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'video[controls]',
  'audio[controls]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

interface UseFocusTrapOptions {
  active: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onEscape: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  lockScroll?: boolean;
  /**
   * While true the trap ignores keys and leaves focus alone, e.g. while a dialog opened from inside it runs its own trap.
   * Both traps listen on window, so an active outer trap would pull Tab back out of the inner dialog.
   */
  paused?: boolean;
  /** Read when the trap closes; return false to leave focus where the user put it (e.g. after a click outside). */
  shouldRestoreFocus?: () => boolean;
  /** Where focus goes on close when the opener is gone (e.g. a row that was removed); never leave focus on body. */
  restoreFallbackRef?: RefObject<HTMLElement | null>;
  /** While it returns true Escape is swallowed (not forwarded to onEscape); Tab still cycles. */
  isBusy?: () => boolean;
}

/**
 * Traps keyboard Tab cycling inside a modal or drawer, closes on Escape,
 * locks document scroll, and restores focus to the triggering element on close.
 */
export function useFocusTrap({
  active,
  containerRef,
  onEscape,
  initialFocusRef,
  lockScroll = true,
  paused = false,
  shouldRestoreFocus,
  restoreFallbackRef,
  isBusy,
}: UseFocusTrapOptions): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const shouldRestoreRef = useRef(shouldRestoreFocus);
  shouldRestoreRef.current = shouldRestoreFocus;
  const fallbackRef = useRef(restoreFallbackRef);
  fallbackRef.current = restoreFallbackRef;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  useEffect(() => {
    if (!active) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = lockScroll ? document.body.style.overflow : '';
    if (lockScroll) {
      document.body.style.overflow = 'hidden';
    }

    const frame = requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const target = initialFocusRef?.current ?? getFocusableElements(container)[0] ?? container;
      if (target === container && !container.hasAttribute('tabindex')) {
        container.setAttribute('tabindex', '-1');
      }
      target.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (pausedRef.current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (isBusyRef.current?.()) return;
        onEscapeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeEl = document.activeElement;

      if (!container.contains(activeEl)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && activeEl === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeEl === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
      if (lockScroll) {
        document.body.style.overflow = prevOverflow;
      }
      const restore = shouldRestoreRef.current?.() ?? true;
      if (!restore) return;
      if (previouslyFocused && document.contains(previouslyFocused)) {
        requestAnimationFrame(() => previouslyFocused.focus());
      } else {
        const fallback = fallbackRef.current;
        requestAnimationFrame(() => {
          const el = fallback?.current;
          if (el?.isConnected) el.focus();
        });
      }
    };
  }, [active, containerRef, initialFocusRef, lockScroll]);
}
