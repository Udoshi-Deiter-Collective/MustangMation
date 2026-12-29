import { CaptionEditor } from './CaptionEditor';
import { CAPTION_STYLES } from './motion';
import { useEffect, useRef, useState } from 'react';
import { Captions, Download, Mic, Square, Upload, Volume2, X } from 'lucide-react';
import { ErrorLine, FileButton, IconButton, Note, Options, Slider, Spinner, TextField, Toggle, useTask } from './common';
import { useCreative } from './studio';
import { type Controls, freshTrack, providerNotice } from './inspector';
import { type Asset } from './model';
import { audioAccept } from './client';
import { captionsFor, captionIssue, srtIssue } from './captions';
import { saveFile, subtitleFile } from './export';
import { fileName } from './batch';
import { fetchFile } from './client';

function Track({ channel, edit, clock }: Controls & { channel:'voice'|'soundtrack' }) {
  const { client,library,upload } = useCreative();
  const { busy,run,error } = useTask();
  const [length,setLength] = useState(0);
  const {c,change} = edit;
  const soundtrack = channel === 'soundtrack';
  const title = soundtrack ? 'Soundtrack' : 'Voiceover';
  const track = c[channel];
  const other = c[soundtrack ? 'voice' : 'soundtrack'];
  const items = library.assets.filter(a => a.mime.startsWith('audio/') && a.id !== other?.id);
  const asset = items.find(a => a.id === track?.id);
  useEffect(() => {
    let live = true;
    setLength(0);
    if (asset) void fetchFile(asset,client.source(asset.id)).then(async file => {
      const audio = await new OfflineAudioContext(1,1,48000).decodeAudioData(await file.arrayBuffer());
      if (live) setLength(audio.duration);
    }).catch(() => {});
    return () => { live=false; };
  },[asset,client]);
  const seconds = length && track ? (length-track.start)/(track.rate || 1) : 0;
  const set = (a?: Asset) => change({ [channel]:a ? freshTrack(a.id,soundtrack) : null });
  const update = (patch: Partial<NonNullable<typeof track>>) => change({[channel]:{...track,...patch}},channel+Object.keys(patch).join());
  return <div className="vc-stack">
    <div className="vc-row"><h3>{title}</h3>
      {track && <IconButton icon={X} label={'Remove ' + title} onClick={() => set()}/>}</div>
    {items.length > 0 && <Options label={title + ' file'} options={[{id:'',name:'None'},...items.map(a => ({ id:a.id,name:a.name }))]}
      value={track?.id ?? ''} onChange={id => set(items.find(a => a.id === id))}/>}
    <FileButton label={'Upload ' + title.toLowerCase()} accept={audioAccept} disabled={busy} onFiles={([file]) => run(async () => {
      if (!file.type.startsWith('audio/')) throw new Error('Choose an audio file.');
      set((await upload([file]))[0]);
    })}>{busy ? <Spinner/> : <Upload size={15}/>}Upload {title.toLowerCase()}</FileButton>
    <ErrorLine text={error}/>
    {track && <>
      <Slider label={title + ' volume'} value={track.volume} onChange={volume => update({volume})}/>
      {length > 0 && <>
        <Slider label={title + ' start'} min={0} max={Math.max(.01,Math.min(3600,length - .01))} step={.01} value={track.start} display={track.start.toFixed(2) + 's'}
          onChange={start => update({start})}/>
        {!soundtrack && <>
          <Slider label="Voice speed and pitch" min={.75} max={1.25} step={.01} value={track.rate ?? 1} display={(track.rate ?? 1).toFixed(2)+'×'}
            onChange={rate => update({rate})}/>
          <small>{seconds.toFixed(2)}s of voice · {c.duration}s video</small>
          {!track.loop && seconds > c.duration + .04 && <ErrorLine text="The video ends before the voiceover finishes."/>}
          {!track.loop && seconds < c.duration - .5 && !c.soundtrack && <Note>Your narration ends early. Shorten the video or add an audio bed for channel checks.</Note>}
          <button type="button" className="vc-btn" disabled={seconds < 2.25 || seconds > 112} onClick={() => {
            const duration = Math.max(3,Math.min(90,Math.round(length-track.start)));
            const rate = Math.min(1.25,Math.max(.75,(length-track.start)/duration));
            clock.seek(0); change({duration,voice:{...track,rate,loop:false}});
          }}>Fit video to voiceover</button>
        </>}
      </>}
      <Toggle label={'Loop ' + title.toLowerCase()} checked={track.loop} onChange={loop => update({loop})}/>
    </>}
  </div>;
}

