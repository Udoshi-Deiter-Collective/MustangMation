import { useState, type DragEvent } from 'react';
import { ArrowRight, ArrowUpRight, BriefcaseBusiness, Check, Film, Globe2, ImagePlus, Link2, ListFilter, Plus, Search, SlidersHorizontal, SquareDashed, X } from 'lucide-react';
import { AssetPreview, Choice, Empty, ErrorLine, FileButton, FormatSelect, IconButton, KindIcon, KindSelect, Modal, Note, Options, Spinner, TextField, Toggle, useTask } from './common';
import { type Asset, type Campaign, type Format, GOALS, type Kind, KINDS, kindName, mediaUrl, emptyCampaign, urlAllowed } from './model';
import { catalog, fromBrief, fromDirection, industries, matchIndustry, type Direction } from './catalog';
import { visualAccept } from './client';
import { useCreative } from './studio';
import { TemplateGrid } from './TemplateLibrary';
import { ProjectGrid } from './Library';

export function Create() {
  const { client, production, go, create, library, upload, addAsset, signIn } = useCreative();
  const [brief, setBrief] = useState('');
  const [kind, setKind] = useState<Kind>('still');
  const [format, setFormat] = useState<Format>('square');
  const [pinnedFormat, setPinned] = useState(false);
  const [kitId, setKit] = useState('');
  const [attached, setAttached] = useState<Asset[]>([]);
  const [industry, setIndustry] = useState('');
  const [product, setProduct] = useState('');
  const [audience, setAudience] = useState('');
  const [goal, setGoal] = useState<Campaign['goal'] | ''>('');
  const [url, setUrl] = useState('');
  const [target, setTarget] = useState('');
  const [useImage, setUseImage] = useState(true);
  const [modal, setModal] = useState<'brief'|'link'|'attach'|''>('');
  const [drag, setDrag] = useState(false);
  const { busy, run, error, setError } = useTask();
  const kit = library.brands.find(b => b.id === kitId)?.content;
  const attach = (files: File[]) => run(async () => {
    if (attached.length + files.length > 12) throw new Error('Choose up to 12 photos or clips.');
    if (files.some(file => !visualAccept.split(',').includes(file.type))) throw new Error('Choose JPEG, PNG, WebP, MP4 or WebM files.');
    const assets = await upload(files);
    if (attached.length + assets.length > 1 || files.some(f => f.type.startsWith('video/'))) changeKind('video');
    setAttached(prev => [...prev, ...assets]);
    setModal('');
  });
  const launch = (blank = false) => run(async () => {
    if (kind === 'still' && attached.length > 1 && !blank) throw new Error('Choose one visual for a still or switch to video for multiple scenes.');
    if (!blank && !brief.trim() && !attached.length && !product.trim() && !url) {
      setError('Describe your ad, attach a product or start with a blank canvas.');
      document.getElementById('vc-brief')?.focus();
      return;
    }
    const c = blank ? {
      ...emptyCampaign(), format, kind, ...(kit ? { brand:kit } : {}),
    } : fromBrief({
      brief, kind, format, media:attached.map(a => a.id), kit, goal:goal || undefined, url, audience, industry,
      product:product || (!brief.trim() && attached.length ? attached[0].name.replace(/\.\w+$/, '') : ''),
    });
    await create(c);
  });
  function changeKind(next: Kind) {
    setKind(next);
    if (!pinnedFormat) setFormat(next === 'video' ? 'story' : 'square');
  }
  const importUrl = () => run(async () => {
    if (!urlAllowed(target)) throw new Error('Enter a complete product link starting with https:// or http://.');
    const item = await client.product(target, useImage);
    setUrl(item.url);
    setProduct(item.title.slice(0,130));
    setBrief([item.title, item.description].filter(Boolean).join('\n').slice(0,4000));
    if (item.asset) { addAsset(item.asset); setAttached([item.asset]); }
    if (item.brand) {
      const brand = library.brands.find(b => b.content.name.toLowerCase() === item.brand.toLowerCase());
      if (brand) setKit(brand.id);
    }
    setModal('');
  });
  const drop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.files.length) void attach([...e.dataTransfer.files]);
  };
  const close = () => { setModal(''); setError(''); };
  const suggested = matchIndustry(brief);
  return <div className="vc-create">
    <section className={'vc-hero' + (drag ? ' vc-drag' : '')} onDrop={drop}
      onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}>
      <div className="vc-hero-inner">
        <h1>What are you advertising?</h1>
        <div className="vc-composer">
          {(attached.length > 0 || url || industry || goal) && <div className="vc-attached">
            {attached.map((asset, i) => <button type="button" key={asset.id} onClick={() => setAttached(items => items.filter((_, j) => i !== j))}
              aria-label={'Remove ' + asset.name} title={'Remove ' + asset.name}><AssetPreview asset={asset}/><X size={13}/></button>)}
            {url && <button type="button" onClick={() => setUrl('')} title="Remove link"><Link2 size={14}/>{new URL(url).hostname}<X size={14}/></button>}
            {(industry || goal) && <button type="button" onClick={() => setModal('brief')}>{[industry,goal].filter(Boolean).join(' · ')}<SlidersHorizontal size={14}/></button>}
          </div>}
          <textarea id="vc-brief" aria-label="Campaign brief" maxLength={4000} dir="auto" rows={2} value={brief}
            onChange={e => { setBrief(e.target.value); setError(''); }}
            placeholder="Describe your product, audience, and offer…"
            onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); void attach([...e.clipboardData.files]); } }}
            onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void launch(); }}/>
          <div className="vc-tools">
            <div className="vc-attachments">
              {library.assets.some(a => !a.mime.startsWith('audio')) ?
                <IconButton label="Attach media" icon={ImagePlus} onClick={() => setModal('attach')}/> :
                <FileButton accept={visualAccept} className="vc-icon" onFiles={attach} multiple label="Attach media" disabled={busy}><ImagePlus size={18}/></FileButton>}
              <IconButton label="Use product link" icon={Link2} onClick={() => { setError(''); setTarget(url); setModal('link'); }} />
              <IconButton label="Brief details" icon={SlidersHorizontal} onClick={() => { setError(''); setModal('brief'); }} />
            </div>
            <span className="vc-divide"/>
            <KindSelect value={kind} onChange={changeKind}/>
            <FormatSelect value={format} onChange={next => { setFormat(next); setPinned(true); }}/>
            {library.brands.length > 0 && <Choice label="Brand kit" icon={BriefcaseBusiness} value={kitId}
              display={kit?.name || 'Brand'} onChange={setKit}
              options={[{id:'',name:'No brand kit'}, ...library.brands.map(b => ({ id:b.id,name:b.content.name }))]} />}
            <button type="button" className="vc-btn vc-primary vc-launch" onClick={() => void launch()} disabled={busy}>
              {busy ? <Spinner/> : <>Create ad <ArrowRight size={17}/></>}
            </button>
          </div>
        </div>
        {error && !modal && <ErrorLine text={error}/>}
        <div className="vc-hero-links">
          <button type="button" onClick={() => void launch(true)} disabled={busy}><SquareDashed size={15}/>Start from scratch</button>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={() => production ? production.upload() : go('publish')}><Film size={15}/>Upload a finished video</button>
        </div>
      </div>
      {drag && <div className="vc-drop"><ImagePlus/> Drop your photos and clips here</div>}
    </section>
    {!!library.campaigns.length && <section className="vc-section">
      <div className="vc-row"><h2>Recent campaigns</h2><button type="button" className="vc-link" onClick={() => go('campaigns')}>View all <ArrowRight size={16}/></button></div>
      <ProjectGrid projects={library.campaigns.slice(0,4)}/>
    </section>}
    <Templates home/>
    {modal === 'brief' && <Modal title="Brief details" onClose={close}>
      <div className="vc-stack">
        <TextField label="Product or service" value={product} onChange={setProduct} max={130} placeholder="What are you promoting?"/>
        <TextField label="Audience" value={audience} onChange={setAudience} max={200} placeholder="Who should see this ad?"/>
        <Options label="Industry" value={industry} onChange={setIndustry} options={[{id:'',name:suggested.industry === 'Other' ? 'Match to my brief' : 'Suggested · ' + suggested.industry},...industries]}/>
        <Options label="Campaign goal" value={goal} onChange={setGoal} options={[{id:'',name:'Use industry default'}, ...GOALS]}/>
        <Options label="Brand kit" value={kitId} onChange={setKit} options={[{id:'',name:'Use template styling'}, ...library.brands.map(b => ({id:b.id,name:b.content.name}))]}/>
        <Note>Verio drafts an editable layout from your brief and the template library. You can generate new imagery and copy from the editor when providers are connected.</Note>
        <button type="button" className="vc-btn vc-primary" onClick={close}><Check size={16}/> Done</button>
      </div>
    </Modal>}
    {modal === 'link' && <Modal title="Use a product link" onClose={close} locked={busy}>
      <form className="vc-stack" onSubmit={e => { e.preventDefault(); void importUrl(); }}>
        <TextField autoFocus type="url" label="Product page" value={target} onChange={setTarget} placeholder="https://shop.example/product" max={2048}/>
        <p>Import the public page title, description and featured image into this brief. Only use content you have permission to advertise.</p>
        {client.signedIn ? <>
          <Toggle label="Include the featured image if available" checked={useImage} onChange={setUseImage}/>
          <button className="vc-btn vc-primary" disabled={busy || !target.trim()}>{busy ? <Spinner label="Reading page…"/> : <><Globe2 size={16}/> Import brief</>}</button>
        </> : <>
          <button type="button" className="vc-btn vc-primary" onClick={() => { if (urlAllowed(target)) {setUrl(target);close();} else setError('Enter a complete URL.'); }}>Use as destination link</button>
          <button type="button" className="vc-link" onClick={signIn}>Sign in to import the page <ArrowUpRight size={14}/></button>
        </>}
        <ErrorLine text={error}/>
      </form>
    </Modal>}
    {modal === 'attach' && <Modal title="Attach visuals" onClose={close} locked={busy}>
      <div className="vc-stack">
        <FileButton label="Upload photos or clips" accept={visualAccept} onFiles={attach} multiple disabled={busy}>{busy ? <Spinner/> : <Plus size={16}/>}Upload photos or clips</FileButton>
        <div className="vc-picks">
          {library.assets.filter(a => !a.mime.startsWith('audio')).map(asset => {
            const selected = attached.includes(asset);
            return <button type="button" key={asset.id} aria-pressed={selected} title={asset.name} aria-label={asset.name}
              disabled={!selected && attached.length >= 12} onClick={() => {
                if (!selected && (attached.length || asset.mime.startsWith('video/'))) changeKind('video');
                setAttached(prev => selected ? prev.filter(item => item.id !== asset.id) : [...prev,asset]);
              }}><AssetPreview asset={asset}/></button>;
          })}
        </div>
        <ErrorLine text={error}/>
        <button type="button" className="vc-btn vc-primary" onClick={close}>Done</button>
      </div>
    </Modal>}
  </div>;
}

