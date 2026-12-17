import { useEffect, useRef } from 'react';
import artwork from '../../background/Mustangmation-login-swirl.svg?raw';

const svgMarkup = artwork.replace(/<script[\s\S]*?<\/script>/i, '');

interface GuitarString {
  paths: SVGPathElement[];
  baseline: number;
  index: number;
  center: number;
  displacement: number;
}

function wave(string: GuitarString, x: number, t: number): number {
  return (
    13 * Math.sin(x / 140 - t * 1.24 + string.index * 0.2) +
    4 * Math.sin(x / 74 + t * 0.9 + string.index * 0.14)
  );
}

function bend(string: GuitarString, x: number): number {
  return string.displacement * Math.exp(-((x - string.center) ** 2) / (2 * 105 ** 2));
}

export function StudioLoginBackground() {
  const backgroundRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const background = backgroundRef.current;
    const svg = background?.querySelector<SVGSVGElement>('svg');
    if (!svg || !window.matchMedia) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const strings: GuitarString[] = Array.from(
      svg.querySelectorAll<SVGGElement>('[data-string-y]'),
      (group, index) => ({
        paths: Array.from(group.querySelectorAll<SVGPathElement>('path')),
        baseline: Number(group.dataset.stringY),
        index,
        center: 720,
        displacement: 0,
      }),
    );
    if (!strings.length) return;

    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    let last = 0;

    function draw(now: number) {
      const t = now / 1000;
      const blend = 1 - Math.exp(-Math.min(last ? now - last : 16, 50) / 110);
      last = now;

      let nearest: GuitarString | null = null;
      let distance = 37;
      if (pointer) {
        for (const string of strings) {
          const delta = Math.abs(pointer.y - string.baseline - wave(string, pointer.x, t));
          if (delta < distance) {
            nearest = string;
            distance = delta;
          }
        }
      }

      for (const string of strings) {
        let target = 0;
        if (string === nearest && pointer) {
          string.center += (pointer.x - string.center) * (1 - (1 - blend) ** 3);
          const offset = pointer.y - string.baseline - wave(string, pointer.x, t);
          target = Math.max(-32, Math.min(32, offset * 0.8 + 12 * Math.sin(t * 4.1)));
        }
        string.displacement += (target - string.displacement) * blend;
        const yAt = (x: number) => string.baseline + wave(string, x, t) + bend(string, x);

        let path = `M -60 ${yAt(-60).toFixed(2)}`;
        for (let x = -60; x < 1500; x += 30) {
          const end = x + 30;
          const startSlope = (yAt(x + 1) - yAt(x - 1)) / 2;
          const endSlope = (yAt(end + 1) - yAt(end - 1)) / 2;
          path +=
            ` C ${x + 10} ${(yAt(x) + 10 * startSlope).toFixed(2)}` +
            ` ${end - 10} ${(yAt(end) - 10 * endSlope).toFixed(2)}` +
            ` ${end} ${yAt(end).toFixed(2)}`;
        }
        for (const line of string.paths) line.setAttribute('d', path);
      }

      frame = window.requestAnimationFrame(draw);
    }

    function clearPointer() {
      pointer = null;
    }

    function syncMotion() {
      window.cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
      clearPointer();
      for (const string of strings) string.displacement = 0;
      if (reducedMotion.matches) {
        for (const string of strings) {
          for (const line of string.paths) {
            line.setAttribute('d', `M -60 ${string.baseline} H 1500`);
          }
        }
      } else if (!document.hidden) {
        frame = window.requestAnimationFrame(draw);
      }
    }

    function trackPointer(event: PointerEvent) {
      if (reducedMotion.matches || event.pointerType === 'touch' || !svg) return;
      const matrix = svg.getScreenCTM();
      if (matrix) {
        const pt = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        pointer = { x: pt.x, y: pt.y };
      }
    }

    window.addEventListener('pointermove', trackPointer, { passive: true });
    window.addEventListener('blur', clearPointer);
    document.addEventListener('pointerleave', clearPointer);
    document.addEventListener('visibilitychange', syncMotion);
    reducedMotion.addEventListener('change', syncMotion);
    syncMotion();

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', trackPointer);
      window.removeEventListener('blur', clearPointer);
      document.removeEventListener('pointerleave', clearPointer);
      document.removeEventListener('visibilitychange', syncMotion);
      reducedMotion.removeEventListener('change', syncMotion);
    };
  }, []);

  return (
    <div
      ref={backgroundRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
      dangerouslySetInnerHTML={{ __html: svgMarkup }}
    />
  );
}
