import { useMemo } from 'react';
import { captionMarker, stepCaptionFrame } from './captions';
import type { Playback } from './Preview';
import type { Campaign } from './model';
import { narrationBars, type VoiceLevels } from './mix';
import type { CaptionCue } from './typography';

interface Props {
  clock: Playback;
  duration: number;
  voice: Campaign['voice'];
  levels?: VoiceLevels;
  cues: CaptionCue[];
  selected: number;
}
const width = 400;
export function CaptionScrubber({ clock, duration, voice, levels, cues, selected }: Props) {
  const wave = useMemo(() => {
    if (!levels || !voice) return '';
    const bars = narrationBars(levels, voice, duration, width);
    const peak = Math.max(0.001, ...bars);
    return Array.from(bars, (rms, i) => {
      if (!rms) return '';
      const amp = Math.max(0.5, Math.round(Math.sqrt(rms / peak) * 13));
      return 'M' + (i + 0.5) + ' ' + (16 - amp) + 'v' + 2 * amp;
    }).join('');
  }, [levels, voice, duration]);
  const x = (t: number) => (t / duration) * width;
  const ranges = useMemo(
    () =>
      cues.map(({ start, end }, i) =>
        Number.isFinite(start + end) && end > start ? (
          <rect
            key={i}
            className={i === selected ? 'vc-strip-selected' : undefined}
            x={x(start)}
            y={wave ? 32 : 14}
            width={Math.max(1, x(end - start) - 1)}
            height={wave ? 8 : 14}
            rx={1}
          />
        ) : null,
      ),
    [cues, selected, wave, duration],
  );
  return (
    <div className="vc-cue-strip">
      <svg viewBox="0 0 400 42" preserveAspectRatio="none" aria-hidden="true">
        {wave && <path data-testid="caption-wave" d={wave} />}
        {ranges}
      </svg>
      <span aria-hidden="true" style={{ left: (clock.time / duration) * 100 + '%' }} />
      <input
        type="range"
        aria-label="Preview position"
        min={0}
        step=".001"
        max={duration}
        value={captionMarker(clock.time)}
        aria-valuetext={captionMarker(clock.time).toFixed(3) + ' seconds of ' + duration}
        onChange={(e) => clock.seek(e.target.valueAsNumber)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          clock.seek(stepCaptionFrame(clock.time, e.key === 'ArrowLeft' ? -1 : 1, duration));
        }}
      />
    </div>
  );
}