export function TemplateTile({ item, onSelect, disabled }: { item: Direction; onSelect: () => void; disabled?: boolean }) {
  const Icon = KindIcon[item.kind];
  const src = mediaUrl(item.image);
  return <button type="button" className="vc-tile" disabled={disabled} title={'Use ' + item.name + ' template'} onClick={onSelect}>
    <span className="vc-tile-art" style={{background:item.base}}>
      {src ? <img src={src} alt="" loading="lazy"/> :
        <span className="vc-tile-graphic" style={{ color:item.accent, background:'radial-gradient(ellipse at 80% 0%, '+ item.accent + '99,transparent 66%)' }}>{item.brand}</span>}
      <span className="vc-kind"><Icon size={13}/>{item.kind === 'video' ? '0:15' : kindName[item.kind]}</span>
      <span className="vc-hover"><ArrowUpRight size={18}/></span>
    </span>
    <span className="vc-tile-name">{item.name}</span>
    <span className="vc-tile-sub">{item.industry}</span>
  </button>;
}

export function Templates({ home = false }: { home?: boolean }) {
  const { go, create, library } = useCreative();
  const [filter,setFilter] = useState<Kind|'all'>('all');
  const [industry, setIndustry] = useState('');
  const [query, setQuery] = useState('');
  const { busy, error, run } = useTask();
  const order = [0,6,3,1,2,5,4,7,8,10,9];
  const items = [...order.map(index => catalog[index]), ...catalog.slice(order.length)].filter(item =>
    (!industry || item.industry === industry) && (filter === 'all' || item.kind === filter) &&
    [item.name,item.industry,item.search,item.brand,item.layout,item.headline].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const mine=library.templates.filter(({content:c})=>
    (!industry || c.industry===industry) && (filter==='all' || c.kind===filter) &&
    [c.title,c.industry,c.brand.name,c.product,c.layout].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const reset = () => { setIndustry(''); setFilter('all'); setQuery(''); };
  return <section className={home ? 'vc-section' : 'vc-page'}>
    <div className="vc-row">{home ? <h2>Explore templates</h2> : <h1>Templates</h1>}
      {home ? <button type="button" className="vc-link" onClick={() => go('templates')}>View all <ArrowRight size={16}/></button> :
        <button type="button" className="vc-btn" onClick={() => go('create')}><Plus size={16}/> New brief</button>}
    </div>
    <div className="vc-filters">
      <div className="vc-group" role="group" aria-label="Template type">
        <button type="button" onClick={() => setFilter('all')} aria-pressed={filter === 'all'}>All</button>
        {KINDS.map(kind => { const Icon = KindIcon[kind]; return <button type="button" key={kind} onClick={() => setFilter(kind)} aria-pressed={filter === kind}>
          <Icon size={15}/>{kind === 'still' ? 'Stills' : kind === 'video' ? 'Videos' : 'Animations'}
        </button>; })}
      </div>
      {!home && <label className="vc-search"><Search size={16}/><input type="search" value={query} aria-label="Search templates" placeholder="Search templates" onChange={e => setQuery(e.target.value)}/></label>}
      <Choice icon={ListFilter} label="Filter by industry" value={industry} display={industry || 'All industries'} onChange={setIndustry}
        options={[{id:'',name:'All industries'},...industries]}/>
    </div>
    <ErrorLine text={error}/>
    {mine.length>0 && <div className="vc-stack">
      <h2>My templates</h2><TemplateGrid items={home ? mine.slice(0,4) : mine}/>
      {!!items.length && <h2>Verio templates</h2>}
    </div>}
    {!mine.length && !items.length ? <Empty icon={Search} title="No matching templates" body="Try a different industry, type or search term.">
      <button type="button" className="vc-btn" onClick={reset}>Clear filters</button>
    </Empty> : <div className="vc-grid">
      {items.slice(0,home ? 8 : items.length).map(item => <TemplateTile item={item} key={item.name} disabled={busy}
        onSelect={() => void run(() => create(fromDirection(item)))}/>)}
    </div>}
  </section>;
}
