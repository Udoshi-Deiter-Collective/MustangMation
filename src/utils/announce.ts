export type Politeness = 'polite' | 'assertive';

export interface Announcement {
  id: number;
  message: string;
  politeness: Politeness;
}

export const ANNOUNCE_DEDUP_MS = 2000;
const MAX_LENGTH = 300;

type Listener = (announcement: Announcement) => void;

const listeners = new Set<Listener>();
const last = new Map<Politeness, { message: string; at: number }>();
let nextId = 1;

/**
 * Single entry point for screen-reader announcements. Identical messages at the same
 * politeness within ANNOUNCE_DEDUP_MS are spoken once, so two components reporting the
 * same event cannot double-speak it. A user-triggered repeat (e.g. re-submitting an invalid form) passes
 * allowRepeat so the same error is spoken again.
 */
export function announce(
  message: string,
  politeness: Politeness = 'polite',
  now: number = Date.now(),
  opts: { allowRepeat?: boolean } = {},
): void {
  const text = message.trim().slice(0, MAX_LENGTH);
  if (text === '') return;
  const previous = last.get(politeness);
  if (!opts.allowRepeat && previous !== undefined && previous.message === text && now - previous.at < ANNOUNCE_DEDUP_MS) return;
  last.set(politeness, { message: text, at: now });
  const announcement: Announcement = { id: nextId++, message: text, politeness };
  for (const listener of listeners) listener(announcement);
}

export function subscribeAnnouncements(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetAnnouncerForTests(): void {
  listeners.clear();
  last.clear();
  nextId = 1;
}
