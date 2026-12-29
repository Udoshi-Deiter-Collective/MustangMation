import { Diamond, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { IconButton, Options, Slider } from './common';
import type { Controls } from './inspector';
import { timeline, type TextKey, type TextMotion } from './model';
import { EASINGS, ENTRANCES, initialKeys, poseAt } from './motion';

type Props = Pick<Controls, 'clock' | 'edit' | 'index'>;
const choices = ['From scene', ...ENTRANCES, 'Keyframes'] as const;

function KeyframeEditor({
  clock,
  edit,
  index,
  action,
}: { action: Extract<TextMotion, { mode: 'Keyframes' }> } & Props) {
  const [selected, setSelected] = useState(0);
  const { frames, easing } = action;
  const span = timeline(edit.c)[index];
  const active = Math.min(selected, frames.length - 1);
  const key = frames[active];
  const jump = (at: number) => clock.seek(Math.min(span.end - 0.001, span.start + (span.length * at) / 100));
  const commit = (next: TextKey[], i: number) => {
    edit.shot(index, { textMotion: { ...action, frames: next } });
    setSelected(i);
    jump(next[i].at);
  };
  const patch = (values: Partial<TextKey>) =>
    commit(
      frames.map((k, i) => (i === active ? { ...k, ...values } : k)),
      active,
    );
  const add = () => {
    const here = Math.round(((clock.time - span.start) * 100) / span.length);
    let at = here;
    // A click at an existing point splits the widest remaining interval.
    if (here <= 0 || here >= 100 || frames.some((k) => k.at === here)) {
      let widest = 0;
      for (let i = 1; i < frames.length; i++) {
        const gap = frames[i].at - frames[i - 1].at;
        if (gap > widest) {
          widest = gap;
          at = frames[i - 1].at + Math.floor(gap / 2);
        }
      }
    }
    const next = [...frames, { at, ...poseAt(frames, at, easing) }].sort((a, b) => a.at - b.at);
    commit(
      next,
      next.findIndex((k) => k.at === at),
    );
  };
  const inner = active > 0 && active < frames.length - 1;
  return (
    <div className="vc-stack">
      <div className="vc-row">
        <h3>Keyframes</h3>
        <button type="button" className="vc-link" disabled={frames.length >= 12} onClick={add}>
          <Plus size={14} />
          Add keyframe
        </button>
      </div>
      <div className="vc-keys" role="group" aria-label="Text keyframes">
        {frames.map((k, i) => (
          <button
            key={i}
            type="button"
            className="vc-btn"
            aria-pressed={i === active}
            aria-label={`Keyframe ${i + 1} at ${k.at}%`}
            onClick={() => {
              setSelected(i);
              jump(k.at);
            }}
          >
            <Diamond size={12} fill={i === active ? 'currentColor' : 'none'} />
            {k.at}%
          </button>
        ))}
      </div>
      <div className="vc-row">
        <small>
          Point {active + 1} of {frames.length} · {((span.length * key.at) / 100).toFixed(2)} s into scene
        </small>
        {inner && (
          <IconButton
            label="Remove keyframe"
            icon={Trash2}
            onClick={() =>
              commit(
                frames.filter((_, i) => i !== active),
                active - 1,
              )
            }
          />
        )}
      </div>
      {inner && (
        <Slider
          label="Position in scene"
          min={frames[active - 1].at + 1}
          max={frames[active + 1].at - 1}
          step={1}
          display={key.at + '%'}
          value={key.at}
          onChange={(at) => patch({ at })}
        />
      )}
      <Slider label="Text opacity" value={key.opacity} onChange={(opacity) => patch({ opacity })} />
      <Slider label="Text scale" min={0.5} max={1} value={key.scale} onChange={(scale) => patch({ scale })} />
      <Slider
        label="Vertical position"
        min={-1}
        max={1}
        value={key.y}
        display={key.y === 0 ? 'Center' : (key.y < 0 ? 'Up ' : 'Down ') + Math.round(Math.abs(key.y) * 100) + '%'}
        onChange={(y) => patch({ y })}
      />
      <small>Scrub to a time, then add a point. The text stays inside its layout as the scene changes length.</small>
    </div>
  );
}

export function PresetPanel({ clock, edit, index }: Props) {
  const timing = edit.c.shots[index].textMotion;
  const choose = (mode: (typeof choices)[number]) => {
    const easing = timing?.easing ?? 'Ease out';
    const duration = timing && timing.mode !== 'Keyframes' ? timing.duration : 0.7;
    const textMotion: TextMotion | undefined =
      mode === 'From scene'
        ? undefined
        : mode === 'Keyframes'
          ? { mode, easing, frames: initialKeys() }
          : { mode, easing, duration };
    edit.shot(index, { textMotion });
    if (textMotion) clock.seek(timeline(edit.c)[index].start);
  };
  return (
    <>
      <Options label="Text motion" options={choices} value={timing?.mode ?? 'From scene'} onChange={choose} />
      {timing && timing.mode !== 'Still' && (
        <>
          {timing.mode !== 'Keyframes' && (
            <Slider
              label="Entrance duration"
              value={timing.duration}
              display={timing.duration.toFixed(1) + ' s'}
              min={0.1}
              max={3}
              step={0.1}
              onChange={(duration) => edit.shot(index, { textMotion: { ...timing, duration } })}
            />
          )}
          <Options
            label="Easing"
            options={EASINGS}
            value={timing.easing}
            onChange={(easing) => edit.shot(index, { textMotion: { ...timing, easing } })}
          />
          {timing.mode === 'Keyframes' ? (
            <KeyframeEditor key={index} edit={edit} index={index} clock={clock} action={timing} />
          ) : (
            <small>Play from the scene start to see the entrance. Short scenes shorten the effect automatically.</small>
          )}
        </>
      )}
    </>
  );
}
