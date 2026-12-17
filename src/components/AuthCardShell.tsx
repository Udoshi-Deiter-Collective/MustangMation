import type { ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../utils/theme';
import { StudioLoginBackground } from './StudioLoginBackground';

export function AuthCardShell({ children }: { children: ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <main className="relative grid min-h-dvh place-items-center bg-[var(--color-background)] p-4 text-[var(--color-on-surface)] sm:p-8">
      <StudioLoginBackground />
      <div className="fixed top-4 right-4 z-10">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="btn-icon border border-[var(--color-outline-variant)] bg-[var(--color-surface)]"
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
      </div>

      <div className="relative grid w-full max-w-[880px] overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] shadow-[var(--shadow-3)] backdrop-blur-sm md:grid-cols-[1fr_1.08fr]">
        <div className="flex items-center gap-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/90 p-6 md:min-h-[480px] md:flex-col md:justify-center md:border-b-0 md:border-r md:p-12 md:text-center">
          <div className="h-14 w-14 md:h-36 md:w-36 shrink-0 overflow-hidden rounded-[var(--radius-2xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] shadow-[var(--shadow-1)]">
            <img
              src="/assets/aistudio/mustangmation_0fe0acca.png"
              alt="MustangMation Studio emblem"
              className="h-full w-full object-cover"
            />
          </div>
          <div>
            <p className="text-xl md:text-[24px] md:leading-[32px] font-semibold tracking-[-0.01em] text-[var(--color-on-surface)]">
              MustangMation Studio
            </p>
            <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
              Comprehensive short-form video pipeline
            </p>
          </div>
        </div>
        <div className="content-center bg-[var(--color-surface)]/90 p-6 sm:p-8 md:p-12">{children}</div>
      </div>
    </main>
  );
}
