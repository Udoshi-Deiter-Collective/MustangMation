import { useEffect, useState } from 'react';
import type { VisualStyle } from '../types/visualStyle';
import { toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { fetchVisualStyles } from '../utils/visualStylesApi';

export interface VisualStyles {
  /** Null until loaded. */
  styles: VisualStyle[] | null;
  busy: boolean;
  error: ErrorNotice | null;
  /** Runs one change and shows the list the server answers with; false when it failed. */
  save: (work: () => Promise<VisualStyle[]>, fallback: string) => Promise<boolean>;
}

export function useVisualStyles(): VisualStyles {
  const [styles, setStyles] = useState<VisualStyle[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);

  useEffect(() => {
    let active = true;
    fetchVisualStyles().then((next) => { if (active) setStyles(next); })
      .catch((err: unknown) => { if (active) setError(toErrorNotice(err, 'Could not load your styles.')); });
    return () => { active = false; };
  }, []);

  async function save(work: () => Promise<VisualStyle[]>, fallback: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setStyles(await work());
      return true;
    } catch (err) {
      setError(toErrorNotice(err, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { styles, busy, error, save };
}
