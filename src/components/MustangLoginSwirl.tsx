import { memo, useEffect, useRef, useState } from 'react';

export interface MustangLoginSwirlProps {
  readonly paused?: boolean;
}

type ArmColors = readonly [string, string];

interface SwirlPalette {
  readonly isDark: boolean;
  readonly arms: readonly [ArmColors, ArmColors, ArmColors];
  readonly highlight: string;
  readonly rimGlow: string;
}

interface Particle {
  readonly arm: 0 | 1 | 2;
  readonly u: number;
  readonly baseAngle: number;
  readonly angularSpeed: number;
  readonly size: number;
  readonly baseAlpha: number;
  readonly shadeIndex: 0 | 1;
  readonly halo: boolean;
  readonly phase: number;
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  energy: number;
}

const TAU = Math.PI * 2;
const PARTICLE_COUNT = 780;
const GALAXY_TILT = -0.26;
const GALAXY_ASPECT_Y = 0.68;
const COS_TILT = Math.cos(GALAXY_TILT);
const SIN_TILT = Math.sin(GALAXY_TILT);

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createParticles(): Particle[] {
  const rand = createRng(0x4d537467);
  const particles: Particle[] = [];

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const isHaloDust = i >= Math.floor(PARTICLE_COUNT * 0.85);
    const arm = (i % 3) as 0 | 1 | 2;
    const rawU = rand();
    const u = isHaloDust ? 0.2 + rawU * 0.86 : 0.05 + rawU ** 0.82 * 0.95;
    const baseArm = (arm / 3) * TAU;
    const spread = isHaloDust ? TAU : 0.22 + u * 0.42;
    const jitter = (rand() - 0.5) * 2 * spread;
    const spiralTwist = Math.log(u * 24 + 1) * 1.58;
    const baseAngle = baseArm + spiralTwist + jitter;
    const angularSpeed = (isHaloDust ? 0.055 : 0.12) + (1 - u) * 0.15;
    // Skewed multi-scale distribution: crisp fine dust, mid motes, and occasional larger glowing embers.
    const sizeRoll = rand();
    const size = isHaloDust
      ? 0.65 + sizeRoll ** 2.1 * 2.5
      : sizeRoll > 0.92
        ? 3.0 + rand() * 2.1
        : sizeRoll > 0.65
          ? 1.7 + rand() * 1.3
          : 0.65 + rand() * 1.05;
    const baseAlpha = isHaloDust ? 0.24 + rand() * 0.36 : 0.42 + rand() * 0.52;

    particles.push({
      arm,
      u,
      baseAngle,
      angularSpeed,
      size,
      baseAlpha,
      shadeIndex: rand() > 0.42 ? 0 : 1,
      halo: size > 2.2,
      phase: rand() * TAU,
      ox: 0,
      oy: 0,
      vx: 0,
      vy: 0,
      energy: 0,
    });
  }

  return particles;
}

function detectDarkMode(): boolean {
  if (typeof document === 'undefined') return true;
  const themeAttr = document.documentElement.dataset.theme;
  if (themeAttr === 'dark') return true;
  if (themeAttr === 'light') return false;
  if (document.documentElement.classList.contains('dark')) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return true;
}

