import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Moon, Play, Sun, X } from 'lucide-react';
import { useTheme } from '../utils/theme';
import { MustangLoginSwirl } from './MustangLoginSwirl';
import { ConceptFilm } from '../overview/ConceptFilm';
import './studio-login.css';

const SHOWCASE_SCENES = [
  {
    src: '/overview/fender-mustang.webp',
    alt: 'Translucent red Fender Mustang suspended in a wave of ember light',
    kicker: '1080 × 1920 · 30 FPS',
    headline: 'From one question',
    accent: 'to a finished cut.',
  },
  {
    src: '/overview/mustang-body.webp',
    alt: 'Close-up of the translucent red Mustang body and ivory pickguard',
    kicker: 'SCRIPT · STORYBOARD · CRITIC',
    headline: 'AI direction,',
    accent: 'your final call.',
  },
  {
    src: '/overview/mustang-strings.webp',
    alt: 'Macro view of the Mustang chrome bridge, glowing strings and pickup',
    kicker: '11 MEASURED FILE CHECKS',
    headline: 'Broadcast-ready',
    accent: 'on every export.',
  },
] as const;

const PIPELINE_STAGES = [
  ['01', 'Topics'],
  ['02', 'Script'],
  ['03', 'Storyboard'],
  ['04', '9:16 Master'],
  ['05', 'Publish'],
] as const;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AuthCardShell({ children }: { children: ReactNode }) {
  const { theme, toggleTheme } = useTheme();
  const [motionPaused, setMotionPaused] = useState<boolean>(prefersReducedMotion);
  const [sceneIndex, setSceneIndex] = useState(0);
  const [demoOpen, setDemoOpen] = useState(false);
  const [accessHelpOpen, setAccessHelpOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (motionPaused || demoOpen) return;
    const timer = window.setInterval(() => {
      setSceneIndex((current) => (current + 1) % SHOWCASE_SCENES.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [motionPaused, demoOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (demoOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [demoOpen]);

  const shiftScene = (delta: number) => {
    setSceneIndex((current) => (current + delta + SHOWCASE_SCENES.length) % SHOWCASE_SCENES.length);
  };

  return (
    <main className="mm-auth-page">
      <MustangLoginSwirl paused={motionPaused || demoOpen} />

      <div className="mm-auth-top-controls">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="mm-auth-theme-btn"
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
      </div>

      <section className="mm-auth-shell" aria-label="MustangMation Studio sign-in">
        <div className="mm-auth-card">
          <div className="mm-auth-card__body">{children}</div>

          <div className="mm-auth-footer">
            <a href="/" className="mm-auth-btn mm-auth-btn--soft w-full">
              <span>Explore MustangMation Overview</span>
              <ArrowUpRight className="size-4" aria-hidden="true" />
            </a>

            <div className="mm-auth-links">
              <button
                type="button"
                className="mm-auth-text-btn"
                aria-expanded={accessHelpOpen}
                onClick={() => setAccessHelpOpen((prev) => !prev)}
              >
                Need studio access?
              </button>
              <button
                type="button"
                className="mm-auth-text-btn"
                onClick={() => setMotionPaused((prev) => !prev)}
              >
                {motionPaused ? 'Play background motion' : 'Pause background motion'}
              </button>
            </div>
            {accessHelpOpen && (
              <p className="mm-auth-access-note" role="status">
                MustangMation Studio is in an invite-only beta. Ask a studio administrator to send
                you a personal setup link, then sign in here.
              </p>
            )}
          </div>
        </div>

        <section className="mm-auth-showcase" aria-label="MustangMation brand showcase">
          <div className="mm-auth-showcase__head">
            <span className="mm-auth-eyebrow">AI Video Production Studio</span>
            <div className="mm-auth-wordmark" aria-label="MustangMation">
              <span className="mm-auth-wordmark__primary">Mustang</span>
              <span className="mm-auth-wordmark__accent">Mation</span>
            </div>
          </div>

          <div className="mm-auth-showcase__stage">
            <div className="mm-auth-visual-frame">
              {SHOWCASE_SCENES.map((scene, index) => (
                <img
                  key={scene.src}
                  src={scene.src}
                  alt={index === sceneIndex ? scene.alt : ''}
                  aria-hidden={index === sceneIndex ? undefined : true}
                  fetchPriority={index === 0 ? 'high' : 'low'}
                  className={index === sceneIndex ? 'is-current' : ''}
                />
              ))}

              <div className="mm-auth-visual-caption" aria-live="polite">
                <span className="mm-auth-visual-kicker">{SHOWCASE_SCENES[sceneIndex].kicker}</span>
                <p className="mm-auth-visual-title">
                  {SHOWCASE_SCENES[sceneIndex].headline}{' '}
                  <em>{SHOWCASE_SCENES[sceneIndex].accent}</em>
                </p>
              </div>

              <div className="mm-auth-visual-overlay">
                <button
                  type="button"
                  className="mm-auth-demo-pill"
                  onClick={() => setDemoOpen(true)}
                >
                  <Play className="size-3.5" fill="currentColor" aria-hidden="true" />
                  <span>Watch demo</span>
                  <span className="mm-auth-demo-pill__time">0:24</span>
                </button>

                <div className="mm-auth-gallery-controls" role="group" aria-label="Mustang visual gallery">
                  <span className="mm-auth-gallery-counter" aria-live="polite">
                    <span className="sr-only">{SHOWCASE_SCENES[sceneIndex].alt}</span>
                    0{sceneIndex + 1}
                    <span className="mm-auth-gallery-track" aria-hidden="true">
                      <span
                        className="mm-auth-gallery-thumb"
                        style={{ transform: `translateX(${sceneIndex * 100}%)` }}
                      />
                    </span>
                    0{SHOWCASE_SCENES.length}
                  </span>
                  <button
                    type="button"
                    className="mm-auth-gallery-btn"
                    aria-label="Previous visual"
                    onClick={() => shiftScene(-1)}
                  >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="mm-auth-gallery-btn"
                    aria-label="Next visual"
                    onClick={() => shiftScene(1)}
                  >
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            <div className="mm-auth-showcase__copy">
              <h2>
                A way to flawlessly <em>express yourself.</em>
              </h2>
              <p>
                Turn one question into a researched, storyboarded, QA-verified vertical story — built
                for Shorts, Reels &amp; TikTok in five guided stages.
              </p>
            </div>

            <div className="mm-auth-pipeline" aria-label="Five production stages">
              {PIPELINE_STAGES.map(([num, label]) => (
                <span key={num} className="mm-auth-stage-chip">
                  <span className="mm-auth-stage-chip__num">{num}</span>
                  <span>{label}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="mm-auth-showcase__footer">
            <div className="mm-auth-pills">
              <span className="mm-auth-tag">
                <span className="mm-auth-dot mm-auth-dot--ember" aria-hidden="true" />
                5-Stage AI Pipeline
              </span>
              <span className="mm-auth-tag">
                <span className="mm-auth-dot mm-auth-dot--live" aria-hidden="true" />
                11-Point File QA
              </span>
              <span className="mm-auth-tag">
                <span className="mm-auth-dot mm-auth-dot--gold" aria-hidden="true" />
                Shorts · Reels · TikTok
              </span>
            </div>
          </div>
        </section>
      </section>

      <dialog
        ref={dialogRef}
        className="mm-auth-viewer"
        aria-label="MustangMation sample episode"
        onClose={() => setDemoOpen(false)}
        onClick={(event) => {
          if (event.target === dialogRef.current) setDemoOpen(false);
        }}
      >
        <button
          type="button"
          className="mm-auth-viewer__close"
          aria-label="Close sample episode"
          onClick={() => setDemoOpen(false)}
        >
          <X className="size-5" aria-hidden="true" />
        </button>
        {demoOpen && <ConceptFilm />}
      </dialog>
    </main>
  );
}
