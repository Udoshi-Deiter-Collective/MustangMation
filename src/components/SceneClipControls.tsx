import { useEffect, useState } from 'react';
import { PROVIDERS } from '../types/admin';
import type { SceneClip } from '../types/media';
import type { StoryboardScene } from '../types/pipeline';
import { studioRequest } from '../utils/studioRequest';

export function SceneClipControls({ topicCode, scene, provider }: {
  topicCode: string;
  scene: StoryboardScene;
  provider: SceneClip['provider'];
}) {
  const [clip, setClip] = useState<SceneClip | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = `/api/media/scene-clips/${encodeURIComponent(topicCode)}/${scene.sceneNumber}`;

  useEffect(() => {
    let active = true;
    studioRequest<SceneClip | null>(url).then((result) => { if (active) setClip(result); })
      .catch((issue) => { if (active) setError((issue as Error).message); });
    return () => { active = false; };
  }, [url]);

  async function update(refresh: boolean) {
    setBusy(true);
    setError('');
    try {
      setClip(await studioRequest<SceneClip | null>(url, 'POST', refresh
        ? { refresh: true }
        : { prompt: scene.visualAction?.trim() || scene.assetPrompt }));
    } catch (issue) {
      setError((issue as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-white/10 p-3">
      <p className="text-xs font-medium text-slate-200">Scene clip · {PROVIDERS[clip?.provider ?? provider].label}</p>
      <p className="text-xs text-slate-400">Preview or download this clip separately from the master. Generation uses provider credits.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void update(clip?.status === 'pending')} className="min-h-9 rounded-md border border-white/15 px-3 text-xs text-slate-100 disabled:opacity-50">
          {clip?.status === 'pending' ? 'Check clip status' : clip ? 'Generate another clip' : 'Generate scene clip'}
        </button>
        {clip?.status === 'pending' && <span role="status" className="text-xs text-slate-400">Processing at the provider</span>}
        {clip?.status === 'failed' && <span role="status" className="text-xs text-[#FF9CAF]">The provider did not complete this clip.</span>}
      </div>
      {clip?.downloadUrl && <div className="space-y-2">
        <video controls playsInline preload="none" className="max-h-64 max-w-full" src={clip.downloadUrl} />
        <a className="inline-block text-xs text-[#00F5A0] underline" href={clip.downloadUrl} download>Download scene clip</a>
      </div>}
      {error && <p role="alert" className="text-xs text-[#FF9CAF]">{error}</p>}
      <a href="https://runwayml.com" target="_blank" rel="noreferrer" className="inline-block text-xs text-slate-400 underline">Powered by Runway</a>
    </div>
  );
}
