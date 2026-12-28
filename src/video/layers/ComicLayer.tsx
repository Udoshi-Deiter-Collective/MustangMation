import { useCurrentFrame, useVideoConfig } from 'remotion';
import type { MasterProps } from '../props';

const burst = Array.from({ length: 32 }, (_, i) => {
  const r = i % 2 ? 34 : 50;
  const a = (i * Math.PI) / 16;
  return `${50 + r * Math.cos(a)}% ${50 + r * Math.sin(a)}%`;
}).join(',');

export function ComicLayer({ scenes, timeline }: MasterProps) {
  const t = useCurrentFrame() / useVideoConfig().fps;
  const index = timeline.scenes.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (index < 0 || !scenes.some((s) => s.comicEffect)) return null;
  const age = t - timeline.scenes[index].startSec;
  const word = scenes[index]?.comicEffect;
  if (index && age < 0.23)
    return (
      <div
        style={{
          position: 'absolute',
          height: '130%',
          top: '-15%',
          width: 180,
          left: age * 8200 - 400,
          background: '#ffe536',
          borderInline: '18px solid black',
          transform: 'skew(-14deg)',
        }}
      />
    );
  const dt = age - (index === 0 ? 2.6 : 0.45);
  if (!word || dt < 0 || dt >= 1) return null;
  const scale = Math.min(1, dt * 10, (1 - dt) * 7) * (1 + 0.2 * Math.exp(-5 * dt) * Math.sin(dt * 18));
  return (
    <div
      style={{
        position: 'absolute',
        left: index === 1 ? 135 : 540,
        top: 485,
        width: 410,
        height: 215,
        transform: `rotate(-11deg) scale(${scale})`,
        filter: 'drop-shadow(12px 18px 0 black)',
      }}
    >
      <div style={{ position: 'absolute', inset: 0, clipPath: 'polygon(' + burst + ')', background: 'black' }} />
      <div style={{ position: 'absolute', inset: 14, clipPath: 'polygon(' + burst + ')', background: '#ffe536' }} />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'grid',
          placeItems: 'center',
          font: 'italic 1000 ' + Math.min(103, 520 / word.length) + 'px sans-serif',
          color: '#ff3928',
          WebkitTextStroke: '4px black',
          textShadow: '3px 5px white',
        }}
      >
        {word}
      </div>
    </div>
  );
}
