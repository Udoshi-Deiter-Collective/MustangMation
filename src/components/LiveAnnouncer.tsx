import { useEffect, useState } from 'react';
import { subscribeAnnouncements } from '../utils/announce';
import type { Politeness } from '../utils/announce';
import { createAnnouncementQueue } from '../utils/announceQueue';

/**
 * Always-mounted polite and assertive regions (empty at rest). Roles imply the live
 * behaviour, so no aria-live attribute is set. Rendered as text children only.
 * Messages go through a per-politeness queue so two distinct messages in one tick are both spoken.
 */
export function LiveAnnouncer() {
  const [text, setText] = useState<Record<Politeness, string>>({ polite: '', assertive: '' });

  useEffect(() => {
    const queue = createAnnouncementQueue(
      (politeness, value) => setText((prev) => ({ ...prev, [politeness]: value })),
      { setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: (h) => window.clearTimeout(h as number) },
    );
    const unsubscribe = subscribeAnnouncements((a) => queue.push(a.politeness, a.message));
    return () => {
      unsubscribe();
      queue.dispose();
    };
  }, []);

  return (
    <>
      <div role="status" data-testid="live-polite" className="sr-only">
        {text.polite}
      </div>
      <div role="alert" data-testid="live-assertive" className="sr-only">
        {text.assertive}
      </div>
    </>
  );
}
