import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Captions, Clapperboard, FileArchive, ListVideo, Upload, Volume2, X } from 'lucide-react';
import { ErrorLine, Modal, Note, Options } from './common';
import { messageOf } from './client';
import { captionsFor, captionIssue, srtIssue } from './captions';
import { applyVariant, FORMATS, formats, timeline, type Campaign, type Format } from './model';
import { audibleStems, campaignEditingKit, editCopy } from './campaignEditingKit';
import { saveFile } from './export';
import { Thumbnail } from './Preview';
import { editingCuts } from '../utils/openreelBundle';
import { FPS } from '../utils/narrationTimeline';
import { useCreative } from './studio';

/** A kit is for one timeline. Keep the batch-export placement and variant
 * selection untouched when a designer switches back to other formats. */
export function EditBundle({
  campaign,
  initialSize,
  initialKey,
  back,
  close,
}: {
  campaign: Campaign;
  initialSize: Format;
  initialKey: string;
  back: () => void;
  close: () => void;
}) {
  const { client, library, production } = useCreative();
  const [size, setSize] = useState(initialSize);
  const [withTitles, setWithTitles] = useState(false);
  const [key, setKey] = useState(initialKey);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ n: number; label: string }>();
  const [done, setDone] = useState<{ name: string; file: Blob }>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const version = useMemo(() => {
    const row = campaign.variants.find((v) => v.key === key);
    return { ...applyVariant(campaign, row), format: size, market: row?.locale.trim() || campaign.market };
  }, [campaign, size, key]);
  const { w, h } = FORMATS[size];
  const scenes = timeline(version);
  const cutList = () => {
    try {
      return {
        cuts: editingCuts(
          scenes.map(({ shot, start }) => ({ startSec: start, headline: shot.headline, body: shot.body })),
          version.duration * FPS,
        ),
      };
    } catch (e) {
      return { issue: messageOf(e) };
    }
  };
  const { cuts, issue } = cutList();
  const stems = audibleStems(version);
  const captions = captionsFor(version);
  const problem = issue || (version.captionTrack && captionIssue(captions, version.duration)) || srtIssue(captions);
  const download = async () => {
    if (controller.current || problem) return;
    if (done) {
      saveFile(done.file, done.name);
      return;
    }
    const task = new AbortController();
    controller.current = task;
    setProgress({ n: 0, label: 'Preparing clips' });
    setError('');
    try {
      const result = await campaignEditingKit(
        {
          campaign: version,
          client,
          assets: library.assets,
          signal: task.signal,
          report: (n, label) => {
            if (!task.signal.aborted) setProgress({ n, label });
          },
        },
        key || undefined,
        withTitles,
      );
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
  const reset = () => {
    setDone(undefined);
    setError('');
  };
  return (
    <Modal title="Editing kit" wide onClose={close} locked={!!progress}>
      <div className="vc-two vc-export vc-edit-kit">
        <div className="vc-stack">
          <div>
            <h3>OpenReel &amp; other video editors</h3>
            <p>
              Unzip the files and place the clips in order. Each audio track starts at zero. Import subtitles
              separately.
            </p>
          </div>
          {campaign.variants.length > 0 && (
            <Options
              label="Creative"
              value={key}
              options={[{ id: '', name: 'Original' }, ...campaign.variants.map((v) => v.key)]}
              disabled={!!progress}
              onChange={(v) => {
                reset();
                setKey(v);
              }}
            />
          )}
          <Options
            label="Placement"
            value={size}
            disabled={!!progress}
            onChange={(v) => {
              reset();
              setSize(v);
            }}
            options={formats.map((id) => ({ id, name: `${FORMATS[id].name} · ${FORMATS[id].w} × ${FORMATS[id].h}` }))}
          />
          <label className="vc-kit-layer">
            <input
              type="checkbox"
              checked={withTitles}
              disabled={!!progress}
              onChange={(e) => {
                reset();
                setWithTitles(e.target.checked);
              }}
            />
            <span>
              <strong>Include transparent titles</strong>
              <small>Keep the design crop and tint. Get a matching PNG for each clip.</small>
            </span>
          </label>
          <ul className="vc-kit-files">
            <li>
              <Clapperboard size={16} />
              {scenes.length} silent {scenes.length === 1 ? 'clip' : 'clips'} · {version.duration}s · 30 fps
            </li>
            <li>
              <Volume2 size={16} />
              {stems.length ? 'WAV · ' + stems.map((s) => s.replace('-', ' ')).join(', ') : 'No audio selected'}
            </li>
            <li>
              <Captions size={16} />
              {captions.length
                ? 'SRT · ' + captions.length + ' timed ' + (captions.length === 1 ? 'caption' : 'captions')
                : 'No caption text'}
            </li>
            <li>
              <ListVideo size={16} />
              Cut list, public copy &amp; JSON manifest
            </li>
          </ul>
          <small>Built in this browser. The ZIP leaves out unused assets, private notes and results.</small>
          {(version.duration < 27 || version.duration > 68 || (version.duration > 32 && version.duration < 62)) && (
            <small>Returning to Verio Forge? Finish at 27–32 or 62–68 seconds for short-form File QA.</small>
          )}
        </div>
        <div className="vc-stack">
          <h3>
            {withTitles ? 'Layered design' : 'Clean clips'} · {w} × {h}
          </h3>
          <ol className="vc-kit-cuts" aria-label="Editing sequence">
            {scenes.map(({ shot, start, length, index }) => (
              <li key={index}>
                <Thumbnail campaign={version} frame={start + length / 2} clean={!withTitles} />
                <div>
                  <bdi>{shot.headline || 'Scene ' + (index + 1)}</bdi>
                  <small>
                    {String(index + 1).padStart(2, '0')} ·{' '}
                    {cuts ? cuts[index].inTimecode + ' – ' + cuts[index].outTimecode : 'Check scene length'}
                  </small>
                </div>
              </li>
            ))}
          </ol>
          <Note>
            {withTitles
              ? 'Place each PNG above its matching clip. The logo, copy and action stay fixed. Style the subtitles in your editor.'
              : 'Clips keep the setting and product. Add the brand, copy and action in your editor.'}
            {version.brand.disclosure && (
              <p>
                <strong>Required wording</strong>
                <br />
                <bdi>{version.brand.disclosure}</bdi>
              </p>
            )}
          </Note>
        </div>
      </div>
      <div className="vc-stack vc-export-bottom">
        {progress ? (
          <>
            <p role="status">
              {progress.label} · {Math.floor(progress.n * 100)}%
            </p>
            <progress value={progress.n} max="1" className="vc-progress" />
            <button type="button" className="vc-btn" onClick={() => controller.current?.abort()}>
              <X size={16} />
              Cancel export
            </button>
          </>
        ) : (
          <>
            {done && (
              <div role="status" className="vc-stack">
                <strong>Editing kit ready · {(done.file.size / 1e6).toFixed(1)} MB</strong>
                <p>
                  Bring the finished portrait video back to Verio Forge for 11 File QA checks. You can load manifest.json to
                  restore this copy.
                </p>
              </div>
            )}
            <ErrorLine text={error || problem} />
            <div className="vc-row">
              <button type="button" className="vc-link" onClick={back}>
                <ArrowLeft size={15} />
                Other formats
              </button>
              <div className="vc-inline">
                {production && (
                  <button
                    type="button"
                    className="vc-btn"
                    onClick={() => {
                      try {
                        const info = editCopy(version);
                        close();
                        production.uploadEdit(info);
                      } catch (e) {
                        setError(messageOf(e));
                      }
                    }}
                  >
                    <Upload size={15} />
                    Upload finished edit
                  </button>
                )}
                <button
                  type="button"
                  className="vc-btn vc-primary"
                  onClick={() => void download()}
                  disabled={!!problem}
                  data-initial-focus
                >
                  <FileArchive size={16} />
                  {done ? 'Download again' : 'Download editing kit'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
