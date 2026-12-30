import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, AudioLines, ChevronLeft, ChevronRight, ChevronsLeft, Clapperboard, CloudCheck, Columns2, Copy, CopyPlus, Download, Expand, History, Image as ImageIcon, LayoutTemplate, MoreHorizontal, Move, Package, Paintbrush, Plus, Redo2, Scan, Send, ShieldCheck, Trash2, Type, Undo2, type LucideIcon } from 'lucide-react';
import { type Project, type Campaign, type Format, type Shot, atTime, applyVariant, cropFor, cropPatch, timeline, FORMATS, newShot } from './model';
import { useCreative } from './studio';
import { type SaveHook, useDocument } from './editorState';
import { PlayerBar, Thumbnail, usePlayback, usePreviewCanvases } from './Preview';
import { PlacementPreview, comparisonSize } from './PlacementPreview';
import { ErrorLine, IconButton, KindSelect, Modal, Note, Spinner, FormatSelect, dateLabel, useStudioTheme, useTask } from './common';
import { messageOf } from './client';
import { type Section, type Controls } from './inspector';
import { CopyPanel, DesignPanel, MotionPanel, ReviewPanel } from './Panels';
import { MediaPanel } from './MediaPanel';
import {ProductPanel} from './ProductPanel';
import {photoArea,positionProduct,productPose} from './product';
import { AudioPanel } from './AudioPanel';
import { Variants } from './Variants';
import { copyCampaign } from './Library';
import { SaveTemplate } from './TemplateLibrary';
import { SaveGuest } from './Transfer';
import { ExportDialog } from './ExportDialog';
import { ProductionDialog, PublishDialog, VariantHandoff } from './Handoff';

const tools: Record<Section,LucideIcon> = {
  Copy:Type, Design:Paintbrush, Media:ImageIcon, Product:Package, Motion:Clapperboard,
  Audio:AudioLines, Variants:Columns2, Review:ShieldCheck,
};
const panels = { Copy:CopyPanel, Design:DesignPanel, Media:MediaPanel, Product:ProductPanel, Motion:MotionPanel, Audio:AudioPanel, Variants, Review:ReviewPanel };
type Dialog = 'export'|'history'|'publish'|'production'|'preview'|'more'|'template'|'';

function HistoryList({ controls,close }: {controls: Controls;close:() => void}) {
  const { client,confirm } = useCreative();
  const { edit,clock } = controls;
  const [list,setList] = useState<Project[]>();
  const [error,setError] = useState('');
  useEffect(() => {
    void edit.save().then(doc => client.versions(doc.id)).then(setList).catch(e => setError(messageOf(e)));
  },[client,edit.id]);
  return <Modal title="Version history" onClose={close} wide>
    <div className="vc-stack">
      <p>Verio Forge keeps the last 20 saves. Restoring a design creates a new draft and clears approval.</p>
      <ErrorLine text={error}/>
      {!list && !error && <Spinner label="Loading versions…"/>}
      {list?.length === 0 && <Note>Previous versions appear here after you edit a saved design.</Note>}
      <div className="vc-compare">{list?.map(doc => <button type="button" key={doc.revision} onClick={async () => {
        if (!await confirm({ title:'Restore version ' + doc.revision + '?',body:'Replace the editor contents with this previous version. Your current version will stay in history.',yes:'Restore' })) return;
        edit.restore(doc.content);clock.seek(0);controls.select('Copy');close();
      }}><Thumbnail campaign={doc.content}/><b>Version {doc.revision}</b><small>{dateLabel(doc.updated)} · Restore</small></button>)}</div>
    </div>
  </Modal>;
}

