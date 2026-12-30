import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Clapperboard, Download, FileArchive, FileText, FolderOpen, X } from 'lucide-react';
import { ErrorLine, Modal, Note, Options, Toggle, Slider } from './common';
import { applyVariant, atTime, type Campaign, FORMATS, formats, type Format, urlAllowed } from './model';
import { outputs, exportSet, saveFile, type Output } from './export';
import { isDisplay } from './display';
import { packageCampaign } from './portable';
import { messageOf } from './client';
import { useCreative } from './studio';
import { Thumbnail } from './Preview';

const EditBundle = lazy(() => import('./EditBundle').then((m) => ({ default: m.EditBundle })));

const bundles: [string, Format[]][] = [
  ['Social', ['square', 'feed', 'story', 'wide', 'link', 'pin']],
  ['Display', ['rectangle', 'banner', 'half', 'billboard', 'mobile']],
  ['All sizes', formats],
];
const tips: Record<Output, string> = {
  jpg: 'Full-size still. Small display placements use a 150 KB target.',
  png: 'Lossless still with text and brand graphics.',
  webp: 'Compressed web image with text and brand graphics.',
  photo: 'JPEG of the setting and product only. Excludes the added copy, logo and tint.',
  movie: '30 fps video with the selected audio tracks. Use a secure browser with video encoding support.',
  gif: 'Silent, single-play animation at 4 fps. Up to 30 seconds and 1920 pixels on the longest side.',
  html: 'Clickable, self-contained ZIP with scene images and CSS transitions. Motion ends within 30s. Check network-specific size and tracking requirements.',
};

function PlacementPreview({ campaign, frame, clean }: { campaign: Campaign; frame: number; clean: boolean }) {
  const [issues, setIssues] = useState<string[]>([]);
  const f = FORMATS[campaign.format];
  return (
    <div>
      <Thumbnail campaign={campaign} frame={frame} clean={clean} onIssues={setIssues} />
      <small>
        {f.name} · {f.ratio}
      </small>
      {!!issues.length && <small className="vc-placement-alert">{issues[0]}</small>}
    </div>
  );
}

