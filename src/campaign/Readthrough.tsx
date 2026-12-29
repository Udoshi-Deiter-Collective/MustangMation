import { useEffect, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { FORMAT_WINDOWS, narrationFit, scriptTokens } from '../utils/narrationTimeline';
import type { VideoFormat } from '../types/pipeline';
import { ErrorLine, Spinner, useTask } from './common';
import { useCreative } from './studio';

export function Readthrough({ text, format, disabled }: { text: string; format: VideoFormat; disabled: boolean }) {
  const { client, capabilities, production } = useCreative();
  const [preview, setPreview] = useState<Blob>();
  const [url, setUrl] = useState('');
  const [seconds, setSeconds] = useState(0);
  const request = useRef<AbortController | null>(null);
  const { busy, run, error, setError } = useTask();
  const words = scriptTokens(text).length;
  const { minSec, maxSec } = FORMAT_WINDOWS[format];
  const fit = seconds && narrationFit(seconds, words, format);
  const otherVoice = production?.settings?.routing.voiceover !== 'studio';
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!preview) return;
    const src = URL.createObjectURL(preview);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [preview]);

  return (
    <div className="vc-stack vc-readthrough">
      <div className="vc-row">
        <small>
          {words} {words === 1 ? 'word' : 'words'} · Target {minSec}–{maxSec} seconds
        </small>
        {capabilities.localVoice && !url && (
          <button
            className="vc-btn"
            type="button"
            disabled={busy || disabled || !words || text.length > 2200}
            onClick={() =>
              void run(async () => {
                const ctrl = new AbortController();
                request.current = ctrl;
                setPreview(await client.previewSpeech(text, ctrl.signal));
              })
            }
          >
            {busy ? <Spinner /> : <Volume2 size={16} />}Check timing with local voice
          </button>
        )}
      </div>
      {url && (
        <audio
          controls
          aria-label="Local voice preview"
          src={url}
          onLoadedMetadata={(e) => {
            if (Number.isFinite(e.currentTarget.duration)) setSeconds(e.currentTarget.duration);
          }}
          onError={() => setError('The preview could not be played.')}
        />
      )}
      {fit ? (
        <div role="status">
          {'problem' in fit ? (
            <p className="vc-timing-alert">{fit.problem.replace('; this format', '. This format')}</p>
          ) : (
            <p>Estimated fit • {fit.durationSec.toFixed(1)} seconds with the local voice.</p>
          )}
          <small>
            {otherVoice ? 'Your configured voice may have a different pace. ' : ''}This preview is temporary. Video
            Producer measures the final take.
          </small>
        </div>
      ) : null}
      <ErrorLine text={error} />
    </div>
  );
}