function Sequence({ controls, current }: { controls: Controls; current: Campaign }) {
  const { edit,clock,index,select,variant } = controls;
  const { c,change } = edit;
  const { confirm } = useCreative();
  const spans = timeline(current);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = active.current;
    if (!el || !el.parentElement) return;
    const row = el.parentElement;
    if (el.offsetLeft < row.scrollLeft || el.offsetLeft + el.clientWidth > row.scrollLeft + row.clientWidth) {
      row.scrollTo({left:el.offsetLeft - 10});
    }
  },[index]);
  const update = (shots: Shot[], i:number) => {
    change({shots});
    clock.seek(timeline({...c,shots})[i].start + .001);
  };
  const insert = (copy: boolean) => {
    const shots = [...c.shots];
    const s = c.shots[index];
    shots.splice(index + 1,0,copy ? {...s} : { ...newShot('','',s.media),x:s.x,y:s.y,fit:s.fit,zoom:s.zoom,crops:s.crops,productLayer:s.productLayer });
    update(shots,index+1);
    if (!copy) select('Copy');
  };
  const move = (to:number) => {
    const shots = [...c.shots];
    [shots[to],shots[index]] = [shots[index],shots[to]];
    update(shots,to);
  };
  const remove = async () => {
    if (c.shots.length === 1 || !await confirm({ title:'Delete scene ' + (index+1) + '?',body:'The remaining scenes will fill the full duration.',yes:'Delete',danger:true })) return;
    update(c.shots.filter((_,i) => i !== index),Math.min(index,c.shots.length-2));
  };
  return <div className="vc-sequence">
    <div className="vc-row">
      <b>Scenes <small>{c.shots.length}/12</small></b>
      {!variant && <div className="vc-inline">
        <IconButton icon={ChevronLeft} label="Move scene earlier" onClick={() => move(index-1)} disabled={!index}/>
        <IconButton icon={ChevronRight} label="Move scene later" onClick={() => move(index+1)} disabled={index === c.shots.length-1}/>
        <IconButton icon={Copy} label="Duplicate scene" onClick={() => insert(true)} disabled={c.shots.length >= 12}/>
        <IconButton icon={Trash2} label="Delete scene" onClick={() => void remove()} disabled={c.shots.length === 1}/>
      </div>}
    </div>
    <div className="vc-scenes" role="group" aria-label="Scene timeline">
      {spans.map(({shot,start,length,index:i}) => <button type="button" key={i} title={'Scene ' + (i+1) + ' · ' + shot.headline}
        onClick={() => clock.seek(start + .001)} ref={index === i ? active : undefined} aria-pressed={index === i} style={{flexGrow:length}}>
        <span><b className="sr-only">Scene </b>{i+1}</span>
        <Thumbnail campaign={{ ...current,kind:'still', shots:[shot],variants:[] }}/>
        <small>{length.toFixed(1)}s</small><b className="sr-only">{shot.headline}</b>
      </button>)}
      {!variant && <button type="button" className="vc-add-scene" aria-label="Add scene" disabled={c.shots.length >= 12} onClick={() => insert(false)}><Plus size={18}/></button>}
    </div>
  </div>;
}

