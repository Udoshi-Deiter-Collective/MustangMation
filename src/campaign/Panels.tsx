import { PresetPanel } from './PresetPanel';
import { useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight, ArrowRight, Check, Clapperboard, Copy, History, ImagePlus, LockKeyhole, RefreshCw, Save, Scan, ShieldCheck, Sparkles, WandSparkles } from 'lucide-react';
import { campaignChecks, campaignCopy, type Campaign, GOALS, LAYOUTS, MOTIONS, type BrandKit, timeline } from './model';
import { byIndustry, industries, storyFor } from './catalog';
import { ErrorLine, IconButton, Note, Options, Slider, Spinner, TextField, dateLabel, useTask } from './common';
import { providerNotice, type Controls } from './inspector';
import { useCreative } from './studio';
import { BrandFields, KitDialog } from './Brand';

export function CopyPanel({ edit, index, select, clock, openProduction }: Controls) {
  const { c, change, shot } = edit;
  const s = c.shots[index];
  const { client, capabilities, confirm, toast, production } = useCreative();
  const { busy, run, error } = useTask();
  const generate = () => run(async () => {
    if (!await confirm({ title:'Write copy with AI?',body:providerNotice + ' This replaces the current scene copy, call to action and narration draft.',yes:'Generate copy' })) return;
    const result = await client.generateCopy({ ...c, shots:[s] });
    if (edit.latest.current !== c) { throw new Error('The design changed while generating. Your edits have been kept.'); }
    change({
      cta:result.cta, narration:result.narration,
      shots:c.shots.map((item,i) => i !== index ? item : { ...item, headline:result.headline,body:result.body }),
    });
    toast('New draft ready. Check facts and claims before approval.');
  });
  return <div className="vc-stack" onFocus={() => clock.pause()}>
    <h2>{c.kind === 'still' ? 'Ad copy' : 'Scene ' + (index+1) + ' copy'}</h2>
    <TextField label="Headline" value={s.headline} onChange={headline => shot(index,{headline})} lines={2} placeholder="Your main message"/>
    <TextField label="Supporting text" value={s.body} max={280} onChange={body => shot(index,{body})} lines={3} placeholder="Why should someone care?"/>
    <TextField label="Call to action" value={c.cta} onChange={cta => change({cta},'cta')} max={38} placeholder="Shop now"/>
    <TextField label="Destination URL" value={c.url} type="url" max={2048} onChange={url => change({url},'url')} placeholder="https://"/>
    <TextField label="Brand name" value={c.brand.name} max={55} disabled={c.brand.locked} onChange={name => change({brand:{...c.brand, name}},'name')}/>
    {(c.brand.locked || c.brand.logo) && <small>{c.brand.logo ? 'The logo replaces this name on the canvas.' : 'This brand kit is locked.'} <button type="button" className="vc-link" onClick={() => select('Design')}>Brand settings</button></small>}
    {capabilities.copy && <button type="button" className="vc-btn" disabled={busy} onClick={() => void generate()}>{busy ? <Spinner/> : <Sparkles size={16}/>} Generate copy</button>}
    <ErrorLine text={error}/>
    <hr/>
    <details className="vc-detail">
      <summary>Creative brief</summary>
      <div className="vc-stack">
        <TextField label="Product or service" value={c.product} max={130} onChange={product => change({product},'product')}/>
        <Options label="Industry" options={industries} value={c.industry} onChange={industry => change({industry})}/>
        <Options label="Objective" options={GOALS} value={c.goal} onChange={goal => change({goal})}/>
        <TextField label="Audience" value={c.audience} onChange={audience => change({audience},'audience')} max={200}/>
        <TextField label="Language and market" value={c.market ?? ''} onChange={market => change({market},'market')} max={60}/>
        <TextField label="Brief" value={c.brief} lines={5} onChange={brief => change({brief},'brief')} max={4000}/>
        <TextField label="Alt text" lines={3} value={c.alt} onChange={alt => change({alt},'alt')} max={400}/>
        <small>Use the brief to direct generation. The headline and supporting text control the canvas.</small>
      </div>
    </details>
    <button type="button" className="vc-link vc-panel-link" onClick={() => select('Media')}><ImagePlus size={16}/> Replace or generate media <ArrowRight size={14}/></button>
    {production && <button type="button" className="vc-link vc-panel-link" onClick={openProduction}><Clapperboard size={16}/> Script & storyboard <ArrowRight size={14}/></button>}
  </div>;
}