// Store microphone recordings as finite WAVs. Browsers may produce WebM
// recordings with an unknown duration, which cannot be scrubbed or exported.
async function recordingFile(blob: Blob) {
  const rate = 48000;
  const decoded = await new OfflineAudioContext(1,1,rate).decodeAudioData(await blob.arrayBuffer());
  const data = decoded.getChannelData(0);
  const buffer = new ArrayBuffer(44 + data.length * 2);
  const view = new DataView(buffer);
  const label = (offset: number, value: string) => { for (let i=0; i<value.length; i++) view.setUint8(offset+i,value.charCodeAt(i)); };
  const u32 = (pos: number,n: number) => view.setUint32(pos,n,true);
  const u16 = (pos: number,n: number) => view.setUint16(pos,n,true);
  label(0,'RIFF');u32(4,buffer.byteLength-8);label(8,'WAVEfmt ');u32(16,16);
  u16(20,1);u16(22,1);u32(24,rate);u32(28,rate*2);u16(32,2);u16(34,16);label(36,'data');u32(40,data.length*2);
  data.forEach((f,i) => view.setInt16(44+i*2,Math.min(1,Math.max(-1,f))*32767,true));
  return new File([buffer],'Voice take ' + new Date().toISOString().slice(11,19).replaceAll(':','-') + '.wav',{type:'audio/wav'});
}

function Recorder({ edit, clock }: Controls) {
  const { upload } = useCreative();
  const [live,setLive] = useState(false);
  const {busy,run,error,setError} = useTask();
  const state = useRef<{ stream:MediaStream; recorder:MediaRecorder; timer:number } | null>(null);
  const alive = useRef(true);
  const end = () => {
    const handle = state.current;
    if (!handle) return;
    clearTimeout(handle.timer);
    if (handle.recorder.state !== 'inactive') handle.recorder.stop();
    handle.stream.getTracks().forEach(t => t.stop());
    state.current = null;
  };
  useEffect(() => { alive.current=true;return () => { alive.current=false; end(); }; },[]);
  const start = () => run(async () => {
    clock.pause();
    const stream = await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    if (!alive.current) { stream.getTracks().forEach(t => t.stop());return; }
    try {
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onstop = () => {
        end();
        if (!alive.current) return;
        setLive(false);
        void run(async () => {
          const file = await recordingFile(new Blob(chunks,{type:recorder.mimeType}));
          const [asset] = await upload([file]);
          edit.change({voice:freshTrack(asset.id)});
        });
      };
      recorder.onerror = () => {end();setLive(false);setError('Recording stopped. Check microphone access.');};
      recorder.start();
      state.current = {recorder,stream,timer:window.setTimeout(end,90000)};
      setLive(true);
    } catch(e) { stream.getTracks().forEach(t => t.stop()); throw e; }
  });
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return null;
  return <>
    <button type="button" className={'vc-btn' + (live ? ' vc-danger' : '')} disabled={busy} onClick={() => live ? end() : void start()}>
      {busy ? <Spinner/> : live ? <Square size={14}/> : <Mic size={15}/>}{live ? 'Stop and save recording' : 'Record voiceover'}</button>
    {live && <Note>Recording up to 90 seconds. Stop to save the take to Media library. Leaving this tab discards it.</Note>}
    <ErrorLine text={error}/>
  </>;
}