export default function Editor({project,flush}: {project:Project;flush:SaveHook}) {
  const { go,create,client,production } = useCreative();
  const edit = useDocument(project,flush);
  const {c,change} = edit;
  const clock = usePlayback(c);
  const {index} = atTime(c,clock.time);
  const [part,setPart] = useState<Section>('Copy');
  const [dialog,setDialog] = useState<Dialog>('');
  const [comparison, setComparison] = useState<Format>();
  const [guide,setGuide] = useState(false);
  const [variant,setVariant] = useState('');
  const [durations,setDurations] = useState<Record<string,number>>({});
  const [issues,setIssues] = useState<string[]>([]);
  const [hide,setHide] = useState(false);
  const { switcher } = useStudioTheme();
  const { run,busy,error } = useTask();
  const selected = part === 'Variants' ? c.variants.find(v => v.key === variant) : undefined;
  const current = applyVariant(c,selected);
  const spec = FORMATS[c.format];
  const animated = c.kind !== 'still';
  const expanded = dialog === 'preview';
  const openPreview = (compare = false) => {
    setComparison(compare ? comparisonSize(current.format) : undefined);
    setDialog('preview');
  };
  const pictures = usePreviewCanvases({
    campaign: current, clock, guide, quiet: !expanded, resolution: expanded ? 1920 : 1080,
    onIssues: setIssues, onClipDurations: setDurations,
  }, expanded ? comparison : undefined);
  const show = (next: Dialog) => { clock.pause();setDialog(next); };
  const close = () => setDialog('');
  const select = (section: Section) => { clock.pause();setHide(false);setPart(section); };
  const selectVariant = (key:string) => { clock.seek(0);setVariant(key); };
  const controls: Controls = {edit,clock,index,select,clipDuration:durations[c.shots[index].media],variant:selected?.key ?? '',selectVariant,
    showHistory:() => show('history'), openExport:() => show('export'),openProduction:() => show('production')};
  const Panel = panels[part];
  const back = () => run(async () => { clock.pause();await edit.save();go('campaigns'); });
  const copy = () => run(async () => {
    const content = copyCampaign(c);
    if (!edit.error) await edit.save();
    await create(content);
  });
  useEffect(() => { document.title=(c.title || 'Campaign') + ' · Verio Forge'; },[c.title]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || (e.target as Element)?.closest('input,textarea,select,[contenteditable="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();clock.pause();
        if (e.shiftKey) edit.redo(); else edit.undo();
      }
      if (e.key === ' ' && animated && !(e.target as Element)?.closest('button,summary,a')) { e.preventDefault();clock.toggle(); }
    };
    document.addEventListener('keydown',keys);
    return () => document.removeEventListener('keydown',keys);
  });
  const drag = useRef<{left:number;top:number;x:number;y:number;index:number;scale:number;vertical:number} | null>(null);
  const onProduct=part==='Product' && !!c.shots[index]?.productLayer;
  const move = (part === 'Media'||onProduct) && !clock.playing && !hide;
  const state = edit.state === 'saving' ? 'Saving…' : edit.state === 'error' ? 'Save failed' :
    edit.state === 'changed' ? 'Unsaved changes' : !client.signedIn ? 'In this tab only' : edit.approved ? 'Approved' : 'Saved';
  return <main className={'vc-editor' + (hide ? ' vc-hide-inspector' : '')}>
    <header className="vc-editor-header">
      <IconButton icon={ArrowLeft} label="Back to campaigns" onClick={() => void back()} disabled={busy}/>
      <div className="vc-title">
        <input aria-label="Campaign name" value={c.title} maxLength={120} placeholder="Untitled campaign" onChange={e => change({title:e.target.value},'title')}/>
        <button type="button" className="vc-saved" onClick={() => edit.state === 'error' ? void run(edit.save) : show('history')} aria-label={'Version history · ' + state}>
          {edit.approved ? <ShieldCheck size={13}/> : <CloudCheck size={13}/>} {state}
        </button>
      </div>
      <div className="vc-inline vc-header-changes">
        <IconButton label="Undo" icon={Undo2} onClick={() => {clock.pause();edit.undo();}} disabled={!edit.canUndo}/>
        <IconButton label="Redo" icon={Redo2} onClick={() => {clock.pause();edit.redo();}} disabled={!edit.canRedo}/>
        <IconButton label="Version history" icon={History} onClick={() => show('history')}/>
      </div>
      <div className="vc-right">
        <IconButton icon={MoreHorizontal} label="Campaign actions" onClick={() => show('more')}/>
        {!production && <SaveGuest campaign={c}/>}
        {production && <button type="button" className="vc-btn vc-send" onClick={() => show('publish')}><Send size={15}/> Publish</button>}
        <button type="button" className="vc-btn vc-primary" onClick={controls.openExport}><Download size={16}/> Export</button>
      </div>
    </header>
    {(edit.error || error) && <div className="vc-save-alert"><ErrorLine text={edit.error || error}/>
      <button className="vc-btn" type="button" onClick={() => void run(edit.save)}>Retry save</button>
      <button className="vc-btn" type="button" onClick={() => void copy()}>Save as a copy</button>
    </div>}
    <div className="vc-editor-body">
      <nav className="vc-toolrail" aria-label="Editor tools">
        {(Object.entries(tools) as [Section,LucideIcon][]).map(([name,Icon]) =>
          <button key={name} type="button" title={name} aria-pressed={!hide && part === name} onClick={() => select(name)}><Icon size={20}/>{name}</button>)}
      </nav>
      {!hide && <aside className="vc-inspector" aria-label="Creative settings" key={part}>
        <IconButton icon={ChevronsLeft} label="Hide settings" className="vc-hide-panel" onClick={() => setHide(true)}/>
        <Panel {...controls}/>
      </aside>}
      <section className="vc-stage" aria-label="Canvas">
        <div className="vc-stage-bar">
          <KindSelect value={c.kind} onChange={kind => {clock.seek(0);change({kind});}}/>
          <FormatSelect value={c.format} onChange={format => change({format})}/>
          <span className="vc-size">{spec.w} × {spec.h} px</span>
          <div className="vc-right">
            <IconButton icon={Scan} label="Safe area" active={guide} onClick={() => setGuide(!guide)}/>
            <button type="button" className="vc-btn vc-compare-placements" aria-label="Compare placements"
              aria-haspopup="dialog" title="Compare placements" onClick={() => openPreview(true)}>
              <Columns2 size={16}/> Compare
            </button>
            <IconButton icon={Expand} label="Large preview" onClick={() => openPreview()}/>
          </div>
        </div>
        <div className={'vc-canvas' + (move ? ' vc-move' : '')}
          onDoubleClick={() => select('Copy')}
          onPointerDown={e => {
            if (!move || e.button !== 0 || !(e.target instanceof HTMLCanvasElement)) return;
            const s=onProduct?productPose(c,c.shots[index]):cropFor(c.shots[index],c.format);
            e.currentTarget.setPointerCapture(e.pointerId);
            const area=photoArea(c,c.shots[index]);
            const scale=onProduct?e.target.clientWidth*area.w/spec.w:Math.max(60,e.target.clientWidth*.7);
            const vertical=onProduct?e.target.clientHeight*area.h/spec.h:scale;
            drag.current={left:e.clientX,top:e.clientY,index,x:s.x,y:s.y,scale,vertical};
          }}
          onPointerMove={e => {
            const d = drag.current;
            if (!d || !move || d.index !== index) return;
            const sign = !onProduct&&cropFor(c.shots[index],c.format).fit === 'fill' ? -1 : 1;
            const axis = (v:number,delta:number,scale:number) => Math.max(0,Math.min(1,v+sign*delta/scale));
            const patch={x:axis(d.x,e.clientX-d.left,d.scale),y:axis(d.y,e.clientY-d.top,d.vertical)};
            const layer=c.shots[index].productLayer;
            edit.shot(index,onProduct&&layer?{productLayer:positionProduct(layer,c.format,patch)}:cropPatch(c.shots[index],c.format,patch));
          }}
          onLostPointerCapture={() => {drag.current=null;}}>
          {!expanded && pictures.primary}
          {move && <span className="vc-move-tip"><Move size={14}/>{onProduct?'Drag product':'Drag to reposition'}</span>}
          {selected && <span className="vc-variant-label">{selected.key}</span>}
        </div>
        {!!issues.length && <div className="vc-stage-alert"><ErrorLine text={issues[0]}/></div>}
        {animated && <><PlayerBar clock={clock} duration={c.duration}/><Sequence current={current} controls={controls}/></>}
      </section>
    </div>
    {expanded && <PlacementPreview campaign={current} clock={clock} pictures={pictures} variant={selected?.key}
      guide={guide} toggleGuide={() => setGuide(!guide)} comparison={comparison} setComparison={setComparison} close={close}/>}
    {dialog === 'history' && <HistoryList controls={controls} close={close}/>}
    {dialog === 'export' && <ExportDialog campaign={c} edition={edit.state==='saved' ? 'Version '+edit.revision : 'Working draft'} time={clock.time} variant={selected?.key ?? ''} close={close}/>}
    {selected && (dialog === 'publish' || dialog === 'production') &&
      <VariantHandoff controls={controls} row={selected} publishing={dialog === 'publish'} close={close}/>}
    {!selected && dialog === 'production' && production && <ProductionDialog edit={edit} close={close}/>}
    {!selected && dialog === 'publish' && <PublishDialog controls={controls} close={close}/>}
    {dialog === 'template' && <SaveTemplate campaign={c} close={close}/>}
    {dialog === 'more' && <Modal title="Campaign actions" onClose={close} compact>
      <div className="vc-stack">
        <div className="vc-options">
          <button type="button" onClick={() => {close(); edit.undo();}} disabled={!edit.canUndo}><Undo2 size={17}/>Undo</button>
          <button type="button" onClick={() => {close(); edit.redo();}} disabled={!edit.canRedo}><Redo2 size={17}/>Redo</button>
          <button type="button" onClick={() => show('history')}><History size={17}/>Version history</button>
          <button type="button" disabled={busy} onClick={() => void copy()}><CopyPlus size={17}/>Save as a copy</button>
          <button type="button" onClick={()=>show('template')}><LayoutTemplate size={17}/>Save as template</button>
          {production && <button type="button" onClick={controls.openProduction}><Clapperboard size={17}/>Open in video studio</button>}
          <button type="button" onClick={() => show('publish')}><Send size={17}/>Publish video</button>
        </div>
        <div className="vc-row"><span>Appearance</span>{switcher}</div>
        {!client.signedIn && <Note>Your designs and uploads are in this tab only. Download before leaving or refreshing.</Note>}
        <ErrorLine text={error}/>
      </div>
    </Modal>}
  </main>;
}
