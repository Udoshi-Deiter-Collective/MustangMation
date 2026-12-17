export type SessionEndedReason = 'SESSION_ENDED' | 'ACCOUNT_DISABLED';

type EndedListener = (reason: SessionEndedReason) => void;
type ForbiddenListener = (correlationId?: string) => void;

const endedListeners = new Set<EndedListener>();
const forbiddenListeners = new Set<ForbiddenListener>();

// One throwing listener must never break the request that triggered the event.
function safeCall(fn: () => void): void {
  try {
    fn();
  } catch {
    /* listener failure is isolated */
  }
}

export function emitSessionEnded(reason: SessionEndedReason): void {
  for (const listener of [...endedListeners]) safeCall(() => listener(reason));
}

export function onSessionEnded(fn: EndedListener): () => void {
  endedListeners.add(fn);
  return () => {
    endedListeners.delete(fn);
  };
}

export function emitForbidden(correlationId?: string): void {
  for (const listener of [...forbiddenListeners]) safeCall(() => listener(correlationId));
}

export function onForbidden(fn: ForbiddenListener): () => void {
  forbiddenListeners.add(fn);
  return () => {
    forbiddenListeners.delete(fn);
  };
}
