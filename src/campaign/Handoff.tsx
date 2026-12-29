import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Clapperboard, Download, ShieldCheck, Volume2 } from 'lucide-react';
import { type PublishPlatformId } from '../types/admin';
import { PLATFORM_LABELS } from '../components/PublishDestinations';
import { referenceBytes } from '../utils/scriptReferences';
import { useCreative } from './studio';
import { campaignChecks, campaignCopy } from './model';
import { useTask, Modal, ErrorLine, Note, Spinner, Toggle } from './common';
import { type Controls } from './inspector';
import { fetchFile } from './client';
import { fileName } from './batch';
import { renderOne } from './export';

export function ProductionDialog({ edit, close }: { edit:Controls['edit'];close: () => void }) {
  const { client,library,production } = useCreative();
  const { c,save,change } = edit;
  const [include,setInclude] = useState(true);
  const {busy,error,run} = useTask();
  const ids = new Set([...c.shots.map(s => s.media),c.brand.logo]);
  const files = library.assets.filter(a => ids.has(a.id));
  const available = files.filter(a => a.bytes <= referenceBytes);
  const start = () => run(async () => {
    await save();
    const refs = [];
    for (const asset of include ? available : []) refs.push(await fetchFile(asset,client.source(asset.id)));
    const topic = await production!.produce(c,refs);
    change({stageTopic:topic});await save();
    production!.open(2,topic);
  });
  return <Modal title="Send to video studio" onClose={close} locked={busy}>
    <div className="vc-stack">
      <p>Create a production brief from the current copy, audience, brand and direction. Write a script and storyboard, generate footage or animate panels, then mix and check the master.</p>
      {files.length > 0 && <Toggle checked={include} onChange={setInclude} label={'Attach ' + available.length + ' uploaded visual references'}/>}
      {files.length !== available.length && <Note>Reference files larger than 20 MiB stay in the media library.</Note>}
      <Note>Opening the script writer does not run a paid provider. Reference files are available for this session.</Note>
      <ErrorLine text={error}/>
      {c.stageTopic && <button type="button" className="vc-btn" onClick={() => production?.open(2,c.stageTopic!)}>Open linked production</button>}
      <button type="button" className="vc-btn vc-primary" onClick={() => void start()} disabled={busy}>
        {busy ? <Spinner/> : <Clapperboard size={16}/>}Create production brief
      </button>
    </div>
  </Modal>;
}

export function PublishDialog({ controls, close }: { controls:Controls; close:() => void }) {
  const { edit,select,openExport } = controls;
  const { c,change } = edit;
  const { client,library,production,signIn } = useCreative();
  const [destinations,setDestinations] = useState<PublishPlatformId[]>([]);
  const [progress,setProgress] = useState<{n:number;label:string}>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(),[]);
  const {busy,error,run} = useTask();
  const hasSound = c.shots.some(s=>s.clipVolume) || (c.voice?.volume ?? 0) > 0 || (c.soundtrack?.volume ?? 0) > 0;
  const readiness = production?.settings?.platformReadiness;
  const current = production?.masters[edit.id];
  const selected = destinations.filter(id => readiness?.[id]);
  const warnings = campaignChecks(c);
  const next = (part: Parameters<Controls['select']>[0]) => {close();select(part);};
  const send = () => run(async () => {
    if (!production) return;
    const doc = await edit.save();
    if (!doc.approved) throw new Error('Approve the current version before preparing this master.');
    const task = new AbortController();
    controller.current = task;
    try {
      setProgress({n:0,label:'Preparing your master'});
      const blob = await renderOne({ campaign:doc.content,master:doc,client,assets:library.assets,time:0,output:'movie',signal:task.signal,
        report:(pct,label) => setProgress({n:pct*.92,label}),
      });
      if (task.signal.aborted) return;
      setProgress({n:.95,label:'Measuring video and audio'});
      const file = new File([blob],fileName(c.title) + '.mp4',{type:'video/mp4'});
      await production.publish(doc,file,selected,task.signal);
      close();
    } catch (e) {
      if (!task.signal.aborted) throw e;
    } finally { controller.current=null;setProgress(undefined); }
  });
  return <Modal title="Prepare for publishing" onClose={close} locked={busy}>
    <div className="vc-stack">
      {progress ? <>
        <p role="status">{progress.label}</p><progress className="vc-progress" max={1} value={progress.n}/>
        <button type="button" className="vc-btn" onClick={() => controller.current?.abort()}>Cancel</button>
      </> : <>
        {current && <Note>Version {current.revision} already has a master. <button type="button" className="vc-link" onClick={() => production?.open(current.passed ? 5 : 4,current.topic)}>
          {current.passed ? 'Open publisher' : 'Review file checks'}</button></Note>}
        <p>Prepare the original creative for Shorts, TikTok and Reels. File checks run before you review channel copy and confirm each release in the Publisher.</p>
        {c.kind === 'still' || c.format !== 'story' ? <>
          <Note>Use a 9:16 video or animation for short-form publishing. Check your crop after resizing.</Note>
          <button type="button" className="vc-btn vc-primary" onClick={() => {
            change({format:'story',kind:c.kind === 'still' ? 'video' : c.kind});close();
          }}>Adapt to vertical video</button>
        </> : !hasSound ? <>
          <Note>Publishing requires an audio track. Turn on original clip audio in Media, or add a voiceover or soundtrack you have permission to use. Silent video is available through Export.</Note>
          <button type="button" className="vc-btn" onClick={() => next('Audio')}><Volume2 size={16}/>Add audio</button>
        </> : !production ? <>
          <Note>Connect your channels and publish from an account. Download your guest work before leaving.</Note>
          <button type="button" className="vc-btn" onClick={signIn}>Sign in for publishing</button>
        </> : !edit.approved || warnings.length > 0 ? <>
          <ErrorLine text={warnings.join(' ')}/>
          <button type="button" className="vc-btn vc-primary" onClick={() => next('Review')}><ShieldCheck size={16}/>Review and approve</button>
        </> : <>
          <div className="vc-row"><h3>Destinations</h3><small>1080 × 1920 · {c.duration}s</small></div>
          {(Object.keys(PLATFORM_LABELS) as PublishPlatformId[]).map(id => <div key={id} className="vc-row">
            <Toggle label={PLATFORM_LABELS[id]} checked={selected.includes(id)} disabled={!readiness?.[id]}
              onChange={check => setDestinations(check ? [...selected,id] : selected.filter(key => key !== id))}/>
            <small>{readiness?.[id] ? 'Connected' : 'Connect account'}</small>
          </div>)}
          {production.channels && <button type="button" className="vc-link" onClick={production.channels}>Manage connections</button>}
          <h3>Post copy</h3><p className="vc-lines">{campaignCopy(c)}</p>
          <Note>{!selected.length && 'You can run file checks before connecting channels. '}No social posts are sent in this step.</Note>
          <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void send()}>
            {busy ? <Spinner/> : <ArrowRight size={16}/>}{selected.length ? 'Prepare for ' + selected.length + ' channel' + (selected.length === 1 ? '' : 's') : 'Prepare and check master'}
          </button>
        </>}
        <button type="button" className="vc-link" onClick={() => {close();openExport();}}><Download size={15}/>Export a file</button>
      </>}
      <ErrorLine text={error}/>
    </div>
  </Modal>;
}