export function ExportDialog({
  campaign: c,
  edition,
  close,
  time,
  variant,
}: {
  campaign: Campaign;
  edition: string;
  close: () => void;
  time: number;
  variant: string;
}) {
  const { client, library } = useCreative();
  const [sizes, setSizes] = useState<Format[]>([c.format]);
  const [position, setPosition] = useState(time);
  const frame = c.kind === 'still' ? 0 : Math.max(0, Math.min(c.duration - 0.001, position));
  const [output, setOutput] = useState<Output>(c.kind === 'still' ? 'png' : 'movie');
  const [selection, setSelection] = useState<string[] | null>(null);
  const [active, setActive] = useState(variant);
  const [compact, setCompact] = useState(false);
  const [include, setInclude] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ n: number; label: string }>();
  const [done, setDone] = useState<{ name: string; file: Blob; oversized?: number }>();
  const [edit, setEdit] = useState(false);
  const [proof, setProof] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  // Use the same ordered selection for preview, URL checks, manifest and rendering.
  const choices = [undefined, ...c.variants];
  const rows = choices.filter((row) => (selection ?? [active]).includes(row?.key ?? ''));
  const current =
    rows[
      Math.max(
        0,
        rows.findIndex((row) => (row?.key ?? '') === active),
      )
    ];
  const keys = choices.map((row) => row?.key ?? '');
  const all = rows.length === choices.length;
  const count = sizes.length * rows.length;
  const moving = ['movie', 'gif', 'html'].includes(output);
  const available = (key: Output) => c.kind !== 'still' || !['movie', 'gif'].includes(key);
  const blocked = !rows.length
    ? 'Choose at least one creative.'
    : !sizes.length
      ? 'Choose at least one placement.'
      : output === 'html' && rows.some((row) => !urlAllowed(applyVariant(c, row).url))
        ? 'Each clickable ad needs a destination URL. Check Copy and the selected variants.'
        : output === 'gif' && (c.duration > 30 || sizes.includes('uhd'))
          ? 'Choose up to 30 seconds and remove Ultra HD for a GIF.'
          : '';
  const download = async (kind: 'export' | 'editable' | 'proof' = 'export') => {
    if (controller.current) return;
    const task = new AbortController();
    controller.current = task;
    setError('');
    setProgress({ n: 0, label: 'Preparing' });
    try {
      if (kind === 'editable') {
        const file = await packageCampaign(c, library.assets, client, task.signal);
        if (!task.signal.aborted) {
          saveFile(file, file.name);
          setDone({ file, name: file.name });
        }
        return;
      }
      const options = {
        campaign: c,
        time: frame,
        assets: library.assets,
        client,
        output,
        compact,
        signal: task.signal,
        report: (n: number, label: string) => setProgress({ n, label }),
      };
      const result =
        kind === 'proof'
          ? await (await import('./proof')).reviewPDF(options, sizes, rows, edition)
          : await exportSet(options, sizes, rows, include);
      if (!task.signal.aborted) {
        saveFile(result.file, result.name);
        setDone(result);
      }
    } catch (e) {
      if (!task.signal.aborted) setError(messageOf(e));
    } finally {
      setProgress(undefined);
      controller.current = null;
    }
  };
  if (edit)
    return (
      <Suspense
        fallback={
          <Modal title="Opening editing kit" onClose={close}>
            <p role="status">Loading export options…</p>
          </Modal>
        }
      >
        <EditBundle
          campaign={c}
          initialSize={sizes.includes(c.format) ? c.format : (sizes[0] ?? c.format)}
          initialKey={current?.key ?? ''}
          back={() => setEdit(false)}
          close={close}
        />
      </Suspense>
    );
  return (
    <Modal
      title={progress ? 'Exporting' : done ? 'Export ready' : 'Export creative'}
      onClose={close}
      locked={!!progress}
      wide={!progress && !done}
    >
      {progress ? (
        <div className="vc-stack">
          <p role="status">{progress.label}</p>
          <progress className="vc-progress" value={progress.n} max="1" />
          <button type="button" className="vc-btn" onClick={() => controller.current?.abort()}>
            <X size={16} />
            Cancel export
          </button>
        </div>
      ) : done ? (
        <div className="vc-stack">
          <p>
            {done.name} ·{' '}
            {done.file.size < 1e6
              ? Math.ceil(done.file.size / 1000) + ' KB'
              : (done.file.size / 1e6).toFixed(2) + ' MB'}
          </p>
          {!!done.oversized && (
            <Note>
              {done.oversized === 1 ? 'One display file is' : done.oversized + ' display files are'} over the{' '}
              {output === 'html' ? '600' : '150'} KB target.
              {output === 'gif'
                ? ' Select Export another format and use a compact GIF to reduce the size.'
                : output === 'png'
                  ? ' Try JPEG for display ads.'
                  : ' Try fewer scenes.'}
            </Note>
          )}
          <button type="button" className="vc-btn vc-primary" onClick={() => saveFile(done.file, done.name)}>
            <Download size={15} />
            Download again
          </button>
          <button type="button" className="vc-btn" onClick={() => setDone(undefined)}>
            Export another format
          </button>
        </div>
      ) : (
        <>
          <div className="vc-two vc-export">
            <div className="vc-stack">
              <Options
                label="File format"
                value={output as Output | 'kit'}
                onChange={(value) => {
                  if (value === 'kit') {
                    setEdit(true);
                    return;
                  }
                  setOutput(value);
                  setError('');
                }}
                options={[
                  ...(Object.keys(outputs) as Output[])
                    .filter(available)
                    .map((key) => ({ id: key, name: key === 'movie' && client.signedIn ? 'MP4 video' : outputs[key] })),
                  ...(c.kind === 'still' ? [] : [{ id: 'kit' as const, name: 'Editing kit · OpenReel' }]),
                ]}
              />
              <p>{tips[output]}</p>
              {output === 'gif' && sizes.some(isDisplay) && (
                <>
                  <Toggle label="Compact display GIF · 150 KB limit" checked={compact} onChange={setCompact} />
                  {compact && (
                    <small>
                      Display placements use fewer colors and one frame per scene, or 2–4 frames for a single scene. The
                      duration stays the same.
                    </small>
                  )}
                </>
              )}
              {output === 'html' && sizes.some(isDisplay) && (
                <small>Display ZIP size target · 600 KB per creative</small>
              )}
              {output === 'movie' && (
                <Note>
                  {client.signedIn ? 'MP4 · H.264' : 'The browser chooses MP4 or WebM'} · {c.duration}s ·{' '}
                  {[
                    rows.some((row) => applyVariant(c, row).shots.some((s) => s.clipVolume)) ? 'Clip audio' : '',
                    rows.some((row) => applyVariant(c, row).voice?.volume) ? 'Voiceover' : '',
                    c.soundtrack && c.soundtrack.volume ? 'Soundtrack' : '',
                  ]
                    .filter(Boolean)
                    .join(' + ') || 'Silent'}
                  {!client.signedIn && <p>Sign in for server MP4 finishing.</p>}
                </Note>
              )}
              {!moving && c.kind !== 'still' && (
                <Slider
                  label="Export frame"
                  value={position}
                  min={0}
                  max={c.duration}
                  step={0.01}
                  onChange={setPosition}
                  display={'Scene ' + (atTime(c, frame).index + 1) + ' · ' + position.toFixed(2) + 's'}
                />
              )}
              {!!c.variants.length && (
                <>
                  {selection === null ? (
                    <Options
                      label="Creative"
                      value={active}
                      onChange={setActive}
                      options={[{ id: '', name: 'Original' }, ...c.variants.map((v) => v.key)]}
                    />
                  ) : null}
                  <Toggle
                    label={
                      'Include original and all ' +
                      c.variants.length +
                      (c.variants.length === 1 ? ' variant' : ' variants')
                    }
                    checked={all}
                    onChange={(checked) => setSelection(checked ? keys : null)}
                  />
                  {selection === null ? (
                    <button type="button" className="vc-link" onClick={() => setSelection([active])}>
                      Choose specific creatives
                    </button>
                  ) : (
                    <div className="vc-stack vc-selection">
                      <div className="vc-row">
                        <b>{selection.length} selected</b>
                        <button type="button" className="vc-link" onClick={() => setSelection(keys.slice(1))}>
                          Variants only
                        </button>
                        <button type="button" className="vc-link" onClick={() => setSelection([])}>
                          Clear
                        </button>
                      </div>
                      <div className="vc-export-choices" role="group" aria-label="Selected creatives">
                        {keys.map((key) => (
                          <Toggle
                            key={key}
                            label={key || 'Original'}
                            checked={selection.includes(key)}
                            onChange={(checked) =>
                              setSelection(checked ? [...selection, key] : selection.filter((item) => item !== key))
                            }
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        className="vc-link"
                        onClick={() => {
                          setActive(current?.key ?? '');
                          setSelection(null);
                        }}
                      >
                        Back to one creative
                      </button>
                    </div>
                  )}
                </>
              )}
              <Toggle
                checked={include}
                onChange={setInclude}
                label={
                  output === 'movie' && rows.some((row) => applyVariant(c, row).narration)
                    ? 'Package with copy and SRT captions'
                    : 'Package with copy and file details'
                }
              />
              {output === 'movie' && rows.some((row) => row?.sequence) && (
                <Note>
                  Full ad variants use their own captions and mute the original voice and clip audio. Make a separate
                  campaign to add a new voice.
                </Note>
              )}
              {(count > 1 || include) && <small>Grouped in a ZIP with a CSV manifest. Limit 400 MiB per batch.</small>}
              <button type="button" className="vc-link" onClick={() => setProof(!proof)}>
                {proof ? 'Hide' : 'Preview'} selected sizes
              </button>
            </div>
            <div className="vc-stack">
              <div className="vc-row">
                <h3>Placements</h3>
                <button type="button" className="vc-link" onClick={() => setSizes([c.format])}>
                  Current only
                </button>
              </div>
              <div className="vc-group">
                {bundles.map(([name, list]) => (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={list.length === sizes.length && list.every((f) => sizes.includes(f))}
                    onClick={() => setSizes(list)}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div className="vc-sizes">
                {formats.map((id) => {
                  const f = FORMATS[id];
                  return (
                    <div key={id} className="vc-row">
                      <Toggle
                        checked={sizes.includes(id)}
                        onChange={(checked) =>
                          setSizes((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)))
                        }
                        label={f.name}
                      />
                      <small>
                        {f.w} × {f.h}
                      </small>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="vc-stack vc-export-bottom">
            {proof && !!rows.length && !!sizes.length && (
              <>
                {rows.length > 1 && (
                  <Options
                    label="Preview creative"
                    value={current?.key ?? ''}
                    onChange={setActive}
                    options={rows.map((v) => ({ id: v?.key ?? '', name: v?.key || 'Original' }))}
                  />
                )}
                {moving && c.kind !== 'still' && (
                  <Slider
                    label="Preview frame"
                    value={position}
                    min={0}
                    max={c.duration}
                    step={0.01}
                    onChange={setPosition}
                    display={'Scene ' + (atTime(c, frame).index + 1) + ' · ' + position.toFixed(2) + 's'}
                  />
                )}
                <div className="vc-compare">
                  {sizes.map((format) => (
                    <PlacementPreview
                      key={format}
                      campaign={{ ...applyVariant(c, current), format }}
                      frame={frame}
                      clean={output === 'photo'}
                    />
                  ))}
                </div>
              </>
            )}
            <div className="vc-row">
              <button className="vc-link" type="button" disabled={!count} onClick={() => void download('proof')}>
                <FileText size={15} />
                Download review PDF
              </button>
              <small>
                Selected {moving && c.kind !== 'still' ? 'scenes' : 'frames'}, placements, campaign name and copy. No
                source files.
              </small>
            </div>
            <div className="vc-row">
              <button className="vc-link" type="button" onClick={() => void download('editable')}>
                <FolderOpen size={15} />
                Download editable file
              </button>
              <small>.verio · Includes the design and media, without internal notes or results.</small>
            </div>
            {c.kind !== 'still' && (
              <div className="vc-row">
                <button type="button" className="vc-link" onClick={() => setEdit(true)}>
                  <Clapperboard size={15} />
                  Editing kit
                </button>
                <small>Clips, audio and subtitles for OpenReel or another video editor.</small>
              </div>
            )}
            <ErrorLine text={error || blocked} />
            <div className="vc-row">
              <span>
                {count} {count === 1 ? 'creative' : 'creatives'} · {count > 1 || include ? 'ZIP' : outputs[output]}
              </span>
              <button
                type="button"
                className="vc-btn vc-primary"
                disabled={!count || !!blocked}
                onClick={() => void download()}
              >
                {count > 1 || include ? <FileArchive size={16} /> : <Download size={16} />}Download{' '}
                {count > 1 || include ? 'ZIP' : outputs[output]}
              </button>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
