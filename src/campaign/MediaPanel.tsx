import { useState } from 'react';
import { Eraser, ImagePlus, RotateCcw, Sparkles } from 'lucide-react';
import {
  ART,
  artLabel,
  cropFor,
  cropPatch,
  defaultCrop,
  setLocalCrop,
  FORMATS,
  type Crop,
  type Format,
  mediaUrl,
} from './model';
import { providerNotice, type Controls } from './inspector';
import { useCreative } from './studio';
import { visualAccept } from './client';
import {
  AssetPreview,
  ErrorLine,
  FileButton,
  IconButton,
  Options,
  Slider,
  Spinner,
  TextField,
  Toggle,
  useTask,
} from './common';
import { Cutout } from './Cutout';
import { clipRange } from './clip';

export function MediaPanel({ edit, index, clock, clipDuration, select }: Controls) {
  const { c, shot, change } = edit;
  const s = c.shots[index];
  const { library, client, capabilities, upload, addAsset, confirm, signIn, toast } = useCreative();
  const [prompt, setPrompt] = useState('');
  const [cutout, setCutout] = useState(false);
  const [reference, setReference] = useState('');
  const { busy, error, run } = useTask();
  const asset = library.assets.find((a) => a.id === s.media);
  const visuals = library.assets.filter((a) => !a.mime.startsWith('audio/'));
  const clip = clipDuration ? clipRange(s, clipDuration) : null;
  const crop = cropFor(s, c.format);
  const frame = (patch: Partial<Crop>) => shot(index, cropPatch(s, c.format, patch));
  const local = !!s.crops?.[c.format];
  const independent = Object.keys(s.crops ?? {}) as Format[];
  const pick = (media: string) => {
    clock.pause();
    if (media !== s.media)
      shot(index, {
        media,
        ...defaultCrop(),
        crops: undefined,
        start: 0,
        clipEnd: undefined,
        clipVolume: undefined,
        exposure: 0,
      });
  };
  const attach = (files: File[]) =>
    run(async () => {
      if (files.some((f) => !visualAccept.split(',').includes(f.type)))
        throw new Error('Choose photos or video clips.');
      const results = await upload(files);
      const item = results[0];
      if (item && edit.latest.current === c) pick(item.id);
      if (results.length > 1) toast('Added all visuals to your library. The first is on this scene.');
    });
  const generate = () =>
    run(async () => {
      if (
        !(await confirm({
          title: 'Generate an image?',
          body: providerNotice + (reference ? ' Includes the selected reference image.' : ''),
          yes: 'Generate image',
        }))
      )
        return;
      const item = await client.generateImage(prompt.trim(), c.format, reference || null);
      addAsset(item);
      if (edit.latest.current === c) pick(item.id);
      else toast('New image added to Media library.');
    });
  return (
    <div className="vc-stack" onFocus={clock.pause}>
      <h2>Media</h2>
      <button type="button" className="vc-link vc-panel-link" onClick={() => select('Product')}>
        {s.productLayer ? 'Edit product layer' : 'Place a product over this background'}
      </button>
      <div
        className="vc-dropzone"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void attach([...e.dataTransfer.files]);
        }}
      >
        <FileButton
          className="vc-btn"
          label="Upload visual"
          accept={visualAccept}
          disabled={busy}
          onFiles={attach}
          multiple
        >
          {busy ? <Spinner /> : <ImagePlus size={16} />}Upload visual
        </FileButton>
        <small>Drop a photo or clip · 64 MiB each</small>
      </div>
      <ErrorLine text={error} />
      {capabilities.image ? (
        <details>
          <summary>Generate an image</summary>
          <div className="vc-stack">
            <TextField
              label="Art direction"
              lines={4}
              max={3000}
              value={prompt}
              onChange={setPrompt}
              placeholder="Describe the subject, setting, lighting and perspective…"
            />
            <button
              type="button"
              className="vc-link"
              onClick={() =>
                setPrompt(
                  [c.product, c.brief, 'Palette ' + c.brand.accent + ', ' + c.brand.base]
                    .filter(Boolean)
                    .join('. ')
                    .slice(0, 3000),
                )
              }
            >
              Use campaign brief
            </button>
            <Options
              label="Reference image"
              options={[
                { id: '', name: 'None' },
                ...visuals.filter((a) => a.mime.startsWith('image/')).map((a) => ({ id: a.id, name: a.name })),
              ]}
              value={reference}
              onChange={setReference}
            />
            <button
              type="button"
              className="vc-btn vc-primary"
              disabled={!prompt.trim() || busy}
              onClick={() => void generate()}
            >
              {busy ? <Spinner /> : <Sparkles size={16} />}Generate image
            </button>
          </div>
        </details>
      ) : !client.signedIn ? (
        <button type="button" className="vc-link" onClick={signIn}>
          <Sparkles size={16} />
          Sign in for AI generation
        </button>
      ) : (
        <small>Provider image generation needs a configured image provider in Administration.</small>
      )}
      {!!visuals.length && (
        <>
          <h3>My visuals</h3>
          <div className="vc-picks vc-scroll-picks">
            {visuals.map((a) => (
              <button
                type="button"
                key={a.id}
                aria-label={'Use ' + a.name}
                title={a.name}
                aria-pressed={a.id === s.media}
                onClick={() => pick(a.id)}
              >
                <AssetPreview asset={a} />
              </button>
            ))}
          </div>
        </>
      )}
      {asset?.mime.startsWith('image/') && (
        <button type="button" className="vc-btn" onClick={() => setCutout(true)}>
          <Eraser size={16} />
          Remove solid background
        </button>
      )}
      {asset?.mime.startsWith('video/') && clip && clipDuration && (
        <>
          <div className="vc-row">
            <h3>Clip trim</h3>
            <small>{clipDuration.toFixed(1)}s source</small>
          </div>
          <Slider
            label="Clip start"
            value={clip.start}
            min={0}
            max={Math.max(0, clip.end - 0.1)}
            step={0.01}
            display={clip.start.toFixed(2) + 's'}
            onChange={(start) => shot(index, { start })}
          />
          {c.kind !== 'still' && (
            <>
              <Slider
                label="Clip end"
                value={clip.end}
                min={Math.min(clip.duration, clip.start + 0.1)}
                max={clip.duration}
                step={0.01}
                display={clip.end.toFixed(2) + 's'}
                onChange={(clipEnd) => shot(index, { clipEnd })}
              />
              <small>The selected {clip.length.toFixed(2)}s loops to fill the scene.</small>
              <Toggle
                label="Use original clip audio"
                checked={!!s.clipVolume}
                onChange={(yes) => shot(index, { clipVolume: yes ? 1 : 0 })}
              />
              {!!s.clipVolume && (
                <Slider
                  label="Clip volume"
                  min={0.01}
                  value={s.clipVolume}
                  onChange={(clipVolume) => shot(index, { clipVolume })}
                />
              )}
              <small>
                Use audio you have permission to share. Clip audio mixes with voiceover and soundtrack in video exports.
              </small>
            </>
          )}
          <button type="button" className="vc-link" onClick={() => shot(index, { start: 0, clipEnd: undefined })}>
            Reset clip trim
          </button>
        </>
      )}
      <div className="vc-row">
        <h3>Framing</h3>
        <IconButton icon={RotateCcw} label="Reset framing" onClick={() => frame(defaultCrop())} />
      </div>
      <Toggle
        label={'Adjust only ' + FORMATS[c.format].name}
        checked={local}
        onChange={(value) => shot(index, setLocalCrop(s, c.format, value))}
      />
      <small>
        {local
          ? 'Zoom, position and fit apply to this size. Turn off to restore the shared framing.'
          : independent.length
            ? 'Changes apply to all sizes except ' + independent.map((id) => FORMATS[id].name).join(', ') + '.'
            : 'Zoom, position and fit apply to every size of this scene.'}
      </small>
      <div className="vc-group">
        <button type="button" aria-pressed={crop.fit === 'fill'} onClick={() => frame({ fit: 'fill' })}>
          Fill
        </button>
        <button type="button" aria-pressed={crop.fit === 'contain'} onClick={() => frame({ fit: 'contain', zoom: 1 })}>
          Fit entire image
        </button>
      </div>
      <Slider label="Zoom" min={1} max={3} value={crop.zoom} onChange={(zoom) => frame({ zoom })} />
      <Slider label="Horizontal position" value={crop.x} onChange={(x) => frame({ x })} />
      <Slider label="Vertical position" value={crop.y} onChange={(y) => frame({ y })} />
      <Slider
        label="Exposure"
        min={-0.6}
        max={0.6}
        value={s.exposure}
        onChange={(exposure) => shot(index, { exposure })}
      />
      <Toggle
        label={c.shots.some((s) => s.productLayer) ? 'Black and white backgrounds' : 'Black and white across scenes'}
        checked={c.monochrome}
        onChange={(monochrome) => change({ monochrome })}
      />
      {c.shots.length > 1 && (
        <button
          type="button"
          className="vc-btn"
          onClick={async () => {
            if (
              !(await confirm({
                title: 'Set the same background for every scene?',
                body: 'Copy this visual, framing, exposure and clip trim. Keep each scene’s words, motion and product. This mutes the original clip audio on other scenes.',
                yes: 'Apply background',
              }))
            )
              return;
            const { media, x, y, zoom, fit, crops, exposure, start, clipEnd } = s;
            change({
              shots: c.shots.map((item, i) =>
                i === index
                  ? item
                  : { ...item, media, x, y, zoom, fit, crops, exposure, start, clipEnd, clipVolume: undefined },
              ),
            });
            toast('Background copied to all scenes.');
          }}
        >
          Apply background to all scenes
        </button>
      )}
      <hr />
      <h3>Studio images</h3>
      <div className="vc-picks">
        {ART.map((id) => (
          <button
            type="button"
            key={id}
            aria-label={'Use ' + artLabel[id]}
            title={artLabel[id]}
            aria-pressed={id === s.media}
            onClick={() => pick(id)}
          >
            {mediaUrl(id) ? (
              <img src={mediaUrl(id)} alt="" loading="lazy" />
            ) : (
              <span
                style={{
                  color: c.brand.ink,
                  background:
                    id === 'plain'
                      ? c.brand.base
                      : 'radial-gradient(ellipse at top right, ' + c.brand.accent + ', ' + c.brand.base + ')',
                }}
              >
                {id === 'plain' ? 'Solid' : 'Abstract'}
              </span>
            )}
          </button>
        ))}
      </div>
      {cutout && asset && (
        <Cutout
          asset={asset}
          apply={(media) => shot(index, { media, ...defaultCrop(), crops: undefined, fit: 'contain' })}
          close={() => setCutout(false)}
        />
      )}
    </div>
  );
}
