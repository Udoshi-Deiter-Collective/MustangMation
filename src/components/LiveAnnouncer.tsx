import { useEffect, useRef, useState } from 'react';
import { subscribeAnnouncements } from '../utils/announce';
import type { Politeness } from '../utils/announce';

const CLEAR_AFTER_MS = 7000;

/**
 * Always-mounted polite and assertive regions (empty at rest). Roles imply the live
 * behaviour, so no aria-live attribute is set. Rendered as text children only.
 */
export function LiveAnnouncer() {
  const [text, setText] = useState<Record<Politeness, string>>({ polite: '', assertive: '' });
  const timers = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const pending = timers.current;
    const schedule = (key: string, fn: () => void, ms: number) => {
      const existing = pending.get(key);
      if (existing !== undefined) window.clearTimeout(existing);
      pending.set(key, window.setTimeout(fn, ms));
    };
    const unsubscribe = subscribeAnnouncements((a) => {
      // Blank first so an identical later message is re-read by assistive technology.
      setText((prev) => ({ ...prev, [a.politeness]: '' }));
      const frame = window.requestAnimationFrame(() => {
        setText((prev) => ({ ...prev, [a.politeness]: a.message }));
      });
      schedule(`frame-${a.politeness}`, () => window.cancelAnimationFrame(frame), 1000);
      schedule(a.politeness, () => setText((prev) => ({ ...prev, [a.politeness]: '' })), CLEAR_AFTER_MS);
    });
    return () => {
      unsubscribe();
      for (const handle of pending.values()) window.clearTimeout(handle);
      pending.clear();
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
