import { useEffect, useRef, useState, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Download, ScanSearch } from 'lucide-react';
import { Modal } from '../campaign/common';
import { saveFile } from '../campaign/export';
import { CAPTION_BOX, SAFE_ZONE } from '../video/compositor/layout';
import { FRAME_SIZE } from '../video/compositor';
import { clockLabel, frameAtTime, openMasterFrames, type MasterFrames } from '../utils/masterFrames';

function FrameGuides() {
  const { x0, x1, y0, y1 } = SAFE_ZONE;
  const { width, height } = FRAME_SIZE;
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`}>
      <path
        fill="black"
        opacity=".52"
        fillRule="evenodd"
        d={`M0 0H${width}V${height}H0Z M${x0} ${y0}H${x1}V${y1}H${x0}Z`}
      />
      <g fill="none" stroke="white" strokeWidth="4">
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} />
        <path d={`M${CAPTION_BOX.x0} ${CAPTION_BOX.y0}H${CAPTION_BOX.x1}`} strokeDasharray="20 14" />
      </g>
    </svg>
  );
}

function FrameViewer({ source, start }: { source: MasterFrames; start: number }) {
  const { times, width, height } = source;
  const last = times.length - 1;
  const [input, setInput] = useState(() => String(frameAtTime(times, start)));
  const number = Number(input);
  const valid = input !== '' && Number.isSafeInteger(number) && number >= 0 && number <= last;
  const [shown, setShown] = useState<number>();
  const [error, setError] = useState('');
  const [guides, setGuides] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const queue = useRef(Promise.resolve());
  const ready = valid && number === shown;
  const vertical = width * FRAME_SIZE.height === height * FRAME_SIZE.width;
  const seek = (i: number) => setInput(String(Math.max(0, Math.min(last, i))));

  useEffect(() => {
    let live = true;
    setError('');
    if (!valid) return;
    // One decoder, last request wins. Never relabel the previous picture or
    // let an old seek overwrite the canvas after the user moves on.
    queue.current = queue.current
      .then(async () => {
        if (!live) return;
        const frame = await source.read(number);
        if (!live) return;
        const ctx = canvas.current?.getContext('2d');
        if (!ctx) throw new Error('The frame could not be displayed.');
        ctx.drawImage(frame, 0, 0);
        setShown(number);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : 'This frame could not be decoded.');
      });
    return () => {
      live = false;
    };
  }, [number, valid, source]);

  function download() {
    if (!ready) return;
    canvas.current?.toBlob((blob) => {
      if (!canvas.current) return;
      if (blob) saveFile(blob, `verio-master-frame-${String(number).padStart(4, '0')}.png`);
      else setError('The frame could not be saved. Try again.');
    }, 'image/png');
  }

  return (
    <div className="vm-inspection">
      <div className="vm-viewer" aria-busy={valid && !ready && !error}>
        <div
          style={{ aspectRatio: `${width}/${height}`, width: `min(100%, calc(var(--vm-height) * ${width / height}))` }}
        >
          <canvas
            ref={canvas}
            role="img"
            width={width}
            height={height}
            aria-label={ready ? `Decoded master frame ${number}` : 'Master frame'}
            hidden={!ready}
          />
          {ready && guides && <FrameGuides />}
        </div>
        {!ready && <span>{!valid ? 'Enter a frame number' : error ? 'Frame unavailable' : 'Reading frame…'}</span>}
      </div>
      <div className="vm-controls">
        <div>
          <p className="ember-overline">Finished file</p>
          <h3>
            {width} × {height} · {times.length} frames
          </h3>
        </div>
        <div>
          <div className="vm-row">
            <label>
              Frame{' '}
              <input
                className="field-input"
                type="number"
                min={0}
                max={last}
                step={1}
                value={input}
                aria-invalid={!valid}
                onChange={(e) => setInput(e.target.value)}
              />
            </label>
            <output aria-live="polite">{ready ? clockLabel(times[number]) : '—'}</output>
          </div>
          <input
            className="vm-timeline"
            type="range"
            min={0}
            max={last}
            step={1}
            value={valid ? number : (shown ?? 0)}
            aria-label="Master frame position"
            aria-valuetext={valid ? `Frame ${number}, ${clockLabel(times[number])}` : undefined}
            onChange={(e) => seek(e.target.valueAsNumber)}
          />
          <div className="vm-row">
            <button className="vc-btn" type="button" disabled={!valid || !number} onClick={() => seek(number - 1)}>
              <ChevronLeft size={16} /> Previous frame
            </button>
            <button
              className="vc-btn"
              type="button"
              disabled={!valid || number === last}
              onClick={() => seek(number + 1)}
            >
              Next frame <ChevronRight size={16} />
            </button>
          </div>
          <div className="vm-shortcuts">
            <button className="vc-link" type="button" onClick={() => seek(0)}>
              Opening
            </button>
            {times[0] < 5 && times[last] >= 5 && (
              <button className="vc-link" type="button" onClick={() => seek(frameAtTime(times, 5 - 1e-7))}>
                Before 5 s
              </button>
            )}
            <button className="vc-link" type="button" onClick={() => seek(last)}>
              Last frame
            </button>
          </div>
          {!valid && <p role="alert">Choose a whole frame from 0 to {last}.</p>}
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="vc-note">
          {vertical && (
            <label>
              <input type="checkbox" checked={guides} onChange={(e) => setGuides(e.target.checked)} /> Show safe zone
              and caption band
            </label>
          )}
          {guides && <p>Keep key text inside the box. The lower band marks the studio’s caption area.</p>}
          <p>
            Check the opening claim, type, captions and required wording. These visual checks do not change File QA.
          </p>
        </div>
        <div className="vm-row">
          <button className="vc-btn" type="button" disabled={!ready} onClick={download}>
            <Download size={16} /> Save frame PNG
          </button>
          <small>Without guides</small>
        </div>
      </div>
    </div>
  );
}

function Review({ url, start }: { url: string; start: number }) {
  const [source, setSource] = useState<MasterFrames>();
  const [error, setError] = useState('');
  useEffect(() => {
    const stop = new AbortController();
    void openMasterFrames(url, stop.signal)
      .then((result) => {
        if (!stop.signal.aborted) setSource(result);
      })
      .catch((e: unknown) => {
        if (!stop.signal.aborted) setError(e instanceof Error ? e.message : 'Could not open the selected master.');
      });
    return () => stop.abort();
  }, [url]);
  if (error) return <p role="alert">{error}</p>;
  if (!source) return <p role="status">Reading the finished video…</p>;
  return <FrameViewer source={source} start={start} />;
}

/** Keyed by stored URL. Inspection can never survive a master replacement. */
export function MasterFrameReview({ url, player }: { url: string; player: RefObject<HTMLVideoElement | null> }) {
  const [start, setStart] = useState<number>();
  return (
    <>
      <button
        type="button"
        className="btn btn-outline btn-sm shrink-0"
        aria-haspopup="dialog"
        onClick={() => {
          player.current?.pause();
          setStart(player.current?.currentTime ?? 0);
        }}
      >
        <ScanSearch className="size-4" />
        Inspect frames
      </button>
      {start !== undefined && (
        <div className="vc contents">
          <Modal wide title="Inspect master frames" onClose={() => setStart(undefined)}>
            <Review url={url} start={start} />
          </Modal>
        </div>
      )}
    </>
  );
}
