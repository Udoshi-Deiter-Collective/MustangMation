import { useState } from 'react';
import { Check, CirclePlay, Copy, Download, Files, FolderOpen, ImagePlus, LayoutTemplate, Plus, Search, Trash2, Upload } from 'lucide-react';
import { AssetPreview, assetSize, Choice, dateLabel, Empty, ErrorLine, FileButton, IconButton, KindIcon, Modal, Spinner, useTask } from './common';
import { type Asset, kindName, type Project, mediaType, type Campaign } from './model';
import { audioAccept, visualAccept, fetchFile } from './client';
import { useCreative } from './studio';
import { fromBrief } from './catalog';
import { Thumbnail } from './Preview';
import { OpenCampaignFile } from './Transfer';
import { saveFile } from './export';

export const copyCampaign = (c: Campaign): Campaign => ({ ...c, title:(c.title.slice(0,110) || 'Untitled') + ' copy', results:[], stageTopic:null });

export function ProjectGrid({ projects }: { projects: Project[] }) {
  const { create, open, remove } = useCreative();
  const { busy, error, run } = useTask();
  return <>
    <ErrorLine text={error}/>
    <div className="vc-grid">{projects.map(doc => {
      const c = doc.content;
      const Icon = KindIcon[c.kind];
      const name = c.title || 'Untitled campaign';
      return <article className="vc-project" key={doc.id}>
        <button type="button" className="vc-tile" title={'Open ' + name} onClick={() => open(doc)}>
          <span className="vc-tile-art" style={{backgroundColor:c.brand.base}}><Thumbnail campaign={c}/>
            <span className="vc-kind">{doc.approved ? <><Check size={13}/>Approved</> : <><Icon size={13}/>{kindName[c.kind]}</>}</span>
          </span>
          <span className="vc-tile-name">{name}</span>
          <span className="vc-tile-sub">{dateLabel(doc.updated)}</span>
        </button>
        <div className="vc-project-actions">
          <IconButton label={'Duplicate ' + name} icon={Copy} disabled={busy} onClick={() => void run(() => create(copyCampaign(c)))}/>
          <IconButton label={'Delete ' + name} icon={Trash2} disabled={busy} onClick={() => void run(() => remove(doc))}/>
        </div>
      </article>;
    })}</div>
  </>;
}

export function Campaigns() {
  const { library, go, client } = useCreative();
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('All campaigns');
  const docs = library.campaigns.filter(d => [d.content.title,d.content.product,d.content.brand.name,d.content.industry,d.content.brief]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()) && (group === 'All campaigns' || group === 'Drafts' && !d.approved ||
      group === 'Approved' && d.approved || group === kindName[d.content.kind]));
  const create = <button type="button" className="vc-btn vc-primary" onClick={() => go('create')}><Plus size={16}/> New campaign</button>;
  return <section className="vc-page">
    <div className="vc-row"><h1>Campaigns</h1><div className="vc-inline"><OpenCampaignFile/>{!!library.campaigns.length && create}</div></div>
    {!client.signedIn && <p>Drafts live in this tab. Choose Save to account or download a .verio file from Export before leaving.</p>}
    {!library.campaigns.length ? <Empty icon={FolderOpen} title="Your first campaign starts here" body="Use a brief, upload your own media or start from an editable template.">
      <div className="vc-inline">{create}<button type="button" className="vc-btn" onClick={() => go('templates')}><LayoutTemplate size={16}/> Templates</button></div>
    </Empty> : <>
      <div className="vc-filters">
        <label className="vc-search"><Search size={16}/><input type="search" value={query} aria-label="Search campaigns" placeholder="Search campaigns" onChange={e => setQuery(e.target.value)}/></label>
        <Choice label="Filter campaigns" value={group} onChange={setGroup} options={['All campaigns','Drafts','Approved',...Object.values(kindName)]}/>
      </div>
      {docs.length ? <ProjectGrid projects={docs}/> : <Empty icon={Search} title="No campaigns found" body="Try another name or filter."/>}
    </>}
  </section>;
}

export function MediaLibrary() {
  const { library, client, create, upload, removeAsset } = useCreative();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All media');
  const [active, setActive] = useState<Asset>();
  const [drag, setDrag] = useState(false);
  const { busy, error, run, setError } = useTask();
  const allowed = visualAccept + ',' + audioAccept;
  const list = library.assets.filter(asset => asset.name.toLowerCase().includes(query.trim().toLowerCase()) &&
    (filter === 'All media' || filter.toLowerCase().startsWith(mediaType(asset.mime))));
  const add = <FileButton className="vc-btn vc-primary" label="Upload media" accept={allowed} onFiles={files => run(() => upload(files))} multiple disabled={busy}>
    {busy ? <Spinner/> : <Upload size={17}/>} Upload media</FileButton>;
  return <section className={'vc-page vc-media-page' + (drag ? ' vc-drag' : '')}
    onDragOver={e => {e.preventDefault(); setDrag(true);}} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}
    onDrop={e => { e.preventDefault(); setDrag(false); void run(() => upload(Array.from(e.dataTransfer.files))); }}>
    <div className="vc-row"><h1>Media library</h1>{!!library.assets.length && add}</div>
    <p>Drag in images, video clips, voiceovers or audio you own. Up to 64 MiB per file.</p>
    {!active && <ErrorLine text={error}/>}
    {!library.assets.length ? <Empty icon={Files} title="Add your own assets" body="JPEG, PNG, WebP, MP4, WebM, MP3, M4A, WAV and OGG">{add}</Empty> : <>
      <div className="vc-filters">
        <label className="vc-search"><Search size={16}/><input type="search" value={query} aria-label="Search media" placeholder="Search media" onChange={e => setQuery(e.target.value)}/></label>
        <Choice label="Filter media" value={filter} onChange={setFilter} options={['All media','Images','Videos','Audio']}/>
      </div>
      {list.length ? <div className="vc-grid">{list.map(a => <button type="button" className="vc-tile" key={a.id} onClick={() => { setError(''); setActive(a); }}>
        <span className="vc-tile-art"><AssetPreview asset={a}/>{a.mime.startsWith('video/') && <span className="vc-kind"><CirclePlay size={13}/>Video</span>}</span>
        <span className="vc-tile-name">{a.name}</span><span className="vc-tile-sub">{assetSize(a)} · {a.origin}</span>
      </button>)}</div> : <Empty icon={Search} title="No media found" body="Try a different file name or type."/>}
    </>}
    {active && <Modal title={active.name} onClose={() => { setActive(undefined); setError(''); }} wide locked={busy}>
      <div className="vc-stack">
        <div className="vc-preview-media"><AssetPreview asset={active} controls/></div>
        <p>{assetSize(active)} · {active.mime} · {active.origin} · {dateLabel(active.created)}</p>
        <div className="vc-inline">
          {!active.mime.startsWith('audio') && <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void run(async () => {
            const video = active.mime.startsWith('video/');
            await create(fromBrief({ brief:active.name.replace(/\.\w+$/, ''), kind:video ? 'video' : 'still',format:video ? 'story' : 'square',media:[active.id] }));
          })}><ImagePlus size={17}/> Make an ad</button>}
          <button type="button" className="vc-btn" disabled={busy} onClick={() => void run(async () => saveFile(await fetchFile(active,client.source(active.id)),active.name))}><Download size={17}/> Download</button>
          <button type="button" className="vc-btn vc-danger" disabled={busy} onClick={() => void run(async () => {await removeAsset(active);setActive(undefined);})}><Trash2 size={17}/> Delete</button>
        </div>
        <ErrorLine text={error}/>
      </div>
    </Modal>}
  </section>;
}