export function DesignPanel({ edit }: Controls) {
  const { c, change } = edit;
  const { library } = useCreative();
  const [kitOpen, setKitOpen] = useState(false);
  const setBrand = (brand: BrandKit) => change({brand},'brand');
  const alignments = [['auto',Scan],['left',AlignLeft],['center',AlignCenter],['right',AlignRight]] as const;
  return <div className="vc-stack">
    <h2>Design</h2>
    <div className="vc-layouts">
      {LAYOUTS.map(layout => <button type="button" key={layout} aria-pressed={layout === c.layout} onClick={() => change({layout})}>
        <span className={'vc-layout vc-layout-' + layout} style={{background:c.brand.base,color:c.brand.ink}}>
          <i style={{background:c.brand.accent}}/><b/><em/>
        </span>{layout}
      </button>)}
    </div>
    <div className="vc-row"><span>Text alignment</span>
      <div className="vc-inline vc-align">{alignments.map(([position,Icon]) => <IconButton key={position} label={'Align ' + position} icon={Icon}
        active={c.align === position} onClick={() => change({align:position})}/>)}</div>
    </div>
    <Slider label="Type size" min={.65} max={1.4} value={c.textScale} onChange={textScale => change({textScale},'size')}/>
    {!['Split','Editorial'].includes(c.layout) && <Slider label="Image overlay" value={c.overlay} onChange={overlay => change({overlay},'overlay')}/>}
    <hr/>
    <div className="vc-row"><h3>Brand</h3>
      <button type="button" className="vc-link" onClick={() => setKitOpen(true)}><Save size={15}/>Save as kit</button>
    </div>
    {library.brands.length > 0 && <Options label="Apply a saved kit" value="" options={[{ id:'',name:'Choose a kit…' },...library.brands.map(kit => ({ id:kit.id,name:kit.content.name }))]}
      onChange={id => { const kit = library.brands.find(item => item.id === id); if (kit) setBrand(kit.content); }}/>}
    {c.brand.locked && <Note><LockKeyhole size={14}/> This kit protects typography, colors and wording. Edit your kit in Brand kits and reapply it here.</Note>}
    <BrandFields value={c.brand} onChange={setBrand} locked={c.brand.locked}/>
    {kitOpen && <KitDialog initial={c.brand} onClose={() => setKitOpen(false)} applied={setBrand}/>}
  </div>;
}

export function MotionPanel({ edit, index, clock, select }: Controls) {
  const { c, change, shot } = edit;
  const s = c.shots[index];
  const span = timeline(c)[index];
  const { confirm } = useCreative();
  const start = (kind: Campaign['kind']) => {
    change({kind});
    clock.seek(0);
  };
  if (c.kind === 'still') return <div className="vc-stack">
    <h2>Animate your ad</h2><p>Keep the current design and add motion, audio or more scenes.</p>
    <button type="button" className="vc-btn vc-primary" onClick={() => start('animation')}>Make an animation</button>
    <button type="button" className="vc-btn" onClick={() => start('video')}>Make a video</button>
  </div>;
  return <div className="vc-stack">
    <h2>Motion</h2>
    <div className="vc-group">
      {[6,15,30,60].map(duration => <button type="button" key={duration} aria-pressed={duration === c.duration}
        onClick={() => { clock.seek(0); change({duration}); }}>{duration}s</button>)}
    </div>
    <Slider label="Full duration" value={c.duration} display={c.duration + ' sec'} min={3} max={90} step={1}
      onChange={duration => {clock.seek(0); change({duration},'duration');}}/>
    <hr/>
    <h3>Scene {index+1} · {span.start.toFixed(1)}–{span.end.toFixed(1)}s</h3>
    <Options label="Entrance and movement" value={s.motion} options={MOTIONS} onChange={motion => shot(index,{motion})}/>
    <PresetPanel index={index} edit={edit} clock={clock}/>
    {c.shots.length > 1 && <>
      <Slider label="Share of timeline" min={1} max={12} step={1} value={s.weight} display={span.length.toFixed(1) + ' sec'}
        onChange={weight => {
          const shots = c.shots.map((item,i) => i === index ? {...item,weight} : item);
          clock.seek(timeline({...c,shots})[index].start + .001);
          change({shots},'weight' + index);
        }}/>
      <button type="button" className="vc-btn" onClick={() => change({shots:c.shots.map(item => ({...item,motion:s.motion,textMotion:s.textMotion}))})}>Apply motion to all</button>
    </>}
    <button type="button" className="vc-btn" onClick={async () => {
      if (c.shots.length > 1 && !await confirm({ title:'Rebuild the storyboard?',body:'Replace the current sequence with three scenes based on your first scene.',yes:'Rebuild' })) return;
      change({shots:storyFor(c)});clock.seek(0);
    }}><WandSparkles size={16}/> Draft three scenes</button>
    <Note>Glide slowly zooms into a full-bleed image. Reveal wipes on the image, Pulse adds a ring and Type reveals your headline. Choose None to stop background movement. Text motion can run independently.</Note>
    <button className="vc-link vc-panel-link" type="button" onClick={() => select('Audio')}>Add a voice or soundtrack <ArrowRight size={15}/></button>
  </div>;
}

