import {panelDirection} from '../utils/artDirection';
import { stableEqual } from '../utils/itemFields';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CriticFlag, StoryboardScene } from '../types/pipeline';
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
  panelKeys?:string[];
  generationBlocked?: string;
  scenes: StoryboardScene[];
  /** The critic's notes; each is shown on the panel whose number it names. */
  flags: readonly CriticFlag[];
  fallback: (scene: StoryboardScene) => ReactNode;
  /** `swapped` names two panel numbers that traded places, so notes can follow their panel. */
  onChange: (scenes: StoryboardScene[], swapped?: [number, number]) => void;
  onToggleFlag: (flagId: string) => void;
  onBusy: (busy: boolean) => void;
}

export function StoryboardGrid({ topicCode, generationBlocked, panelKeys, direction, scenes, flags, fallback, onChange, onToggleFlag, onBusy }: Props) {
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
      [i + 1, j + 1],
    );
    setSelected(j);
    setConfirm([]);
  };
  async function illustrate(indices: number[], file?: File) {
    setError('');
    setConfirm([]);
    if (!file && generationBlocked) { setError(generationBlocked); return; }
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
              direction: panelDirection(direction,scene),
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
  const openNotes = (panelNumber: number) => flags.filter((f) => f.sceneNumber === panelNumber && !f.resolved).length;
  const sceneFlags = flags.filter((f) => f.sceneNumber === i + 1);
  return (
    <fieldset disabled={Boolean(working)} className="min-w-0 space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <span className="mr-auto text-sm">
          {scenes.filter((s) => s.panel).length} of {scenes.length} illustrations ready
        </span>
        {missing.length > 0 && (
          <button className="btn btn-outline" id="illustrate-missing" disabled={!!generationBlocked} title={generationBlocked} onClick={() => setConfirm(missing)}>
            Illustrate missing panels
          </button>
        )}
        {unlocked.length > missing.length && (
          <button className="btn btn-outline" disabled={!!generationBlocked} title={generationBlocked} onClick={() => setConfirm(unlocked)}>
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
          'grid gap-2 ' + (scenes.length === 6 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4')
        }
      >
        {scenes.map((s, k) => (
          <button
            type="button"
            key={k}
            aria-pressed={i === k}
            data-testid={'storyboard-panel-'+(k+1)}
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
            <div className="aspect-[9/16] w-full self-center overflow-hidden rounded-xl [&_canvas]:w-full [&_canvas]:h-full">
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
            <span className="block w-full mt-1 font-semibold text-xs truncate">{s.kineticText || s.visualAction}</span>
            {openNotes(k + 1) > 0 && (
              <span className="ember-badge ember-badge-error self-start mt-1">
                {openNotes(k + 1)} critic {openNotes(k + 1) === 1 ? 'note' : 'notes'}
              </span>
            )}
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
          {sceneFlags.length > 0 && (
            <ul data-testid="panel-critic-notes" className="space-y-2">
              {sceneFlags.map((flag) => (
                <li key={flag.id} className="flex flex-wrap items-start justify-between gap-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className={'ember-badge mr-2 ' + (flag.resolved ? 'ember-badge-success' : 'ember-badge-error')}>
                      {flag.resolved ? 'Resolved' : flag.category}
                    </span>
                    {flag.issue} <span className="text-[var(--color-on-surface-variant)]">Suggested: {flag.refinement}</span>
                  </span>
                  <button type="button" className="btn btn-outline btn-sm shrink-0" onClick={() => onToggleFlag(flag.id)}>
                    {flag.resolved ? 'Re-open note' : 'Mark resolved'}
                  </button>
                </li>
              ))}
            </ul>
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
            Motion direction
            <textarea className="field-textarea" maxLength={1000} value={scene.motionDirection ?? ''}
              placeholder="Describe how the subject moves through the shot."
              onChange={(e)=>update(i,{motionDirection:e.target.value})} />
            <span className="text-xs">Editing motion keeps the image. Generation reuses unchanged clips.</span>
          </label>
          {panelKeys?.[i] && <div className="flex flex-wrap gap-3 items-center">
            <video className="w-40 rounded-xl" muted controls playsInline preload="metadata"
              aria-label={`Generated motion for panel ${i+1}`} src={`/api/media/download/${topicCode}/motion-${panelKeys[i]}.mp4`} />
            <button className="btn btn-outline" onClick={()=>update(i,{motionVersion:(scene.motionVersion??0)+1})}>
              Request new motion on next generation
            </button>
          </div>}
          {scene.comicEffect !== undefined && <label className="block">Impact lettering
            <input className="field-input" maxLength={10} value={scene.comicEffect}
              onChange={e=>update(i,{comicEffect:e.target.value.toUpperCase()})}/>
          </label>}
          <label className="block">
            On-screen text
            <input
              type="text"
              className="field-input"
              value={scene.kineticText}
              onChange={(e) => update(i, { kineticText: e.target.value })}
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
            <button className="btn btn-secondary" disabled={scene.locked || !!generationBlocked} title={generationBlocked} onClick={() => setConfirm([i])}>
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
        <div ref={node=>node?.scrollIntoView({block:"nearest"})} className="ember-alert ember-alert-warning flex-wrap">
          Generate {confirm.length} image(s) with Gemini? Provider charges apply. Direction and an existing illustration
          may be sent for continuity.
          <button className="btn btn-primary" disabled={!!generationBlocked} title={generationBlocked} onClick={() => void illustrate(confirm)}>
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
