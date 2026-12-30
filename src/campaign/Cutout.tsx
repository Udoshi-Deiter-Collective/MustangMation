import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { type Asset } from './model';
import { useCreative } from './studio';
import { ErrorLine, Modal, Slider, Spinner, useTask } from './common';
import { fetchFile, messageOf } from './client';

// Remove only background pixels connected to the outer edge. A light product
// label surrounded by a different color stays intact.
export function keyBackground(data: ImageData, threshold: number, sample: number) {
  const { width: w, height: h, data: bytes } = data;
  const visited = new Uint8Array(w * h);
  const stack = new Uint32Array(w * h);
  const [r, g, b] = bytes.slice(sample * 4, sample * 4 + 3);
  const limit = (threshold + 12) ** 2;
  let count = 0;
  function push(index: number) {
    if (!visited[index]) {
      stack[count++] = index;
      visited[index] = 1;
    }
  }
  for (let i = 0; i < w; i++) {
    push(i);
    push((h - 1) * w + i);
  }
  for (let i = 0; i < h; i++) {
    push(w * i);
    push(w * i + w - 1);
  }
  while (count) {
    const index = stack[--count];
    const i = index * 4;
    const delta = (bytes[i] - r) ** 2 + (bytes[i + 1] - g) ** 2 + (bytes[i + 2] - b) ** 2;
    if (delta >= limit) continue;
    bytes[i + 3] = Math.round((bytes[i + 3] * Math.max(0, Math.sqrt(delta) - threshold)) / 12);
    if (index >= w) push(index - w);
    if (index < (h - 1) * w) push(index + w);
    if (index % w) push(index - 1);
    if (index % w !== w - 1) push(index + 1);
  }
}

export function Cutout({ asset, apply, close }: { asset: Asset; apply: (media: string) => void; close: () => void }) {
  const { client, upload } = useCreative();
  const [image, setImage] = useState<ImageBitmap>();
  const [threshold, setThreshold] = useState(36);
  const [sample, setSample] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { busy, run, error, setError } = useTask();
  useEffect(() => {
    let alive = true;
    let bitmap: ImageBitmap | undefined;
    void fetchFile(asset, client.source(asset.id))
      .then((file) => createImageBitmap(file))
      .then((result) => {
        if (!alive) return result.close();
        bitmap = result;
        setImage(result);
      })
      .catch((e) => setError(messageOf(e)));
    return () => {
      alive = false;
      bitmap?.close();
    };
  }, [asset, client]);
  useEffect(() => {
    if (!canvas.current || !image) return;
    const ctx = canvas.current.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
    const w = (ctx.canvas.width = Math.max(1, Math.round(image.width * scale)));
    const h = (ctx.canvas.height = Math.max(1, Math.round(image.height * scale)));
    ctx.drawImage(image, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h);
    keyBackground(pixels, threshold, sample);
    ctx.putImageData(pixels, 0, 0);
  }, [image, threshold, sample]);
  return (
    <Modal title="Remove a solid background" onClose={close} locked={busy}>
      <div className="vc-stack">
        <p>Best for a product on a plain backdrop. Click the background to sample its color, then adjust the edge.</p>
        <div className="vc-checker">
          <canvas
            ref={canvas}
            aria-label="Transparent cutout preview"
            onClick={(e) => {
              const el = e.currentTarget;
              const box = el.getBoundingClientRect();
              const x = Math.min(el.width - 1, Math.floor(((e.clientX - box.left) * el.width) / box.width));
              const y = Math.min(el.height - 1, Math.floor(((e.clientY - box.top) * el.height) / box.height));
              setSample(y * el.width + x);
            }}
          />
        </div>
        <Slider
          label="Color tolerance"
          min={0}
          max={220}
          step={1}
          value={threshold}
          display={String(threshold)}
          onChange={setThreshold}
        />
        <div className="vc-group">
          {['Top left', 'Top right', 'Bottom left', 'Bottom right'].map((name, i) => (
            <button
              type="button"
              key={name}
              onClick={() => {
                const el = canvas.current!;
                setSample((i > 1 ? (el.height - 1) * el.width : 0) + (i % 2 ? el.width - 1 : 0));
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <small>A new transparent PNG is saved at up to 2048 px. The original stays in your library.</small>
        <ErrorLine text={error} />
        <button
          type="button"
          className="vc-btn vc-primary"
          disabled={!image || busy}
          onClick={() =>
            void run(async () => {
              const blob = await new Promise<Blob | null>((resolve) => canvas.current!.toBlob(resolve, 'image/png'));
              if (!blob) throw new Error('Unable to create the cutout.');
              const [item] = await upload([
                new File([blob], 'cutout-' + asset.name.slice(0, 90) + '.png', { type: 'image/png' }),
              ]);
              apply(item.id);
              close();
            })
          }
        >
          {busy ? <Spinner /> : <Check size={16} />} Use cutout
        </button>
      </div>
    </Modal>
  );
}