function readSwirlPalette(): SwirlPalette {
  const isDark = detectDarkMode();
  if (isDark) {
    return {
      isDark: true,
      arms: [
        ['#ff8255', '#ffaf73'],
        ['#ef351c', '#bb1737'],
        ['#ffe5c4', '#ff9a74'],
      ],
      highlight: '#ff8255',
      rimGlow: '#ef351c',
    };
  }

  return {
    isDark: false,
    arms: [
      ['#e04819', '#ff7847'],
      ['#b91c34', '#d94b0d'],
      ['#9a3412', '#c2410c'],
    ],
    highlight: '#ff5c16',
    rimGlow: '#ef351c',
  };
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Interactive 2D canvas ember-galaxy swirl backdrop adapted from DayFlow's `LoginSwirl`,
 * re-tuned to MustangMation's Obsidian & Ember palette (`#0c0404`, `#ff8255`, `#ef351c`, `#bb1737`).
 * Particles orbit along three logarithmic spiral arms and respond fluidly to pointer motion
 * with a spring-damped gravitational vortex wake and click pulse.
 */
export const MustangLoginSwirl = memo(function MustangLoginSwirl({
  paused = false,
}: MustangLoginSwirlProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef(paused);
  const syncPauseRef = useRef<(() => void) | null>(null);
  const [hidden, setHidden] = useState(typeof document !== 'undefined' ? document.hidden : false);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const isPaused = paused || hidden || reducedMotion;
  pausedRef.current = isPaused;

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const particles = createParticles();
    let palette = readSwirlPalette();
    let width = 0;
    let height = 0;
    let dpr = 1;
    let elapsed = 0;
    let lastNow = performance.now();
    let rafId = 0;
    let destroyed = false;

    const pointer = {
      targetX: 0,
      targetY: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      active: false,
      energy: 0,
      pulse: 0,
    };

    const fit = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!pointer.active) {
        pointer.x = width * 0.56;
        pointer.y = height * 0.5;
        pointer.targetX = pointer.x;
        pointer.targetY = pointer.y;
      }
    };

    const drawFrame = (dt: number, animate: boolean) => {
      if (width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);

      if (animate) {
        elapsed += dt;
        const smooth = 1 - Math.exp(-dt * 12);
        const nextX = pointer.x + (pointer.targetX - pointer.x) * smooth;
        const nextY = pointer.y + (pointer.targetY - pointer.y) * smooth;
        pointer.vx = (nextX - pointer.x) / Math.max(dt, 0.008);
        pointer.vy = (nextY - pointer.y) / Math.max(dt, 0.008);
        pointer.x = nextX;
        pointer.y = nextY;

        const targetEnergy = pointer.active ? 1 : 0;
        pointer.energy += (targetEnergy - pointer.energy) * (1 - Math.exp(-dt * 5));
        pointer.pulse *= Math.exp(-dt * 4.5);
      }

      const maxR = Math.hypot(width, height) * 0.56;
      const parallaxX =
        width > 0 ? ((pointer.x - width * 0.5) / (width * 0.5)) * 22 * pointer.energy : 0;
      const parallaxY =
        height > 0 ? ((pointer.y - height * 0.5) / (height * 0.5)) * 16 * pointer.energy : 0;
      const cx = width * 0.56 + parallaxX;
      const cy = height * 0.5 + parallaxY;

      // Warm ember-crimson atmospheric bloom anchored behind the split cards.
      const coreRadius = Math.max(width, height) * 0.46;
      const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius);
      coreGrad.addColorStop(0, palette.highlight);
      coreGrad.addColorStop(0.45, palette.rimGlow);
      coreGrad.addColorStop(1, 'transparent');
      ctx.globalAlpha = palette.isDark ? 0.14 : 0.07;
      ctx.fillStyle = coreGrad;
      ctx.fillRect(0, 0, width, height);

      if (pointer.energy > 0.02) {
        const auraR = Math.min(260, Math.max(165, Math.min(width, height) * 0.24));
        const auraGrad = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          auraR,
        );
        auraGrad.addColorStop(0, palette.highlight);
        auraGrad.addColorStop(1, 'transparent');
        ctx.globalAlpha = (palette.isDark ? 0.12 : 0.065) * pointer.energy;
        ctx.fillStyle = auraGrad;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, auraR, 0, TAU);
        ctx.fill();
      }

      const interactR = Math.min(270, Math.max(180, Math.min(width, height) * 0.27));
      const interactR2 = interactR * interactR;
      const stepScale = Math.min(dt * 60, 2);
      const damping = 0.87 ** stepScale;
      const spring = 0.044 * stepScale;

      for (const p of particles) {
        const angle = p.baseAngle + elapsed * p.angularSpeed;
        const radius = p.u * maxR;
        const lx = Math.cos(angle) * radius;
        const ly = Math.sin(angle) * radius * GALAXY_ASPECT_Y;
        const homeX = cx + lx * COS_TILT - ly * SIN_TILT;
        const homeY = cy + lx * SIN_TILT + ly * COS_TILT;

        if (animate) {
          const curX = homeX + p.ox;
          const curY = homeY + p.oy;
          const dx = curX - pointer.x;
          const dy = curY - pointer.y;
          const dist2 = dx * dx + dy * dy;

          if (pointer.energy > 0.01 && dist2 < interactR2 && dist2 > 0.01) {
            const dist = Math.sqrt(dist2);
            const norm = 1 - dist / interactR;
            const influence = norm * norm * pointer.energy;
            const invDist = 1 / dist;
            const rx = dx * invDist;
            const ry = dy * invDist;
            const tx = -ry;
            const ty = rx;
            const swirlForce = (2.8 + pointer.pulse * 4.2) * influence * stepScale;
            const repelForce = (1.65 + pointer.pulse * 3.6) * influence * stepScale;
            const wakeX = Math.max(-18, Math.min(18, pointer.vx * 0.012)) * influence * stepScale;
            const wakeY = Math.max(-18, Math.min(18, pointer.vy * 0.012)) * influence * stepScale;

            p.vx += tx * swirlForce + rx * repelForce + wakeX;
            p.vy += ty * swirlForce + ry * repelForce + wakeY;
            p.energy = Math.min(1, p.energy + influence * 0.24 * stepScale);
          } else {
            p.energy *= 0.94 ** stepScale;
          }

          p.vx = (p.vx - p.ox * spring) * damping;
          p.vy = (p.vy - p.oy * spring) * damping;
          p.ox += p.vx * stepScale;
          p.oy += p.vy * stepScale;
        }

        const x = homeX + p.ox;
        const y = homeY + p.oy;

        if (x < -24 || x > width + 24 || y < -24 || y > height + 24) {
          continue;
        }

        const armColors = palette.arms[p.arm];
        const color = armColors[p.shadeIndex] || palette.highlight;
        const twinkle = 0.82 + 0.18 * Math.sin(elapsed * 1.45 + p.phase);
        const alphaBase = palette.isDark ? p.baseAlpha : p.baseAlpha * 0.64;
        const alpha = Math.min(1, alphaBase * twinkle + p.energy * 0.36);
        const radiusPx = p.size * (1 + p.energy * 0.45);

        if (p.halo || p.energy > 0.25) {
          ctx.fillStyle = color;
          ctx.globalAlpha = alpha * (palette.isDark ? 0.2 : 0.11);
          ctx.beginPath();
          ctx.arc(x, y, radiusPx * 2.6, 0, TAU);
          ctx.fill();
        }

        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(x, y, radiusPx, 0, TAU);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      if (destroyed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      if (!pausedRef.current) {
        drawFrame(dt, true);
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const startLoop = () => {
      if (destroyed || pausedRef.current || rafId !== 0) return;
      lastNow = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const onPointerMove = (event: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      pointer.targetX = event.clientX - rect.left;
      pointer.targetY = event.clientY - rect.top;
      if (!pointer.active) {
        pointer.x = pointer.targetX;
        pointer.y = pointer.targetY;
      }
      pointer.active = true;
    };

    const onPointerDown = (event: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      pointer.targetX = event.clientX - rect.left;
      pointer.targetY = event.clientY - rect.top;
      pointer.active = true;
      pointer.pulse = 1;
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    const refreshTheme = () => {
      palette = readSwirlPalette();
      if (pausedRef.current) {
        drawFrame(0, false);
      }
    };

    fit();
    drawFrame(0, false);
    startLoop();

    const ro = new ResizeObserver(() => {
      fit();
      if (pausedRef.current) {
        drawFrame(0, false);
      }
    });
    ro.observe(container);

    const themeObserver = new MutationObserver(refreshTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style'],
    });

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointercancel', onPointerLeave, { passive: true });
    document.documentElement.addEventListener('mouseleave', onPointerLeave, { passive: true });
    window.addEventListener('blur', onPointerLeave, { passive: true });

    const onPauseSync = () => {
      if (pausedRef.current) {
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (rafId === 0) {
        startLoop();
      }
    };
    syncPauseRef.current = onPauseSync;

    return () => {
      destroyed = true;
      syncPauseRef.current = null;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      themeObserver.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointercancel', onPointerLeave);
      document.documentElement.removeEventListener('mouseleave', onPointerLeave);
      window.removeEventListener('blur', onPointerLeave);
    };
  }, []);

  useEffect(() => {
    void isPaused;
    syncPauseRef.current?.();
  }, [isPaused]);

  return (
    <div
      ref={containerRef}
      className={isPaused ? 'mm-auth-backdrop is-paused' : 'mm-auth-backdrop'}
      data-fx="mustang-ember-swirl"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="mm-auth-swirl-canvas" />
    </div>
  );
});
