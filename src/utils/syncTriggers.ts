import { OUTBOX_HEARTBEAT_MS } from './syncOutbox';
import type { WorkspaceSync } from './workspaceSync';

export const REFRESH_INTERVAL_MS = 12000;

type SyncHandle = Pick<WorkspaceSync, 'refresh' | 'flush' | 'heartbeat' | 'release' | 'shouldWarnBeforeLeaving'>;

/**
 * Wires the engine to the page: background refresh while visible (D-08), refresh + send on focus/online, an immediate
 * send when the tab is hidden, a storage heartbeat so other tabs know this page is alive, release of the stored
 * outbox when the page goes away, and a leave-page warning while changes are unsaved.
 */
export function attachBrowserTriggers(
  sync: SyncHandle,
  win: Pick<Window, 'addEventListener' | 'removeEventListener' | 'setInterval' | 'clearInterval'>,
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
): () => void {
  let interval: number | null = null;
  const stopInterval = () => {
    if (interval !== null) win.clearInterval(interval);
    interval = null;
  };
  const startInterval = () => {
    if (interval !== null) return;
    interval = win.setInterval(() => void sync.refresh(), REFRESH_INTERVAL_MS);
  };
  const heartbeat = win.setInterval(() => void sync.heartbeat(), OUTBOX_HEARTBEAT_MS);
  const onFocus = () => void sync.refresh();
  const onOnline = () => {
    void sync.refresh();
    void sync.flush();
  };
  const onVisibility = () => {
    if (doc.visibilityState === 'visible') {
      void sync.refresh();
      startInterval();
    } else {
      stopInterval();
      void sync.flush();
    }
  };
  const onPageHide = (event: Event) => {
    // A page kept in the back/forward cache may come back; only a page that is really gone hands its outbox over.
    if ((event as PageTransitionEvent).persisted) return;
    sync.release();
  };
  const onBeforeUnload = (event: Event) => {
    if (!sync.shouldWarnBeforeLeaving()) return;
    void sync.flush();
    event.preventDefault();
    // Older browsers show the leave-page prompt only when returnValue is set.
    (event as BeforeUnloadEvent).returnValue = '';
  };
  win.addEventListener('focus', onFocus);
  win.addEventListener('online', onOnline);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('beforeunload', onBeforeUnload);
  doc.addEventListener('visibilitychange', onVisibility);
  if (doc.visibilityState === 'visible') startInterval();
  return () => {
    stopInterval();
    win.clearInterval(heartbeat);
    win.removeEventListener('focus', onFocus);
    win.removeEventListener('online', onOnline);
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('beforeunload', onBeforeUnload);
    doc.removeEventListener('visibilitychange', onVisibility);
  };
}