export function ReviewPanel({ edit, showHistory, openExport }: Controls) {
  const { client, reviews, refreshReviews, toast } = useCreative();
  const { c, change } = edit;
  const [email,setEmail] = useState('');
  const { busy, error, run } = useTask();
  const warnings = campaignChecks(c);
  const approve = () => run(async () => {
    await edit.approve();
    toast('Version approved. Any edit will require a new sign-off.');
  });
  const request = () => run(async () => {
    const doc = await edit.save();
    await client.requestReview(doc,email);
    if (edit.latest.current === doc.content) edit.accept({...doc,approved:null});
    setEmail('');
    await refreshReviews();
    toast('Review added to your teammate’s inbox.');
  });
  return <div className="vc-stack">
    <div className="vc-row"><h2>Review</h2>
      <button type="button" className="vc-link" onClick={showHistory}><History size={15}/>History</button></div>
    <h3>{c.industry}</h3><Note>{byIndustry(c.industry).review}</Note>
    <p>Check all scenes, variants, captions and links. Confirm rights to the artwork, voice and music before distribution.</p>
    <h3>Post copy</h3>
    <p className="vc-lines">{campaignCopy(c)}</p>
    <button type="button" className="vc-btn" onClick={() => void run(async () => {await navigator.clipboard.writeText(campaignCopy(c));toast('Copied post text.');})}><Copy size={16}/> Copy post text</button>
    <TextField label="Private notes" lines={3} value={c.notes} max={1500} onChange={notes => change({notes},'notes')}/>
    {warnings.length > 0 && <ErrorLine text={warnings.join(' ')}/>}
    <ErrorLine text={error}/>
    {edit.approved ? <div className="vc-approved"><ShieldCheck size={18}/> Approved · {dateLabel(edit.approved)}</div> :
      <button type="button" className="vc-btn vc-primary" disabled={busy || !!warnings.length} onClick={() => void approve()}>
        {busy ? <Spinner/> : <Check size={17}/>} Approve this version</button>}
    {edit.approved && <button type="button" className="vc-btn" onClick={openExport}>Export creative</button>}
    {client.signedIn && <>
      <hr/>
      <h3>Request a review</h3>
      <TextField label="Teammate’s account email" type="email" value={email} onChange={setEmail} max={254}/>
      <small>Shares this revision, brief and used assets in Verio Forge. Private notes and results stay private. Requesting a review clears sign-off.</small>
      <button type="button" className="vc-btn" disabled={busy || !email.trim() || !!warnings.length} onClick={() => void request()}>Request review</button>
      {reviews.filter(r => r.outgoing && r.documentId === edit.id && r.revision === edit.revision).map(r =>
        <Note key={r.id}><b>{r.person}</b> · {r.decision === 'approve' ? 'Approved' : r.decision === 'changes' ? 'Changes requested' : 'Pending'}
          {r.feedback && <p>{r.feedback}</p>}</Note>)}
      <button type="button" className="vc-link" onClick={() => void run(refreshReviews)}><RefreshCw size={15}/>Refresh reviews</button>
    </>}
  </div>;
}
