import { useState } from 'react';
import { ArrowRight, Copy, Eraser, ImagePlus, RotateCcw, X } from 'lucide-react';
import { type Controls } from './inspector';
import { defaultCrop, FORMATS, PACKSHOT_SAMPLE, PRODUCT_MOTION, type ProductPose, type ProductLayer } from './model';
import { isolateProduct, newProduct, positionProduct, productPose } from './product';
import { AssetPreview, ErrorLine, FileButton, IconButton, Options, Slider, Spinner, Toggle, useTask } from './common';
import { logoAccept } from './client';
import { Cutout } from './Cutout';
import { useCreative } from './studio';

export function ProductPanel({ edit, index, clock, select }: Controls) {
  const { c, change, shot } = edit;
  const { library, upload, toast, confirm } = useCreative();
  const { run, error, busy } = useTask();
  const [cutout, setCutout] = useState(false);
  const scene = c.shots[index];
  const layer = scene.productLayer;
  const photos = library.assets.filter((a) => a.mime.startsWith('image/'));
  const asset = photos.find((a) => a.id === layer?.asset);
  const background = photos.find((a) => a.id === scene.media);
  const local = !!layer?.placements?.[c.format];
  const pose = productPose(c, scene);
  const set = (productLayer?: ProductLayer) => shot(index, { productLayer });
  const choose = (id: string) => {
    clock.pause();
    set(layer ? { ...layer, asset: id } : newProduct(id));
  };
  const position = (patch: ProductPose) => {
    if (layer) set(positionProduct(layer, c.format, patch));
  };
  const add = ([file]: File[]) =>
    run(async () => {
      if (!file || !logoAccept.split(',').includes(file.type))
        throw new Error('Choose a PNG, JPEG or WebP product image.');
      const [item] = await upload([file]);
      if (edit.latest.current === c) choose(item.id);
      else toast('Product photo added to Media library.');
    });
  const all = async () => {
    if (!layer) return;
    if (
      c.shots.some((item, i) => i !== index && item.productLayer) &&
      !(await confirm({
        title: 'Replace other product layers?',
        body: 'Use the current product, its framing and motion on every scene. All background media will stay in place.',
        yes: 'Apply to all scenes',
      }))
    )
      return;
    change({ shots: c.shots.map((s) => ({ ...s, productLayer: layer })) });
    toast('Product copied to all scenes.');
  };
  return (
    <div className="vc-stack" onFocus={clock.pause}>
      <h2>Product layer</h2>
      {!layer && (
        <p>
          Place a product on top of a photo, clip or color. Start with a transparent image or remove a plain backdrop.
        </p>
      )}
      <div className="vc-inline">
        <FileButton label="Upload product" accept={logoAccept} onFiles={add} disabled={busy}>
          {busy ? <Spinner /> : <ImagePlus size={16} />}Upload product
        </FileButton>
        {!layer && (
          <button type="button" className="vc-link" onClick={() => choose(PACKSHOT_SAMPLE)}>
            Try a sample
          </button>
        )}
        {layer && (
          <button type="button" className="vc-link" onClick={() => set()}>
            <X size={15} />
            Remove product
          </button>
        )}
      </div>
      <ErrorLine text={error} />
      {background && !layer && (
        <button
          type="button"
          className="vc-btn"
          onClick={() => {
            shot(index, {
              productLayer: newProduct(background.id),
              media: 'plain',
              ...defaultCrop(),
              exposure: 0,
              crops: undefined,
            });
          }}
        >
          Move current photo onto a solid color
        </button>
      )}
      {photos.length > 0 && (
        <div className="vc-picks vc-scroll-picks">
          {photos.map((a) => (
            <button
              key={a.id}
              type="button"
              aria-label={'Place ' + a.name}
              aria-pressed={a.id === layer?.asset}
              title={a.name}
              onClick={() => choose(a.id)}
            >
              <AssetPreview asset={a} />
            </button>
          ))}
        </div>
      )}
      {layer && (
        <>
          {asset && (
            <button type="button" className="vc-btn" onClick={() => setCutout(true)}>
              <Eraser size={16} />
              Remove solid background
            </button>
          )}
          <div className="vc-row">
            <h3>Scene {index + 1} · Position</h3>
            <IconButton
              label="Reset product position"
              icon={RotateCcw}
              onClick={() => position({ x: undefined, y: undefined, angle: undefined, size: undefined })}
            />
          </div>
          <Toggle
            label={'Adjust product only for ' + FORMATS[c.format].name}
            checked={local}
            onChange={(value) => set(isolateProduct(layer, c.format, value))}
          />
          <small>
            Drag on the canvas or use the sliders.{' '}
            {local ? 'Turn off to restore the shared position.' : 'Automatic positioning adapts to each size.'}
          </small>
          <Slider label="Product size" value={pose.size} min={0.1} max={1.5} onChange={(size) => position({ size })} />
          <Slider label="Product horizontal position" value={pose.x} onChange={(x) => position({ x })} />
          <Slider label="Product vertical position" value={pose.y} onChange={(y) => position({ y })} />
          <Slider
            label="Rotation"
            min={-90}
            max={90}
            step={1}
            value={pose.angle}
            display={pose.angle + '°'}
            onChange={(angle) => position({ angle })}
          />
          <Slider label="Shadow" value={layer.shadow} onChange={(shadow) => set({ ...layer, shadow })} />
          {c.kind !== 'still' && (
            <Options
              label="Product motion"
              value={layer.motion}
              options={PRODUCT_MOTION}
              onChange={(motion) => set({ ...layer, motion })}
            />
          )}
          <button type="button" className="vc-link vc-panel-link" onClick={() => select('Media')}>
            Change background <ArrowRight size={16} />
          </button>
          {c.shots.length > 1 && (
            <button type="button" className="vc-btn" onClick={() => void all()}>
              <Copy size={16} />
              Apply product to all scenes
            </button>
          )}
          {asset && cutout && <Cutout asset={asset} close={() => setCutout(false)} apply={(id) => choose(id)} />}
        </>
      )}
      {!layer && (
        <small>
          Product images stay separate from the setting. Use Media to change the background without altering the label.
        </small>
      )}
    </div>
  );
}