export function AudioPanel(props: Controls) {
  const { edit,clock } = props;
  const { c,change } = edit;
  const { client, capabilities, addAsset, confirm, toast } = useCreative();
  const [timing,setTiming] = useState(false);
  const [voice,setVoice] = useState(capabilities.localVoice ? 'Local' : 'Kore');
  const {busy,run,error} = useTask();
  const cues=captionsFor(c);
  const srtProblem=c.narration.trim()?((c.captionTrack && captionIssue(cues,c.duration))||srtIssue(cues)):'';
  const speak = () => run(async () => {
    const local = voice === 'Local';
    if (!local && !await confirm({ title:'Generate narration?',body:providerNotice,yes:'Generate voice' })) return;
    clock.pause();
    const item = await client.generateVoice(c.narration,local,local ? 'Kore' : voice);
    addAsset(item);
    if (edit.latest.current.narration === c.narration) change({voice:freshTrack(item.id)});
    toast('Voiceover saved in Media library.');
  });
  if (c.kind === 'still') return <div className="vc-stack"><h2>Audio</h2><p>Switch to video to add sound.</p>
    <button type="button" className="vc-btn vc-primary" onClick={() => change({kind:'video'})}>Make a video</button></div>;
  return <div className="vc-stack" onFocus={clock.pause}>
    <h2>Audio & captions</h2>
    <TextField label="Narration or transcript" lines={5} value={c.narration} onChange={narration => change({narration},'narration')} max={2000}/>
    <small>About {Math.round(c.duration*2.3)} words for {c.duration}s. {c.captionTrack?'Changing the transcript resets custom timing.':'Changing the transcript leaves your audio intact.'}</small>
    <button type="button" className="vc-link" onClick={() => change({
      narration:[...new Set(c.shots.flatMap(s => [s.headline,s.body]).filter(Boolean)),c.cta].join(' ').slice(0,2000),
    })}>Use scene copy</button>
    {(capabilities.localVoice || capabilities.voice) && <>
      <Options label="Narrator" value={voice} onChange={setVoice} options={[
        ...(capabilities.localVoice ? [{id:'Local',name:'Studio · local preview voice'}] : []),
        ...(capabilities.voice ? ['Kore','Puck','Charon','Fenrir','Zephyr'] : []),
      ]}/>
      <button type="button" className="vc-btn vc-primary" disabled={busy || !c.narration.trim()} onClick={() => void speak()}>
        {busy ? <Spinner/> : <Volume2 size={16}/>}{voice === 'Local' ? 'Create local voiceover' : 'Generate voiceover'}</button>
      <ErrorLine text={error}/>
    </>}
    <Recorder {...props}/>
    <Toggle label="Burn in timed captions" checked={c.captions} onChange={captions => change({captions})}/>
    {c.captions && <>
      <Options label="Caption style" value={c.captionStyle??'Plain'} options={CAPTION_STYLES} onChange={captionStyle=>change({captionStyle})}/>
      {!c.captionTrack && <small>Captions use estimated timing across the video. Verify against the final audio.</small>}
    </>}
    <button type="button" className="vc-btn" onClick={()=>{clock.pause();setTiming(true);}}>
      <Captions size={16}/>Edit timing or import SRT
    </button>
    {timing && <CaptionEditor edit={edit} close={()=>setTiming(false)}/>}
    {c.captionTrack && <small>{c.captionTrack.cues.length} custom captions · Timing scales with video length. Check sync after changing audio.</small>}
    <ErrorLine text={srtProblem}/>
    {c.narration.trim() && <button type="button" disabled={!!srtProblem} className="vc-link" onClick={() => saveFile(new Blob([subtitleFile(c)],{type:'text/plain'}),fileName(c.title)+'.srt')}>
      <Download size={15}/>Download SRT</button>}
    <hr/><Track {...props} channel="voice"/>
    {c.voice && <>
      <Toggle label="Lower background audio during speech" checked={!!c.duckingDb} onChange={enabled=>change({duckingDb:enabled?12:undefined})}/>
      {c.duckingDb && <>
        <Slider label="Background reduction" min={1} max={36} step={1} value={c.duckingDb} display={'−'+c.duckingDb+' dB'}
          onChange={duckingDb=>change({duckingDb},'duckingDb')}/>
        <small>The soundtrack and clip audio fade down as the voice enters and recover in pauses.</small>
      </>}
    </>}
    <hr/><Track {...props} channel="soundtrack"/>
    <small>Only upload audio you have rights to use. Sound is included in video exports.</small>
  </div>;
}
