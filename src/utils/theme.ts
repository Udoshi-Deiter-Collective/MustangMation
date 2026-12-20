import { useCallback, useEffect, useState } from 'react';

export type StudioTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'mustangmation_studio_theme_v1';
const THEME_EVENT = 'mustangmation-theme-change';

function readStoredTheme(): StudioTheme | null {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function getSystemTheme(): StudioTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getResolvedTheme(): StudioTheme {
  return readStoredTheme() ?? getSystemTheme();
}

export function applyThemeToDocument(theme: StudioTheme | null): void {
  if (typeof document === 'undefined') return;
  if (theme) {
    document.documentElement.dataset.theme = theme;
  } else {
    delete document.documentElement.dataset.theme;
  }
  const resolved = theme ?? getSystemTheme();
  document.documentElement.classList.toggle('dark', resolved === 'dark');
}

/**
 * Runs synchronously at module startup (bundled inside script-src 'self')
 * so a persisted user override applies before first paint without an inline script.
 */
export function initTheme(): StudioTheme {
  const stored = readStoredTheme();
  applyThemeToDocument(stored);
  return stored ?? getSystemTheme();
}

export function useTheme() {
  const [theme, setThemeState] = useState<StudioTheme>(() => getResolvedTheme());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleMediaChange = (event: MediaQueryListEvent) => {
      if (!readStoredTheme()) {
        applyThemeToDocument(null);
        setThemeState(event.matches ? 'dark' : 'light');
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const stored = readStoredTheme();
      applyThemeToDocument(stored);
      setThemeState(stored ?? getSystemTheme());
    };
    const handleCustom = () => {
      setThemeState(getResolvedTheme());
    };
    media.addEventListener('change', handleMediaChange);
    window.addEventListener('storage', handleStorage);
    window.addEventListener(THEME_EVENT, handleCustom);
    return () => {
      media.removeEventListener('change', handleMediaChange);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(THEME_EVENT, handleCustom);
    };
  }, []);

  const setTheme = useCallback((next: StudioTheme) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Fall back to in-memory theme state if storage is unavailable.
    }
    applyThemeToDocument(next);
    setThemeState(next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(THEME_EVENT));
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  }, [theme, setTheme]);

  return { theme, setTheme, toggleTheme };
}
