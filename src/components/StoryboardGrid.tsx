import { stableEqual } from '../utils/itemFields';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { StoryboardScene } from '../types/pipeline';
import { newIdempotencyKey, studioRequest } from '../utils/studioRequest';
import { toErrorNotice } from '../utils/apiError';

async function encodePhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024)
    throw new Error('Choose a JPG, PNG or WebP under 20 MiB.');
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1920;
  const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
  const w = image.width * scale,
    h = image.height * scale;
  canvas.getContext('2d')!.drawImage(image, (1080 - w) / 2, (1920 - h) / 2, w, h);
  image.close();
  return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
}

interface Props {
  topicCode: string;
  direction: string;
  scenes: StoryboardScene[];
  fallback: (scene: StoryboardScene) => ReactNode;
  onChange: (scenes: StoryboardScene[]) => void;
  onBusy: (busy: boolean) => void;
}

export function StoryboardGrid({ topicCode, direction, scenes, fallback, onChange, onBusy }: Props) {
  const editor = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    if (selected !== null) editor.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<number[]>([]);
  const alive = useRef(true);
  const latest = useRef(scenes);
  latest.current = scenes;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const update = (i: number, change: Partial<StoryboardScene>) => {
    setConfirm([]);
    onChange(scenes.map((s, k) => (i === k ? { ...s, ...change } : s)));
  };
  const move = (i: number, j: number) => {
    const copy = [...scenes];
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    onChange(
      copy.map((s, k) => ({ ...s, sceneNumber: k + 1, startSec: scenes[k]!.startSec, endSec: scenes[k]!.endSec })),
    );
    setSelected(j);
    setConfirm([]);
  };
  async function illustrate(indices: number[], file?: File) {
    setError('');
    setConfirm([]);
    onBusy(true);
    let current = scenes;
    try {
      for (const i of indices) {
        if (!alive.current) return;
        const scene = current[i]!;
        if (scene.locked) continue;
        setWorking('Preparing panel ' + (i + 1) + '…');
        const reference = current.find((s, k) => s.panel && k !== i)?.panel?.id;
        const source = file
          ? { kind: 'upload', jpeg: await encodePhoto(file) }
          : {
              kind: 'generate',
              reference,
              direction: [direction, scene.visualAction, scene.assetPrompt, scene.voiceover].join('\n').slice(0, 6000),
            };
        const panel = await studioRequest<StoryboardScene['panel']>(
          '/api/pipeline/panel',
          'POST',
          { topicCode, source },
          { idempotencyKey: newIdempotencyKey() },
        );
        if (!alive.current) return;
        if (!stableEqual(current, latest.current))
          throw new Error('The storyboard changed. Review it before continuing.');
        current = current.map((s, k) => (k === i ? { ...s, panel } : s));
        latest.current = current;
        onChange(current);
      }
    } catch (err) {
      setError(toErrorNotice(err, 'Could not finish this panel. Completed illustrations were kept.').message);
    } finally {
      if (alive.current) {
        setWorking('');
        onBusy(false);
      }
    }
  }
  const unlocked = scenes.flatMap((s, i) => (s.locked ? [] : [i]));
  const missing = unlocked.filter((i) => !scenes[i]!.panel);
  const i = selected ?? -1;
  const scene = scenes[i];
  return (
    <fieldset disabled={Boolean(working)} className="min-w-0 space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <span className="mr-auto text-sm">
          {scenes.filter((s) => s.panel).length} of {scenes.length} illustrations ready
        </span>
        {missing.length > 0 && (
          <button className="btn btn-primary" onClick={() => setConfirm(missing)}>
            Illustrate missing panels
          </button>
        )}
        {unlocked.length > missing.length && (
          <button className="btn btn-outline" onClick={() => setConfirm(unlocked)}>
            Redraw unlocked panels
          </button>
        )}
      </div>
      {working && <p role="status">{working}</p>}
      {error && (
        <p role="alert" className="ember-alert ember-alert-error">
          {error}
        </p>
      )}
      <div
        className={
          'grid grid-cols-2 gap-3 ' + (scenes.length === 6 ? 'md:grid-cols-3 xl:grid-cols-6' : 'md:grid-cols-4')
        }
      >
        {scenes.map((s, k) => (
          <button
            type="button"
            key={k}
            aria-pressed={i === k}
            onClick={() => {
              setSelected(i === k ? null : k);
              setConfirm([]);
            }}
            className={
              'ember-card p-2 text-left min-w-0 flex flex-col gap-1 ' +
              (i === k ? 'ring-2 ring-[var(--color-primary)]' : '')
            }
          >
            <div className="flex flex-wrap w-full justify-between text-xs mb-1">
              <strong>
                {String(k + 1).padStart(2, '0')} {s.locked ? '· Locked' : ''}
              </strong>
              <span>
                {s.startSec.toFixed(1)}–{s.endSec.toFixed(1)}s
              </span>
            </div>
            <div className="aspect-[9/16] w-full max-h-64 self-center overflow-hidden rounded-xl [&_canvas]:w-full [&_canvas]:h-full">
              {s.panel ? (
                <img
                  className="w-full h-full object-contain"
                  alt={s.visualAction}
                  src={'/api/media/download/' + encodeURIComponent(topicCode) + '/panel-' + s.panel.id + '.jpg'}
                />
              ) : (
                fallback(s)
              )}
            </div>
            <span className="block w-full mt-2 font-semibold text-sm truncate">{s.kineticText || s.visualAction}</span>
            <span className="line-clamp-2 text-xs mt-1">{s.voiceover}</span>
          </button>
        ))}
      </div>
      {scene && (
        <div ref={editor} className="ember-card p-5 space-y-3 scroll-mb-24">
          <div className="flex gap-3 items-center flex-wrap">
            <strong>Panel {i + 1}</strong>
            <label>
              <input
                type="checkbox"
                checked={Boolean(scene.locked)}
                disabled={!scene.panel}
                onChange={(e) => update(i, { locked: e.target.checked })}
              />{' '}
              Lock illustration
            </label>
            <button className="btn btn-outline ml-auto" onClick={() => setSelected(null)}>
              Close
            </button>
          </div>
          {scene.panel && (
            <img
              alt={scene.visualAction}
              className="max-h-56 rounded-lg mx-auto"
              src={'/api/media/download/' + encodeURIComponent(topicCode) + '/panel-' + scene.panel.id + '.jpg'}
            />
          )}
          <label className="block">
            Narration
            <textarea
              className="field-textarea"
              maxLength={650}
              value={scene.voiceover}
              onChange={(e) => update(i, { voiceover: e.target.value })}
            />
          </label>
          <label className="block">
            Visual direction
            <textarea
              className="field-textarea"
              value={scene.visualAction}
              onChange={(e) => update(i, { visualAction: e.target.value })}
            />
          </label>
          <label className="block">
            Camera movement
            <select
              className="field-select"
              value={scene.camera ?? (i % 2 ? 'pull' : 'push')}
              onChange={(e) => update(i, { camera: e.target.value as StoryboardScene['camera'] })}
            >
              <option value="push">Push in</option>
              <option value="pull">Pull back</option>
              <option value="still">Hold still</option>
            </select>
          </label>
          <div className="flex gap-2 flex-wrap">
            <button className="btn btn-outline" disabled={i === 0} onClick={() => move(i, i - 1)}>
              Move earlier
            </button>
            <button className="btn btn-outline" disabled={i === scenes.length - 1} onClick={() => move(i, i + 1)}>
              Move later
            </button>
            <button className="btn btn-secondary" disabled={scene.locked} onClick={() => setConfirm([i])}>
              {scene.panel ? 'Regenerate' : 'Illustrate'} panel
            </button>
            <label className="btn btn-outline">
              Replace image
              <input
                className="sr-only"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={scene.locked}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void illustrate([i], file);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
          {scene.panel && (
            <p className="text-xs">
              {scene.panel.model} · {(scene.panel.elapsedMs / 1000).toFixed(1)} seconds
            </p>
          )}
        </div>
      )}
      {confirm.length > 0 && (
        <div className="ember-alert ember-alert-warning flex-wrap">
          Generate {confirm.length} image(s) with Gemini? Provider charges apply. Direction and an existing illustration
          may be sent for continuity.
          <button className="btn btn-primary" onClick={() => void illustrate(confirm)}>
            Generate images
          </button>
          <button className="btn btn-outline" onClick={() => setConfirm([])}>
            Cancel
          </button>
        </div>
      )}
    </fieldset>
  );
}
